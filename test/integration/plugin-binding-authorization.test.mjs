import 'reflect-metadata';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import test from 'node:test';
import {Pool} from 'pg';
import {NestFactory} from '@nestjs/core';
const root=process.env.CHANNEL_AUTHZ_DIST??'../../dist';
const {RequestProcessingModule}=await import(`${root}/modules/request-processing/request-processing.module.js`),{DatabaseService}=await import(`${root}/infrastructure/database/database.service.js`),{AuthService}=await import(`${root}/modules/auth/auth.service.js`),{ApiErrorFilter}=await import(`${root}/common/api-error.filter.js`);
/** 两个真实绑定入口只消费task_plugin.bind；Root源码/实例修改不随其开放。 */
test('binding consumers enforce current policy and keep Root source/config boundaries',async suite=>{
 const saved=Object.fromEntries(['DATABASE_URL','PUBLIC_ORIGIN','CHANNEL_ALLOWED_HOSTS','CRITICAL_RATE_LIMIT_ENABLE'].map(key=>[key,process.env[key]])),schema='binding_authz_'+randomUUID().replaceAll('-',''),admin=new Pool({connectionString:saved.DATABASE_URL,max:1});await admin.query(`CREATE SCHEMA "${schema}"`);
 const url=new URL(saved.DATABASE_URL);url.searchParams.set('options',`-c search_path=${schema}`);url.searchParams.set('application_name',schema);process.env.DATABASE_URL=url.href;process.env.PUBLIC_ORIGIN='http://127.0.0.1:5173';process.env.CHANNEL_ALLOWED_HOSTS='127.0.0.1';process.env.CRITICAL_RATE_LIMIT_ENABLE='false';let app;
 try{
  app=await NestFactory.create(RequestProcessingModule,{logger:false});app.useGlobalFilters(new ApiErrorFilter());await app.listen(0,'127.0.0.1');const base=await app.getUrl(),db=app.get(DatabaseService),auth=app.get(AuthService),password='Synthetic binding U2 password!',hash=await auth.hashPassword(password);
  await db.query("INSERT INTO users(username,password_hash,role)VALUES('root-fixture',$1,100),('admin-fixture',$1,10),('member-fixture',$1,1)",[hash]);
  const request=async(path,{method='GET',token,body}={})=>{const response=await fetch(base+path,{method,headers:{Origin:process.env.PUBLIC_ORIGIN,'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`} :{})},body:body===undefined?undefined:JSON.stringify(body)});return{status:response.status,body:await response.json()};};
  const login=async username=>(await request('/api/user/login',{method:'POST',body:{username,password}})).body.data.access_token;
  const rootToken=await login('root-fixture'),adminToken=await login('admin-fixture'),memberToken=await login('member-fixture'),adminId=Number((await db.query("SELECT id FROM users WHERE username='admin-fixture'")).rows[0].id),rootId=Number((await db.query("SELECT id FROM users WHERE username='root-fixture'")).rows[0].id);
  const rule=async(resource,action,effect='allow')=>db.query('INSERT INTO authorization_policy_rules(subject,resource,action,effect)VALUES($1,$2,$3,$4)ON CONFLICT DO NOTHING',[`user:${adminId}`,resource,action,effect]);
  const pat=async(owner,scopes)=>{const token='nap_'+randomUUID().replaceAll('-','')+'a'.repeat(11);await db.query('INSERT INTO user_access_tokens(user_id,name,token_hash,token_hint,scopes,expires_at,created_at)VALUES($1,$2,$3,$4,$5::jsonb,0,0)',[owner,'synthetic-pat',createHash('sha256').update(token).digest('hex'),token.slice(-4),JSON.stringify(scopes)]);return token;};
  const created=await request('/api/channel',{method:'POST',token:rootToken,body:{mode:'single',channel:{type:1,name:'binding-channel',key:'synthetic-key',models:'fixture',base_url:'http://127.0.0.1:1'}}});assert.equal(created.status,200);const id=created.body.data.ids[0];
  await suite.test('bind defaults deny Admin, explicit grant reads only metadata and redacted instance config',async()=>{
   const instance={id:'fixture-instance',name:'Private disabled instance',plugin:'not-installed',enabled:false,config:{marker:'server-only-binding-marker'}};
   assert.equal((await request('/api/request_plugin/instances',{method:'PUT',token:rootToken,body:{instances:[instance]}})).status,200);
   for(const path of ['/api/task_plugin_options','/api/request_plugin/instances']){const denied=await request(path,{token:adminToken});assert.equal(denied.status,403);assert.deepEqual(denied.body,{success:false,message:'Unauthorized, insufficient privileges'});}
   await rule('task_plugin','bind');
   const options=await request('/api/task_plugin_options',{token:adminToken});assert.equal(options.status,200);assert.ok(options.body.data.length>0);assert.equal(JSON.stringify(options.body).includes('server-only-binding-marker'),false);assert.equal(JSON.stringify(options.body).includes('source_hash'),false);
   const listed=await request('/api/request_plugin/instances',{token:adminToken});assert.equal(listed.status,200);assert.equal(listed.body.data.instances[0].config,null);assert.equal(JSON.stringify(listed.body).includes('server-only-binding-marker'),false);
   const full=await request('/api/request_plugin/instances',{token:rootToken});assert.equal(full.body.data.instances[0].config.marker,'server-only-binding-marker');
   const denied=await request('/api/task_plugin_options',{token:memberToken});assert.equal(denied.status,403);assert.deepEqual(denied.body,{success:false,message:'Unauthorized, insufficient privileges',code:'AUTH_INSUFFICIENT_PRIVILEGE',message_key:'Unauthorized, insufficient privileges'});
  });
  await suite.test('bind grant never substitutes Root source management or instance mutation',async()=>{
   for(const [path,method,body]of [['/api/plugin/task','GET'],['/api/plugin/task','POST',{source:'not-source'}],['/api/plugin/task/marketplace/sources','PUT',[]],['/api/request_plugin/instances','PUT',{instances:[]}],['/api/request_plugin/dry_run','POST',{}]]){
    const denied=await request(path,{method,body,token:adminToken});assert.equal(denied.status,403);assert.deepEqual(denied.body,{success:false,message:'Unauthorized, insufficient privileges',code:'AUTH_INSUFFICIENT_PRIVILEGE',message_key:'Unauthorized, insufficient privileges'});
   }
  });
  await suite.test('request_plugins changes require sensitive_write but no additional task bind',async()=>{
   const denied=await request('/api/channel',{method:'PUT',token:adminToken,body:{id,setting:'{"request_plugins":["fixture-instance"]}'}});assert.equal(denied.status,200);assert.deepEqual(denied.body,{success:false,message:'Unauthorized, insufficient privileges',message_key:'Unauthorized, insufficient privileges'});
   await rule('channel','sensitive_write');await db.query("DELETE FROM authorization_policy_rules WHERE subject=$1 AND resource='task_plugin'",[`user:${adminId}`]);
   const changed=await request('/api/channel',{method:'PUT',token:adminToken,body:{id,setting:'{"request_plugins":["fixture-instance"]}'}});assert.equal(changed.status,200);assert.equal(changed.body.success,true);
   assert.equal((await request('/api/request_plugin/instances',{token:adminToken})).status,403);
   const task=await request('/api/channel',{method:'PUT',token:adminToken,body:{id,type:61}});assert.equal(task.status,200);assert.deepEqual(task.body,{success:false,message:'task plugin channels require the task_plugin.bind permission'});
   await rule('task_plugin','bind');const unsupported=await request('/api/channel',{method:'PUT',token:adminToken,body:{id,type:61}});assert.equal(unsupported.status,501);
  });
  await suite.test('real low-role PAT fails source role gate before its missing static scope on every new consumer',async()=>{
   const memberId=Number((await db.query("SELECT id FROM users WHERE username='member-fixture'")).rows[0].id),token=await pat(memberId,['channel:read']);
   for(const [path,method,body]of [['/api/channel','PUT',{id,name:'never'}],['/api/task_plugin_options','GET'],['/api/request_plugin/instances','GET'],['/api/plugin/task','GET']]){const denied=await request(path,{method,body,token});assert.equal(denied.status,403);assert.deepEqual(denied.body,{success:false,message:'Unauthorized, insufficient privileges',code:'AUTH_INSUFFICIENT_PRIVILEGE',message_key:'Unauthorized, insufficient privileges'});}
  });
  await suite.test('Root write-only PAT may conditionally change keys; missing static scope remains a separate source error',async()=>{
   const token=await pat(rootId,['channel:write']);const changed=await request('/api/channel',{method:'PUT',token,body:{id,key:'replacement-fixture-key'}});assert.equal(changed.status,200);assert.equal(changed.body.success,true);
   const denied=await request('/api/channel/'+id+'/key',{method:'POST',token});assert.equal(denied.status,403);assert.deepEqual(denied.body,{success:false,message:'The access token lacks the required permission: channel:secret_view',code:'ACCESS_TOKEN_SCOPE_DENIED'});
   const onlySensitive=await pat(rootId,['channel:sensitive_write']),wrong=await request('/api/channel',{method:'PUT',token:onlySensitive,body:{id,name:'must-not-change'}});assert.equal(wrong.status,403);assert.deepEqual(wrong.body,{success:false,message:'The access token lacks the required permission: channel:write',code:'ACCESS_TOKEN_SCOPE_DENIED'});
  });
 }finally{await app?.close();await admin.query(`DROP SCHEMA "${schema}" CASCADE`);await admin.end();for(const[key,value]of Object.entries(saved))if(value===undefined)delete process.env[key];else process.env[key]=value;}
});
