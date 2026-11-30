import 'reflect-metadata';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import test from 'node:test';
import {Pool} from 'pg';
import {NestFactory} from '@nestjs/core';
const root=process.env.CHANNEL_AUTHZ_DIST??'../../dist';
const {ChannelsModule}=await import(`${root}/modules/channels/channels.module.js`),{DatabaseService}=await import(`${root}/infrastructure/database/database.service.js`),{AuthService}=await import(`${root}/modules/auth/auth.service.js`),{ApiErrorFilter}=await import(`${root}/common/api-error.filter.js`),{AUTHORIZATION_POLICY_LOCK}=await import(`${root}/modules/authorization/authorization.service.js`);
/** 网络fixture仅本机、无真实厂商；控制事件而非sleep来验证无锁跨网络/CAS/取消。 */
test('channel diagnostics use committed bounded admission outside management locks',async suite=>{
 const saved=Object.fromEntries(['DATABASE_URL','PUBLIC_ORIGIN','CHANNEL_ALLOWED_HOSTS','CRITICAL_RATE_LIMIT_ENABLE'].map(key=>[key,process.env[key]])),schema='channel_net_'+randomUUID().replaceAll('-',''),admin=new Pool({connectionString:saved.DATABASE_URL,max:1});await admin.query(`CREATE SCHEMA "${schema}"`);
 const url=new URL(saved.DATABASE_URL);url.searchParams.set('options',`-c search_path=${schema}`);process.env.DATABASE_URL=url.href;process.env.PUBLIC_ORIGIN='http://127.0.0.1:5173';process.env.CHANNEL_ALLOWED_HOSTS='127.0.0.1';process.env.CRITICAL_RATE_LIMIT_ENABLE='false';let app,gate,invalid=false;const seen=[];
 /** @returns 由真实上游request/close事件触发的闸门，所有finally都释放。 */
 const barrier=()=>{let start,release,closed;const started=new Promise(resolve=>start=resolve),released=new Promise(resolve=>release=resolve),aborted=new Promise(resolve=>closed=resolve);return{started,released,aborted,start,release,closed};};
 const fixture=createServer(async(req,res)=>{
  try{let text='';for await(const chunk of req)text+=chunk;seen.push({url:req.url,headers:req.headers,body:text?JSON.parse(text):undefined});
   const current=gate;if(current){res.once('close',()=>{if(!res.writableEnded)current.closed();});current.start();await current.released;if(res.destroyed)return;}
   res.setHeader('Content-Type','application/json');
   if(req.url.endsWith('/models'))return res.end(JSON.stringify({data:[{id:'fixture-model'}]}));
   if(invalid)return res.end(JSON.stringify({error:{message:'private-upstream-marker'}}));
   res.end(JSON.stringify({choices:[{message:{content:'OK'}}],usage:{prompt_tokens:1,completion_tokens:1}}));
  }catch{if(!res.destroyed){res.statusCode=500;res.end('{}');}}
 });
 await new Promise(resolve=>fixture.listen(0,'127.0.0.1',resolve));
 /** @param pending 控制请求/锁事件。 @returns 有界等待，避免断言失败时测试永久占资源。 */
 const bound=async pending=>{let timer;try{return await Promise.race([pending,new Promise((_,reject)=>timer=setTimeout(()=>reject(new Error('Synthetic operation did not finish')),3000))]);}finally{clearTimeout(timer);}};
 try{
  app=await NestFactory.create(ChannelsModule,{logger:false});app.useGlobalFilters(new ApiErrorFilter());await app.listen(0,'127.0.0.1');const base=await app.getUrl(),db=app.get(DatabaseService),auth=app.get(AuthService),password='Synthetic diagnostic password!',hash=await auth.hashPassword(password);
  await db.query("INSERT INTO users(username,password_hash,role)VALUES('root-fixture',$1,100),('admin-fixture',$1,10)",[hash]);
  const request=async(path,{method='GET',token,body,signal}={})=>{const response=await fetch(base+path,{method,signal,headers:{Origin:process.env.PUBLIC_ORIGIN,'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`} :{}),Cookie:'management-cookie-marker','X-Extra-Management':'never-forward'},body:body===undefined?undefined:JSON.stringify(body)});return{status:response.status,body:await response.json()};};
  const login=async username=>(await request('/api/user/login',{method:'POST',body:{username,password}})).body.data.access_token;
  const rootToken=await login('root-fixture'),adminToken=await login('admin-fixture'),adminId=Number((await db.query("SELECT id FROM users WHERE username='admin-fixture'")).rows[0].id);
  const created=await request('/api/channel',{method:'POST',token:rootToken,body:{mode:'single',channel:{type:1,name:'network-fixture',key:'synthetic-upstream',models:'fixture-model',base_url:`http://127.0.0.1:${fixture.address().port}`}}});assert.equal(created.status,200);const id=created.body.data.ids[0];
  const row=async()=> (await db.query('SELECT * FROM channels WHERE id=$1',[id])).rows[0];
  await suite.test('baseline operate performs actual bounded fetch/test without forwarding management credentials',async()=>{
   assert.equal((await request(`/api/channel/fetch_models/${id}`,{token:adminToken})).status,200);
   const tested=await request(`/api/channel/test/${id}`,{token:adminToken});assert.equal(tested.status,200);assert.equal(tested.body.success,true);assert.ok(tested.body.data.response_time>=0);
   assert.equal(seen[0].headers.authorization,'Bearer synthetic-upstream');assert.equal(seen[0].headers.cookie,undefined);assert.equal(seen[0].headers['x-extra-management'],undefined);assert.equal(seen[1].body.max_tokens,8);assert.equal(seen[1].body.stream,false);
  });
  await suite.test('blocked upstream holds no GO/policy/user locks; later revocation does not retroactively cancel admitted fetch',async()=>{
   gate=barrier();const pending=request(`/api/channel/fetch_models/${id}`,{token:adminToken});
   try{await bound(gate.started);
    const edited=await bound(request('/api/channel',{method:'PUT',token:rootToken,body:{id,name:'same-dispatch-config'}}));assert.equal(edited.body.success,true);
    await bound(db.transaction(async client=>{await client.query('SELECT pg_advisory_xact_lock($1)',[AUTHORIZATION_POLICY_LOCK]);await client.query("INSERT INTO authorization_policy_rules(subject,resource,action,effect)VALUES($1,'channel','operate','deny')",[`user:${adminId}`]);}));
    gate.release();assert.equal((await pending).status,200);
    const count=seen.length,denied=await request(`/api/channel/fetch_models/${id}`,{token:adminToken});assert.equal(denied.status,403);assert.deepEqual(denied.body,{success:false,message:'Unauthorized, insufficient privileges'});assert.equal(seen.length,count);
   }finally{gate.release();gate=undefined;await pending;await db.query('DELETE FROM authorization_policy_rules WHERE subject=$1',[`user:${adminId}`]);}
  });
  await suite.test('configuration changed after test admission returns conflict and cannot update new-config health',async()=>{
   const before=await row();gate=barrier();const pending=request(`/api/channel/test/${id}`,{token:adminToken});
   try{await bound(gate.started);const changed=await bound(request('/api/channel',{method:'PUT',token:rootToken,body:{id,key:'changed-upstream'}}));assert.equal(changed.body.success,true);gate.release();assert.equal((await pending).status,409);const stored=await row();assert.equal(stored.test_time,before.test_time);assert.equal(stored.response_time,before.response_time);}finally{gate.release();gate=undefined;await pending;}
  });
  await suite.test('client cancellation tears down actual upstream rather than waiting for its release',async()=>{
   gate=barrier();const controller=new AbortController(),pending=request(`/api/channel/fetch_models/${id}`,{token:adminToken,signal:controller.signal}),cancelled=assert.rejects(pending,error=>error.name==='AbortError');
   try{await bound(gate.started);controller.abort();await bound(cancelled);await bound(gate.aborted);}finally{controller.abort();gate.release();gate=undefined;await cancelled;}
  });
  await suite.test('HTTP200 upstream error is a redacted failure and never fabricated diagnostic success',async()=>{
   invalid=true;const tested=await request(`/api/channel/test/${id}`,{token:adminToken});assert.equal(tested.status,502);assert.equal(tested.body.success,false);assert.equal(JSON.stringify(tested.body).includes('private-upstream-marker'),false);invalid=false;
  });
 }finally{gate?.release();fixture.closeAllConnections();await new Promise(resolve=>fixture.close(resolve));await app?.close();await admin.query(`DROP SCHEMA "${schema}" CASCADE`);await admin.end();for(const[key,value]of Object.entries(saved))if(value===undefined)delete process.env[key];else process.env[key]=value;}
});
