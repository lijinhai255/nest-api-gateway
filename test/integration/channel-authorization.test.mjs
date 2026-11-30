import 'reflect-metadata';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {Pool} from 'pg';
import {NestFactory} from '@nestjs/core';
const root=process.env.CHANNEL_AUTHZ_DIST??'../../dist';
const {ChannelsModule}=await import(`${root}/modules/channels/channels.module.js`),{DatabaseService}=await import(`${root}/infrastructure/database/database.service.js`),{AuthService}=await import(`${root}/modules/auth/auth.service.js`),{ApiErrorFilter}=await import(`${root}/common/api-error.filter.js`);
/** 当前角色和规则都来自独立合成PG；不接真实上游/业务库。 */
test('existing channel routes consume current Go resource permissions rather than a Root-only controller gate',async suite=>{
 const saved=Object.fromEntries(['DATABASE_URL','PUBLIC_ORIGIN','CHANNEL_ALLOWED_HOSTS','CRITICAL_RATE_LIMIT_ENABLE'].map(key=>[key,process.env[key]])),schema='channel_authz_'+randomUUID().replaceAll('-',''),admin=new Pool({connectionString:saved.DATABASE_URL,max:1});
 await admin.query(`CREATE SCHEMA "${schema}"`);const url=new URL(saved.DATABASE_URL);url.searchParams.set('options',`-c search_path=${schema}`);url.searchParams.set('application_name',schema);process.env.DATABASE_URL=url.href;process.env.PUBLIC_ORIGIN='http://127.0.0.1:5173';process.env.CHANNEL_ALLOWED_HOSTS='127.0.0.1';process.env.CRITICAL_RATE_LIMIT_ENABLE='false';let app;
 try{
  app=await NestFactory.create(ChannelsModule,{logger:false});app.useGlobalFilters(new ApiErrorFilter());await app.listen(0,'127.0.0.1');const base=await app.getUrl(),db=app.get(DatabaseService),auth=app.get(AuthService),password='Synthetic Channel U2 Password!',hash=await auth.hashPassword(password);
  await db.query("INSERT INTO users(username,password_hash,role)VALUES('root-fixture',$1,100),('admin-fixture',$1,10),('member-fixture',$1,1)",[hash]);
  const request=async(path,{method='GET',token,body,proof}={})=>{const response=await fetch(base+path,{method,headers:{Origin:process.env.PUBLIC_ORIGIN,'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`} :{}),...(proof?{'X-Security-Proof':proof}:{})},body:body===undefined?undefined:JSON.stringify(body)});return{status:response.status,body:await response.json()};};
  const login=async username=>(await request('/api/user/login',{method:'POST',body:{username,password}})).body.data.access_token;
  const rootToken=await login('root-fixture'),adminToken=await login('admin-fixture'),memberToken=await login('member-fixture'),adminId=Number((await db.query("SELECT id FROM users WHERE username='admin-fixture'")).rows[0].id);
  const created=await request('/api/channel',{method:'POST',token:rootToken,body:{mode:'single',channel:{type:1,name:'fixture-channel',key:'synthetic-upstream-key',base_url:'http://127.0.0.1:1',models:'fixture-model',setting:' {"system_prompt":"original"} '}}});assert.equal(created.status,200);const id=created.body.data.ids[0];
  const get=async()=> (await db.query('SELECT * FROM channels WHERE id=$1',[id])).rows[0];
  await suite.test('baseline Admin reads and operates, but member is denied',async()=>{
   for(const path of ['/api/channel','/api/channel/search','/api/channel/models','/api/channel/models_enabled','/api/channel/default_base_urls','/api/channel/ops','/api/channel/priority/order',`/api/channel/${id}`])assert.equal((await request(path,{token:adminToken})).status,200,path);
   const denied=await request('/api/channel',{token:memberToken});assert.equal(denied.status,403);assert.deepEqual(denied.body,{success:false,message:'Unauthorized, insufficient privileges',code:'AUTH_INSUFFICIENT_PRIVILEGE',message_key:'Unauthorized, insufficient privileges'});
   assert.equal((await request(`/api/channel/${id}/status`,{method:'POST',token:adminToken,body:{status:2}})).status,200);assert.equal((await get()).status,2);
   assert.equal((await request(`/api/channel/${id}/status`,{method:'POST',token:adminToken,body:{status:2}})).body.data,false);assert.equal((await request('/api/channel/status/batch',{method:'POST',token:adminToken,body:{ids:[id,id],status:2}})).body.data,0);
  });
  await suite.test('ordinary write uses original presence, exact raw and explicit status route separation',async()=>{
   assert.equal((await request('/api/channel',{method:'PUT',token:adminToken,body:{id,models:'fixture-model,second'}})).status,200);
   assert.equal((await request('/api/channel',{method:'PUT',token:adminToken,body:{id,setting:' {"system_prompt":"original"} '}})).status,200);
   for(const patch of [{setting:'{"system_prompt":"original"}'},{key:'changed-fixture-key'},{key:'********'},{setting:null},{unknown_option:null},{key_mode:''}]){const denied=await request('/api/channel',{method:'PUT',token:adminToken,body:{id,...patch}});assert.equal(denied.status,200,JSON.stringify(patch));assert.deepEqual(denied.body,{success:false,message:'Unauthorized, insufficient privileges',message_key:'Unauthorized, insufficient privileges'});}
   for(const status of [null,1]){const denied=await request('/api/channel',{method:'PUT',token:rootToken,body:{id,status}});assert.equal(denied.status,200);assert.deepEqual(denied.body,{success:false,message:'Invalid parameters',message_key:'Invalid parameters'});}
   const before=await get();assert.equal((await request('/api/channel',{method:'PUT',token:adminToken,body:{id,created_time:900,response_time:900,used_quota:900}})).status,200);assert.equal((await get()).created_time,before.created_time);assert.equal((await get()).response_time,before.response_time);
  });
  await suite.test('all 27 current channel hosts retain their fixed route permission and source role envelope',async()=>{
   const routes=[['GET',''],['GET','/search'],['GET','/models'],['GET','/models_enabled'],['GET','/default_base_urls'],['GET','/ops'],['GET','/priority/order'],['GET','/tag/models?tag=fixture'],['GET',`/${id}`],['GET',`/fetch_models/${id}`],['GET',`/test/${id}`],['POST','',{mode:'single',channel:{}}],['PUT','',{id,name:'never'}],['POST',`/${id}/status`,{status:1}],['POST',`/${id}/key`,{}],['POST','/priority/reorder',{}],['POST','/fetch_models',{}],['POST','/status/batch',{ids:[id],status:1}],['POST','/batch',{ids:[id]}],['POST','/batch/tag',{ids:[id],tag:'never'}],['DELETE','/disabled'],['POST',`/copy/${id}`,{}],['POST','/tag/disabled',{tag:'fixture'}],['POST','/tag/enabled',{tag:'fixture'}],['PUT','/tag',{tag:'fixture',new_tag:'never'}],['POST','/fix',{}],['DELETE',`/${id}`]];
   assert.equal(routes.length,27);const before=await get();
   for(const action of ['read','write','operate','sensitive_write','secret_view'])await db.query("INSERT INTO authorization_policy_rules(subject,resource,action,effect)VALUES($1,'channel',$2,'deny')",[`user:${adminId}`,action]);
   try{for(const [method,path,body]of routes){for(const [token,roleError]of [[adminToken,path===`/${id}/key`],[memberToken,true]]){const denied=await request('/api/channel'+path,{method,body,token});assert.equal(denied.status,403,`${method} ${path}`);assert.deepEqual(denied.body,{success:false,message:'Unauthorized, insufficient privileges',...(roleError?{code:'AUTH_INSUFFICIENT_PRIVILEGE',message_key:'Unauthorized, insufficient privileges'}:{})},`${method} ${path}`);}}assert.deepEqual(await get(),before);}finally{await db.query('DELETE FROM authorization_policy_rules WHERE subject=$1',[`user:${adminId}`]);}
  });
  await suite.test('task binding conditional denial has priority over sensitive denial, as the actual Go handler',async()=>{
   const denied=await request('/api/channel',{method:'PUT',token:adminToken,body:{id,setting:'{"task_plugin_key":"not-registered-but-type1"}'}});assert.equal(denied.status,200);assert.deepEqual(denied.body,{success:false,message:'task plugin channels require the task_plugin.bind permission'});
  });
  await suite.test('legacy unknown requires current sensitive grant, and Go null skip preserves stored raw',async()=>{
   await db.query('UPDATE channels SET go_form_ciphertext=NULL WHERE id=$1',[id]);
   const denied=await request('/api/channel',{method:'PUT',token:adminToken,body:{id,setting:' {"system_prompt":"original"} '}});assert.equal(denied.status,200);assert.deepEqual(denied.body,{success:false,message:'Unauthorized, insufficient privileges',message_key:'Unauthorized, insufficient privileges'});
   await db.query("INSERT INTO authorization_policy_rules(subject,resource,action,effect)VALUES($1,'channel','sensitive_write','allow')",[`user:${adminId}`]);
   assert.equal((await request('/api/channel',{method:'PUT',token:adminToken,body:{id,setting:' {"system_prompt":"original"} '}})).status,200);
   assert.equal((await request('/api/channel',{method:'PUT',token:adminToken,body:{id,setting:null}})).status,200);assert.deepEqual((await get()).payload.setting,{system_prompt:'original'});
   await db.query('DELETE FROM authorization_policy_rules WHERE subject=$1',[`user:${adminId}`]);
   assert.equal((await request('/api/channel',{method:'PUT',token:adminToken,body:{id,setting:' {"system_prompt":"original"} '}})).status,200);
  });
 }finally{await app?.close();await admin.query(`DROP SCHEMA "${schema}" CASCADE`);await admin.end();for(const[key,value]of Object.entries(saved))if(value===undefined)delete process.env[key];else process.env[key]=value;}
});
