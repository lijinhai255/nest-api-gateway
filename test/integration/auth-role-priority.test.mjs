import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {Pool} from 'pg';
import {Controller,Get,Req,Inject,Module} from '@nestjs/common';
import {NestFactory} from '@nestjs/core';
const root=process.env.AUTH_AUDIT_TEST_DIST??'../../dist';
const {AuthModule}=await import(`${root}/modules/auth/auth.module.js`);
const {AuthService}=await import(`${root}/modules/auth/auth.service.js`);
const {DatabaseService}=await import(`${root}/infrastructure/database/database.service.js`);
const {keyHash}=await import(`${root}/common/secrets.service.js`);
const {ApiErrorFilter}=await import(`${root}/common/api-error.filter.js`);
/** 只挂测试消费者；认证、PAT、role与scope错误均由真实生产服务产生。 */
class RoleConsumer {constructor(auth){this.auth=auth;}async read(req){return(await this.auth.requireUser(req,10)).user.id;}}
Inject(AuthService)(RoleConsumer,undefined,0);Controller('api/channel')(RoleConsumer);Get()(RoleConsumer.prototype,'read',Object.getOwnPropertyDescriptor(RoleConsumer.prototype,'read'));Req()(RoleConsumer.prototype,'read',0);
class RoleFixture{}Module({imports:[AuthModule],controllers:[RoleConsumer]})(RoleFixture);
/** 每套随机schema，无旧用户或外部凭证。 */
test('role middleware wins before missing PAT static scope for current downgraded users',async suite=>{
 const saved=Object.fromEntries(['DATABASE_URL','PUBLIC_ORIGIN','CRITICAL_RATE_LIMIT_ENABLE'].map(k=>[k,process.env[k]]));
 const admin=new Pool({connectionString:saved.DATABASE_URL,max:1}),schema='role_priority_'+randomUUID().replaceAll('-','');await admin.query(`CREATE SCHEMA "${schema}"`);
 const url=new URL(saved.DATABASE_URL);url.searchParams.set('options',`-c search_path=${schema}`);process.env.DATABASE_URL=url.href;process.env.PUBLIC_ORIGIN='http://127.0.0.1:5173';process.env.CRITICAL_RATE_LIMIT_ENABLE='false';let app;
 try{
  app=await NestFactory.create(RoleFixture,{logger:false});app.useGlobalFilters(new ApiErrorFilter());await app.listen(0,'127.0.0.1');
  const db=app.get(DatabaseService),auth=app.get(AuthService),base=await app.getUrl(),password='Synthetic role priority password!';
  const owner=Number((await db.query("INSERT INTO users(username,password_hash,role)VALUES('rolefixture',$1,10)RETURNING id",[await auth.hashPassword(password)])).rows[0].id);
  const login=await fetch(base+'/api/user/login',{method:'POST',headers:{'Content-Type':'application/json',Origin:process.env.PUBLIC_ORIGIN},body:JSON.stringify({username:'rolefixture',password})});const session=(await login.json()).data.access_token;
  const raw='nap_'+ 'a'.repeat(43),pat=Number((await db.query("INSERT INTO user_access_tokens(user_id,name,token_hash,token_hint,scopes,expires_at,created_at)VALUES($1,'legacy grant',$2,'aaaa','[\"profile:read\"]',0,1)RETURNING id",[owner,keyHash(raw)])).rows[0].id);
  const read=async token=>{const r=await fetch(base+'/api/channel',{headers:{Authorization:`Bearer ${token}`}});return {status:r.status,body:await r.json()};};
  await suite.test('Admin missing route grant is a scope denial',async()=>{const r=await read(raw);assert.equal(r.status,403);assert.equal(r.body.code,'ACCESS_TOKEN_SCOPE_DENIED');});
  await db.query('UPDATE users SET role=1 WHERE id=$1',[owner]);
  await suite.test('member missing route grant receives the Go role denial first',async()=>{const r=await read(raw);assert.equal(r.status,403);assert.equal(r.body.code,'AUTH_INSUFFICIENT_PRIVILEGE');assert.equal(r.body.message,'Unauthorized, insufficient privileges');assert.equal(Number((await db.query('SELECT last_used_at FROM user_access_tokens WHERE id=$1',[pat])).rows[0].last_used_at),0);});
  await suite.test('browser role denial and default member compatibility',async()=>{assert.equal((await read(session)).body.code,'AUTH_INSUFFICIENT_PRIVILEGE');assert.equal((await auth.requireUser({headers:{authorization:`Bearer ${session}`}})).user.id,owner);});
  await suite.test('server role floor configuration cannot silently disable the role gate',async()=>{for(const floor of [0,-1,NaN,1.5,Infinity])await assert.rejects(auth.requireUser({headers:{authorization:`Bearer ${raw}`}},floor),e=>!(e instanceof Error&&'getStatus'in e));});
 }finally{await app?.close();await admin.query(`DROP SCHEMA "${schema}" CASCADE`);await admin.end();for(const[k,v]of Object.entries(saved))if(v===undefined)delete process.env[k];else process.env[k]=v;}
});
