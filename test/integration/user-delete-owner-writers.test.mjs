import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {Module} from '@nestjs/common';
import {NestFactory} from '@nestjs/core';
import {Pool} from 'pg';
const root=process.env.USER_U4_TEST_DIST??'../../dist';
const {AuthModule}=await import(`${root}/modules/auth/auth.module.js`),{RecoveryModule}=await import(`${root}/modules/recovery/recovery.module.js`),{AuthService}=await import(`${root}/modules/auth/auth.service.js`),{DatabaseService}=await import(`${root}/infrastructure/database/database.service.js`),{AccountMailService}=await import(`${root}/modules/notifications/account-mail.service.js`);
class WriterFixture{} Module({imports:[AuthModule,RecoveryModule]})(WriterFixture);
/** 以真实HTTP、PG锁事件或实际查询结果屏障模拟已删除金融父行，所有秘密与邮件只在合成进程内。 */
test('owner credential writers cannot publish from stale admission after deletion or auth-version change',async suite=>{
 const saved=Object.fromEntries(['DATABASE_URL','PUBLIC_ORIGIN','CRITICAL_RATE_LIMIT_ENABLE'].map(k=>[k,process.env[k]]));assert.ok(saved.DATABASE_URL);const pool=new Pool({connectionString:saved.DATABASE_URL,max:1}),schema='delete_writers_'+randomUUID().replaceAll('-','');await pool.query(`CREATE SCHEMA "${schema}"`);const url=new URL(saved.DATABASE_URL);url.searchParams.set('options',`-c search_path=${schema}`);url.searchParams.set('application_name',schema);process.env.DATABASE_URL=url.href;process.env.PUBLIC_ORIGIN='http://localhost:5173';process.env.CRITICAL_RATE_LIMIT_ENABLE='false';let app;
 try{
  app=await NestFactory.create(WriterFixture,{logger:false});await app.listen(0,'127.0.0.1');const db=app.get(DatabaseService),auth=app.get(AuthService),mail=app.get(AccountMailService),base=await app.getUrl(),password='Synthetic credential writer pass!',hash=await auth.hashPassword(password);let sequence=0;
  const req=async(path,{method='GET',token,cookie,body}={})=>{const r=await fetch(base+path,{method,headers:{Origin:process.env.PUBLIC_ORIGIN,'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{}),...(cookie?{Cookie:cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});return{status:r.status,body:await r.json(),cookies:r.headers.getSetCookie()};};
  const user=async()=>{const name='writer_'+(++sequence),email=name+'@example.invalid',id=Number((await db.query('INSERT INTO users(username,password_hash,email)VALUES($1,$2,$3)RETURNING id',[name,hash,email])).rows[0].id),r=await req('/api/user/login',{method:'POST',body:{username:name,password}});assert.equal(r.status,200);return{id,email,bundle:r.body.data,cookie:r.cookies.find(x=>x.startsWith('new_api_refresh=')).split(';')[0]};};
  const waitLock=async()=>{const deadline=Date.now()+7000;while(Date.now()<deadline){const row=(await db.query("SELECT query FROM pg_stat_activity WHERE application_name=$1 AND wait_event_type='Lock' AND pid<>pg_backend_pid() ORDER BY query_start DESC LIMIT 1",[schema])).rows[0];if(row)return String(row.query);await new Promise(resolve=>setTimeout(resolve,10));}throw new Error('writer did not reach a real PostgreSQL lock barrier');};
  for(const kind of ['refresh','proof'])await suite.test(kind+' must recheck the locked current parent before publishing any new credential',async()=>{
   const target=await user(),locker=db.dataSource.createQueryRunner();await locker.startTransaction();let pending;
   try{
    await locker.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[target.id]);
    pending=kind==='refresh'?req('/api/user/auth/refresh',{method:'POST',cookie:target.cookie}):req('/api/verify',{method:'POST',token:target.bundle.access_token,body:{scope:'account.delete',context:{},method:'password',password}});
    await waitLock();await locker.query('UPDATE users SET deleted_at=now(),auth_version=auth_version+1 WHERE id=$1',[target.id]);await locker.commitTransaction();const response=await pending;assert.equal(response.status,401);assert.ok(!response.body.data?.access_token);assert.ok(!response.body.data?.proof_token);assert.deepEqual(response.cookies,[]);
    assert.equal((await db.query('SELECT count(*) FROM auth_proofs WHERE user_id=$1',[target.id])).rows[0].count,'0');assert.equal((await db.query('SELECT count(*) FROM auth_sessions WHERE user_id=$1',[target.id])).rows[0].count,'1');
   }finally{if(locker.isTransactionActive)await locker.rollbackTransaction();await locker.release();await pending;}
  });
  await suite.test('an old password-reset identity read cannot insert an owner token after deletion',async()=>{
   const target=await user(),originalQuery=db.query.bind(db),originalMail=mail.send.bind(mail);let release,arrived,sends=0;const barrier=new Promise(resolve=>{arrived=resolve;}),hold=new Promise(resolve=>{release=resolve;});let pending;
   // 只暂停真实用户查询已经返回的结果；未替换任何PG数据或伪造认证结果。
   db.query=async(sql,params)=>{const result=await originalQuery(sql,params);if(sql.includes('SELECT id,email,auth_version,setting FROM users')&&params?.[0]===target.email){arrived();await hold;}return result;};mail.send=async()=>{sends++;};
   try{pending=req('/api/reset_password?email='+encodeURIComponent(target.email));await Promise.race([barrier,new Promise((_,reject)=>setTimeout(()=>reject(new Error('reset admission barrier not reached')),7000))]);await originalQuery('UPDATE users SET deleted_at=now(),auth_version=auth_version+1 WHERE id=$1',[target.id]);release();const response=await pending;assert.equal(response.status,200);assert.deepEqual(response.body,{success:true,message:''});assert.equal((await originalQuery('SELECT count(*) FROM account_verifications WHERE user_id=$1',[target.id])).rows[0].count,'0');assert.equal(sends,0);
   }finally{release();db.query=originalQuery;mail.send=originalMail;await pending;}
  });
 }finally{await app?.close();await pool.query(`DROP SCHEMA "${schema}" CASCADE`);await pool.end();for(const[k,v]of Object.entries(saved))if(v===undefined)delete process.env[k];else process.env[k]=v;}
});
