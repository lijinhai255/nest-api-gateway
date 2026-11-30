import 'reflect-metadata';
import assert from 'node:assert/strict';
import {randomUUID,createHmac} from 'node:crypto';
import test from 'node:test';
import {NestFactory} from '@nestjs/core';
import {Pool} from 'pg';
const root=process.env.AUTH_U2_TEST_DIST??'../../dist';
const {AuthModule}=await import(`${root}/modules/auth/auth.module.js`);
const {AuthService}=await import(`${root}/modules/auth/auth.service.js`);
const {DatabaseService}=await import(`${root}/infrastructure/database/database.service.js`);
const {SecretsService}=await import(`${root}/common/secrets.service.js`);
/** 真实HTTP及PG；仅合成角色/规则，不接真实OAuth/邮件或管理资源写宿主。 */
test('Auth U2 projects live safe capabilities and keeps proof role boundaries',async suite=>{
 const saved=Object.fromEntries(['DATABASE_URL','PUBLIC_ORIGIN','CRITICAL_RATE_LIMIT_ENABLE'].map(k=>[k,process.env[k]]));
 const admin=new Pool({connectionString:saved.DATABASE_URL,max:1}),schema='auth_u2_'+randomUUID().replaceAll('-','');await admin.query(`CREATE SCHEMA "${schema}"`);
 const url=new URL(saved.DATABASE_URL);url.searchParams.set('options',`-c search_path=${schema}`);process.env.DATABASE_URL=url.href;process.env.PUBLIC_ORIGIN='http://127.0.0.1:5173';process.env.CRITICAL_RATE_LIMIT_ENABLE='false';let app;
 try{
  app=await NestFactory.create(AuthModule,{logger:false});await app.listen(0,'127.0.0.1');const base=await app.getUrl(),db=app.get(DatabaseService),auth=app.get(AuthService),password='Synthetic U2 password!';
  await db.query("INSERT INTO users(username,password_hash,role,remark)VALUES('root',$1,100,'private-note'),('admin',$1,10,'private-note'),('member',$1,1,'private-note')",[await auth.hashPassword(password)]);
  const id=Number((await db.query("SELECT id FROM users WHERE username='admin'")).rows[0].id);
  const request=async(path,{method='GET',token,body,cookie,proof}={})=>{const response=await fetch(base+path,{method,headers:{Origin:process.env.PUBLIC_ORIGIN,'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`} :{}),...(cookie?{Cookie:cookie}:{}),...(proof?{'X-Security-Proof':proof}:{})},body:body===undefined?undefined:JSON.stringify(body)});return{status:response.status,body:await response.json(),cookies:response.headers.getSetCookie()};};
  const login=async(username)=>request('/api/user/login',{method:'POST',body:{username,password}});
  const adminLogin=await login('admin'),rootLogin=await login('root'),memberLogin=await login('member');
  const token=adminLogin.body.data.access_token;
  await suite.test('login/self/refresh read the current full matrix without exposing policy or remarks',async()=>{
   assert.equal(adminLogin.body.data.user.permissions.admin_permissions.channel.read,true);
   assert.equal(rootLogin.body.data.user.permissions.admin_permissions.task_plugin.bind,true);
   assert.equal(memberLogin.body.data.user.permissions.admin_permissions.channel.read,false);
   await db.query("INSERT INTO authorization_policy_rules(subject,resource,action,effect)VALUES($1,'audit','read','allow'),($1,'channel','read','deny')",[`user:${id}`]);
   const self=await request('/api/user/self',{token});assert.equal(self.status,200);assert.equal(self.body.data.permissions.admin_permissions.audit.read,true);assert.equal(self.body.data.permissions.admin_permissions.channel.read,false);
   assert.equal(JSON.stringify(self.body).includes('private-note'),false);assert.equal(JSON.stringify(self.body).includes(`user:${id}`),false);
   const again=await login('admin'),cookie=again.cookies.find(c=>c.startsWith('new_api_refresh=')).split(';')[0];
   await db.query("DELETE FROM authorization_policy_rules WHERE subject=$1",[`user:${id}`]);
   const refreshed=await request('/api/user/auth/refresh',{method:'POST',cookie});assert.equal(refreshed.status,200);assert.equal(refreshed.body.data.user.permissions.admin_permissions.audit.read,false);assert.equal(refreshed.body.data.user.permissions.admin_permissions.channel.read,true);
  });
  await suite.test('projection read failure rolls back login and refresh rotation without a new Cookie/session',async()=>{
   const before=Number((await db.query('SELECT count(*) FROM auth_sessions')).rows[0].count),fresh=await login('admin'),cookie=fresh.cookies.find(c=>c.startsWith('new_api_refresh=')).split(';')[0],sid=fresh.body.data.session.sid;
   await db.query('ALTER TABLE authorization_policy_rules RENAME TO held_policy_rules');
   try{
    const failed=await login('admin');assert.equal(failed.status,500);assert.equal(failed.cookies.length,0);
    assert.equal(Number((await db.query('SELECT count(*) FROM auth_sessions')).rows[0].count),before+1);
    const rotated=await request('/api/user/auth/refresh',{method:'POST',cookie});assert.equal(rotated.status,500);assert.equal(rotated.cookies.length,0);
    assert.equal((await db.query('SELECT revoked FROM auth_sessions WHERE id=$1',[sid])).rows[0].revoked,false);
    assert.equal(Number((await db.query('SELECT count(*) FROM auth_sessions')).rows[0].count),before+1);
   }finally{await db.query('ALTER TABLE held_policy_rules RENAME TO authorization_policy_rules');}
   assert.equal((await request('/api/user/auth/refresh',{method:'POST',cookie})).status,200);
  });
  await suite.test('Admin user proofs are min10 but secret-read stays Root and create100 is only an exact context',async()=>{
   const proof=async(actor,scope,context)=>request('/api/verify',{method:'POST',token:actor,body:{method:'password',password,scope,context}});
   for(const role of [10,100]){
    const signed=await proof(token,'admin.user.create',{role});assert.equal(signed.status,200);
    const req={headers:{authorization:`Bearer ${token}`,'x-security-proof':signed.body.data.proof_token},method:'POST',path:'/api/user'};
    const consumed=await auth.consumeProof(req,'admin.user.create',{role});assert.equal(consumed.user.role,10);
    await assert.rejects(auth.consumeProof(req,'admin.user.create',{role}),e=>e.getStatus()===403);
   }
   for(const role of [1,11])assert.equal((await proof(token,'admin.user.create',{role})).status,400);
   assert.equal((await proof(token,'admin.user.create',{role:10,extra:1})).status,400);
   assert.equal((await proof(memberLogin.body.data.access_token,'admin.user.update',{user_id:id})).status,403);
   assert.equal((await request('/api/verify/methods?scope=channel.key.read',{token})).status,403);
   assert.equal(Number((await db.query('SELECT count(*) FROM users WHERE role=100')).rows[0].count),1);
  });
  await suite.test('password rotation projects current Admin matrix and rolls back late projection failures',async()=>{
   await db.query("INSERT INTO authorization_policy_rules(subject,resource,action,effect)VALUES($1,'audit','read','allow')",[`user:${id}`]);
   const current=(await login('admin')).body.data,proof=(await request('/api/verify',{method:'POST',token:current.access_token,body:{method:'password',password,scope:'account.password.change',context:{}}})).body.data.proof_token;
   const before=(await db.query('SELECT password_hash,auth_version FROM users WHERE id=$1',[id])).rows[0];
   await db.query('CREATE FUNCTION break_password_projection()RETURNS trigger LANGUAGE plpgsql AS $$BEGIN ALTER TABLE authorization_policy_rules RENAME TO late_held_rules; RETURN NEW; END$$');await db.query('CREATE TRIGGER break_password_projection AFTER UPDATE OF password_hash ON users FOR EACH ROW EXECUTE FUNCTION break_password_projection()');
   try{
    // 本片只装AuthModule；调用其真实公共方法，PUTself完整HTTP由既有privacy/session回归覆盖。
    const req={headers:{authorization:`Bearer ${current.access_token}`,'x-security-proof':proof},method:'PUT',path:'/api/user/self'};let cookieWrites=0;
    await assert.rejects(auth.changeOwnPassword(req,{cookie(){cookieWrites++;},setHeader(){}},{original_password:password,password:'New U2 password!'}));assert.equal(cookieWrites,0);
    assert.deepEqual((await db.query('SELECT password_hash,auth_version FROM users WHERE id=$1',[id])).rows[0],before);
    assert.equal((await db.query('SELECT revoked FROM auth_sessions WHERE id=$1',[current.session.sid])).rows[0].revoked,false);
   }finally{await db.query('DROP TRIGGER break_password_projection ON users');await db.query('DROP FUNCTION break_password_projection()');}
   const nextProof=(await request('/api/verify',{method:'POST',token:current.access_token,body:{method:'password',password,scope:'account.password.change',context:{}}})).body.data.proof_token;
   const result=await auth.changeOwnPassword({headers:{authorization:`Bearer ${current.access_token}`,'x-security-proof':nextProof},method:'PUT',path:'/api/user/self'},{cookie(){},setHeader(){}},{original_password:password,password:'New U2 password!'});
   assert.equal(result.user.permissions.admin_permissions.audit.read,true);assert.equal(result.user.remark,undefined);
  });
  await suite.test('GitHub primary and real MFA completion both use the asynchronous current projection',async()=>{
   const req={headers:{},ip:'127.0.0.1'};
   const issue=()=>db.transaction(async client=>{const row=(await client.query('SELECT * FROM users WHERE id=$1 FOR UPDATE',[id])).rows[0];return auth.completePrimaryLogin(client,req,row,{method:'github'});});
   const github=await issue();assert.equal(github.bundle.session.login_method,'github');assert.equal(github.bundle.user.permissions.admin_permissions.audit.read,true);
   // 固定RFC密钥仅为测试合成因子，由真实TwoFactorService解密/校验，不替换验证方法。
   const secret='GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';await db.query('INSERT INTO two_fas(user_id,secret_ciphertext,is_enabled)VALUES($1,$2,true)',[id,app.get(SecretsService).encrypt(secret)]);
   const pending=await issue();assert.equal(pending.challenge.require_verification,true);assert.equal(pending.bundle,undefined);
   await db.query('DELETE FROM authorization_policy_rules WHERE subject=$1',[`user:${id}`]);
   const counter=Buffer.alloc(8);counter.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)));const hash=createHmac('sha1',Buffer.from('12345678901234567890')).update(counter).digest(),offset=hash[19]&15,code=String((hash.readUInt32BE(offset)&0x7fffffff)%1000000).padStart(6,'0');
   const completed=await request('/api/user/login/verify',{method:'POST',body:{flow_token:pending.challenge.flow_token,code}});assert.equal(completed.status,200);assert.equal(completed.body.data.session.login_method,'github');assert.equal(completed.body.data.user.permissions.admin_permissions.audit.read,false);assert.equal(completed.body.data.user.permissions.admin_permissions.channel.read,true);
  });
 }finally{await app?.close();await admin.query(`DROP SCHEMA "${schema}" CASCADE`);await admin.end();for(const[k,v]of Object.entries(saved))if(v===undefined)delete process.env[k];else process.env[k]=v;}
});
