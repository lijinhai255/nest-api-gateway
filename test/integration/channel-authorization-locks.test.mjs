import 'reflect-metadata';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {Pool} from 'pg';
import {NestFactory} from '@nestjs/core';
const root=process.env.CHANNEL_AUTHZ_DIST??'../../dist';
const {ChannelsModule}=await import(`${root}/modules/channels/channels.module.js`),{DatabaseService}=await import(`${root}/infrastructure/database/database.service.js`),{AuthService}=await import(`${root}/modules/auth/auth.service.js`),{ApiErrorFilter}=await import(`${root}/common/api-error.filter.js`),{GO_OPTIONS_LOCK}=await import(`${root}/infrastructure/settings/go-options.js`),{AUTHORIZATION_POLICY_LOCK}=await import(`${root}/modules/authorization/authorization.service.js`);
/** 真PG等待事件验证锁顺序/撤权两种线性化，不能以sleep猜操作阶段。 */
test('channel management rechecks current credentials and policy in the same pool transaction',async suite=>{
 const saved=Object.fromEntries(['DATABASE_URL','PUBLIC_ORIGIN','CHANNEL_ALLOWED_HOSTS','CRITICAL_RATE_LIMIT_ENABLE'].map(key=>[key,process.env[key]])),schema='channel_locks_'+randomUUID().replaceAll('-',''),admin=new Pool({connectionString:saved.DATABASE_URL,max:1});await admin.query(`CREATE SCHEMA "${schema}"`);
 const url=new URL(saved.DATABASE_URL);url.searchParams.set('options',`-c search_path=${schema}`);url.searchParams.set('application_name',schema);process.env.DATABASE_URL=url.href;process.env.PUBLIC_ORIGIN='http://127.0.0.1:5173';process.env.CHANNEL_ALLOWED_HOSTS='127.0.0.1';process.env.CRITICAL_RATE_LIMIT_ENABLE='false';let app;
 try{
  app=await NestFactory.create(ChannelsModule,{logger:false});app.useGlobalFilters(new ApiErrorFilter());await app.listen(0,'127.0.0.1');const base=await app.getUrl(),db=app.get(DatabaseService),auth=app.get(AuthService),password='Synthetic lock U2 password!',hash=await auth.hashPassword(password);
  await db.query("INSERT INTO users(username,password_hash,role)VALUES('root-fixture',$1,100),('admin-fixture',$1,10)",[hash]);
  const request=async(path,{method='GET',token,body}={})=>{const response=await fetch(base+path,{method,headers:{Origin:process.env.PUBLIC_ORIGIN,'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`} :{})},body:body===undefined?undefined:JSON.stringify(body)});return{status:response.status,body:await response.json()};};
  const login=async username=>(await request('/api/user/login',{method:'POST',body:{username,password}})).body.data.access_token;
  const rootToken=await login('root-fixture'),adminId=Number((await db.query("SELECT id FROM users WHERE username='admin-fixture'")).rows[0].id);
  const created=await request('/api/channel',{method:'POST',token:rootToken,body:{mode:'single',channel:{type:1,name:'lock-fixture',key:'synthetic-key',models:'fixture',base_url:'http://127.0.0.1:1'}}});assert.equal(created.status,200);const id=created.body.data.ids[0];
  /** @param sql 固定wait条件，不接客户端SQL。 @param params 固定锁/应用名。 @returns 已实际进入指定PG等待阶段。 */
  const wait=async(sql,params)=>{const deadline=Date.now()+10000;while(Date.now()<deadline){if((await db.query(sql,params)).rows[0].waiting)return;await new Promise(resolve=>setTimeout(resolve,10));}assert.fail('Expected real PG lock waiting event');};
  const waitGo=()=>wait("SELECT EXISTS(SELECT 1 FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid WHERE a.application_name=$2 AND l.locktype='advisory' AND l.objid=$1::oid AND NOT l.granted AND l.mode='ExclusiveLock')AS waiting",[GO_OPTIONS_LOCK,schema]);
  const stored=async()=> (await db.query('SELECT models,payload,go_form_ciphertext FROM channels WHERE id=$1',[id])).rows[0];
  const funds=async()=> (await db.query('SELECT id,quota,used_quota,aff_quota,aff_history_quota,request_count FROM users ORDER BY id')).rows;
  const originalFunds=await funds();
  await suite.test('revocation commits before a waiting writer: no old policy, user lock or mutation survives',async()=>{
   const token=await login('admin-fixture'),before=await stored(),locker=db.dataSource.createQueryRunner();await locker.startTransaction();let pending;
   try{
    await locker.query('SELECT pg_advisory_xact_lock_shared($1)',[GO_OPTIONS_LOCK]);await locker.query('SELECT pg_advisory_xact_lock($1)',[AUTHORIZATION_POLICY_LOCK]);
    pending=request('/api/channel',{method:'PUT',token,body:{id,models:'must-not-change'}});await waitGo();
    await locker.query('SELECT id FROM users WHERE id=$1 FOR UPDATE NOWAIT',[adminId]);
    await locker.query("INSERT INTO authorization_policy_rules(subject,resource,action,effect)VALUES($1,'channel','write','deny')",[`user:${adminId}`]);await locker.commitTransaction();
    const denied=await pending;assert.equal(denied.status,403);assert.deepEqual(denied.body,{success:false,message:'Unauthorized, insufficient privileges'});assert.deepEqual(await stored(),before);
   }finally{if(locker.isTransactionActive)await locker.rollbackTransaction();await locker.release();await pending;await db.query('DELETE FROM authorization_policy_rules WHERE subject=$1',[`user:${adminId}`]);}
  });
  await suite.test('downgrade and credential expiry during a real lock wait are checked after admission',async()=>{
   for(const kind of ['role','expiry']){
    const token=await login('admin-fixture'),before=await stored(),locker=db.dataSource.createQueryRunner();await locker.startTransaction();let pending;
    try{
     await locker.query('SELECT pg_advisory_xact_lock_shared($1)',[GO_OPTIONS_LOCK]);pending=request('/api/channel',{method:'PUT',token,body:{id,models:'must-not-change'}});await waitGo();
     if(kind==='role')await locker.query('UPDATE users SET role=1 WHERE id=$1',[adminId]);else await locker.query("UPDATE auth_sessions SET access_expires_at=clock_timestamp()-interval '1 second' WHERE user_id=$1",[adminId]);
     await locker.commitTransaction();const denied=await pending;assert.equal(denied.status,kind==='role'?403:401);if(kind==='role')assert.deepEqual(denied.body,{success:false,message:'Unauthorized, insufficient privileges',code:'AUTH_INSUFFICIENT_PRIVILEGE',message_key:'Unauthorized, insufficient privileges'});assert.deepEqual(await stored(),before);
    }finally{if(locker.isTransactionActive)await locker.rollbackTransaction();await locker.release();await pending;await db.query('UPDATE users SET role=10 WHERE id=$1',[adminId]);}
   }
  });
  await suite.test('writer holding policy shared commits before later exclusive revocation, without stale subsequent authority',async()=>{
   const token=await login('admin-fixture'),gate=db.dataSource.createQueryRunner();await gate.startTransaction();let pending,revocation;
   try{
    await gate.query('SELECT id FROM channels WHERE id=$1 FOR UPDATE',[id]);pending=request('/api/channel',{method:'PUT',token,body:{id,models:'committed-before-revocation'}});
    await wait("SELECT EXISTS(SELECT 1 FROM pg_stat_activity a WHERE a.application_name=$1 AND a.wait_event_type='Lock' AND a.query LIKE 'SELECT * FROM channels WHERE id=%FOR UPDATE')AS waiting",[schema]);
    assert.equal((await db.query("SELECT EXISTS(SELECT 1 FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid WHERE a.application_name=$2 AND l.locktype='advisory' AND l.objid=$1::oid AND l.granted AND l.mode='ShareLock')AS held",[AUTHORIZATION_POLICY_LOCK,schema])).rows[0].held,true);
    revocation=db.transaction(async client=>{await client.query('SELECT pg_advisory_xact_lock_shared($1)',[GO_OPTIONS_LOCK]);await client.query('SELECT pg_advisory_xact_lock($1)',[AUTHORIZATION_POLICY_LOCK]);await client.query("INSERT INTO authorization_policy_rules(subject,resource,action,effect)VALUES($1,'channel','write','deny')",[`user:${adminId}`]);});
    await wait("SELECT EXISTS(SELECT 1 FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid WHERE a.application_name=$2 AND l.locktype='advisory' AND l.objid=$1::oid AND NOT l.granted AND l.mode='ShareLock')AS waiting",[GO_OPTIONS_LOCK,schema]);await gate.commitTransaction();
    const success=await pending;assert.equal(success.status,200);assert.equal(success.body.success,true);await revocation;assert.deepEqual((await stored()).models,['committed-before-revocation']);
    assert.equal((await request('/api/channel',{method:'PUT',token,body:{id,models:'must-not-apply'}})).status,403);
   }finally{if(gate.isTransactionActive)await gate.rollbackTransaction();await gate.release();await pending;await revocation;await db.query('DELETE FROM authorization_policy_rules WHERE subject=$1',[`user:${adminId}`]);}
  });
  await suite.test('management changes never touch account finance counters',async()=>assert.deepEqual(await funds(),originalFunds));
 }finally{await app?.close();await admin.query(`DROP SCHEMA "${schema}" CASCADE`);await admin.end();for(const[key,value]of Object.entries(saved))if(value===undefined)delete process.env[key];else process.env[key]=value;}
});
