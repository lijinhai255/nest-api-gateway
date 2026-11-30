import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {Pool} from 'pg';
import {NestFactory} from '@nestjs/core';

/**
 * 生产根装配验证普通Admin垂直片；所有身份、资金与HTTP均在随机schema内。
 * @param suite 串行真实HTTP子用例，复用同一合成Admin与普通用户。
 * @returns 文档、创建、备注隐私和认证版本副作用验证完毕；失败也关闭应用并删除schema。
 */
test('production administrator ordinary user workflow preserves source preferences, money and self privacy',async suite=>{
 // original/origin/critical保留测试进程配置；admin只管理本轮随机schema，不读取业务库。
 const original=process.env.DATABASE_URL,origin=process.env.PUBLIC_ORIGIN,critical=process.env.CRITICAL_RATE_LIMIT_ENABLE;
 assert.ok(original);
 const admin=new Pool({connectionString:original,max:1}),schema='user_root_'+randomUUID().replaceAll('-','');
 await admin.query(`CREATE SCHEMA "${schema}"`);
 // scoped只隔离此进程；禁用fixture限流，真实认证与事务检查保留。
 const scoped=new URL(original);scoped.searchParams.set('options',`-c search_path=${schema}`);
 process.env.DATABASE_URL=scoped.href;process.env.PUBLIC_ORIGIN='http://localhost:5173';process.env.CRITICAL_RATE_LIMIT_ENABLE='false';
 // 所有服务来自实际AppModule；goSetting是固定源码Go golden，不能由Node实现生成预期值。
 const {AppModule}=await import('../../dist/app.module.js'),{DatabaseService}=await import('../../dist/infrastructure/database/database.service.js'),{AuthService}=await import('../../dist/modules/auth/auth.service.js'),{SecretsService}=await import('../../dist/common/secrets.service.js'),{ApiErrorFilter}=await import('../../dist/common/api-error.filter.js'),{GO_OPTIONS_LOCK,writeGoOptions}=await import('../../dist/infrastructure/settings/go-options.js'),{setupOpenApi}=await import('../../dist/openapi.js');
 const goSetting=JSON.parse(readFileSync(new URL('../fixtures/go-ordinary-user-setting.json',import.meta.url),'utf8'));
 let app;
 try{
  app=await NestFactory.create(AppModule,{logger:false,rawBody:true});app.useGlobalFilters(new ApiErrorFilter());setupOpenApi(app);await app.listen(0,'127.0.0.1');
  // db/auth/secrets来自生产DI；password/marker只属合成身份，不包含任何真实凭证。
  const db=app.get(DatabaseService),auth=app.get(AuthService),secrets=app.get(SecretsService),base=await app.getUrl(),password='Synthetic root user workflow!',marker='private-management-'+randomUUID();
  const actorId=Number((await db.query("INSERT INTO users(username,password_hash,role,quota,remark)VALUES('admin-root-fixture',$1,10,-37,$2)RETURNING id",[await auth.hashPassword(password),marker])).rows[0].id);
  await db.transaction(async client=>{await client.query('SELECT pg_advisory_xact_lock($1)',[GO_OPTIONS_LOCK]);await writeGoOptions(client,secrets,{QuotaForNewUser:'1377','payment_setting.compliance_confirmed':'true','payment_setting.compliance_terms_version':'v1'});});
  /** @param path 当前本机API路径。 @param options 只驻内存的合成请求。 @returns 真实HTTP状态和JSON，不吞业务失败。 */
  const request=async(path,{method='GET',body,token}={})=>{const response=await fetch(base+path,{method,headers:{'Content-Type':'application/json',Origin:process.env.PUBLIC_ORIGIN,...(token?{Authorization:'Bearer '+token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});return{status:response.status,body:await response.json()};};
  // actor由真实口令登录签发；targetId/memberToken稍后由真正创建及登录获得。
  const actor=await request('/api/user/login',{method:'POST',body:{username:'admin-root-fixture',password}});
  assert.equal(actor.status,200);const actorToken=actor.body.data.access_token;let targetId,memberToken;
  await suite.test('actual root controller documents Admin workflow and rejects anonymous calls before fallback',async()=>{
   const document=(await request('/docs-json')).body;assert.match(document.paths['/api/user'].post.summary,/Admin creates ordinary/);assert.match(document.paths['/api/user'].put.summary,/Admin updates lower-user profile\/password/);assert.match(document.paths['/api/user'].put.summary,/only Root writes matrices/);
   assert.equal((await request('/api/user/')).status,401);assert.equal((await request('/api/user/not-an-id')).status,401);
   assert.equal((await request('/api/group/',{token:actorToken})).status,200);assert.equal(Object.hasOwn(actor.body.data.user,'remark'),false);
  });
  await suite.test('Admin creates role0 as ordinary with source default preferences and exactly one Billing receipt',async()=>{
   const created=await request('/api/user/',{method:'POST',token:actorToken,body:{username:'root-created',password,role:0,quota:999999,group:'ignored',remark:marker}});
   assert.equal(created.status,200);assert.deepEqual(created.body,{success:true,message:''});
   const row=(await db.query("SELECT * FROM users WHERE username='root-created'")).rows[0];targetId=Number(row.id);
   assert.equal(row.role,1);assert.equal(row.quota,'1377');assert.equal(row.group_name,'default');assert.equal(row.remark,'');assert.deepEqual(JSON.parse(row.setting),goSetting);
   assert.equal((await db.query('SELECT count(*) AS n FROM account_creation_receipts WHERE new_user_id=$1 AND actor_id=$2',[targetId,actorId])).rows[0].n,'1');
   const login=await request('/api/user/login',{method:'POST',body:{username:'root-created',password}});assert.equal(login.status,200);memberToken=login.body.data.access_token;assert.equal(login.body.data.user.sidebar_modules,goSetting.sidebar_modules);
  });
  await suite.test('Admin-only remark remains in management output while unchanged group preserves self session',async()=>{
   const changed=await request('/api/user/',{method:'PUT',token:actorToken,body:{id:targetId,username:'root-created',display_name:'Public display',group:'default',remark:marker,quota:999999,email:'ignored@example.invalid'}});
   assert.deepEqual(changed.body,{success:true,message:''});
   const detail=await request('/api/user/'+targetId,{token:actorToken});assert.equal(detail.body.data.remark,marker);assert.equal(detail.body.data.quota,1377);assert.equal(detail.body.data.email,'');
   const self=await request('/api/user/self',{token:memberToken});assert.equal(self.status,200);assert.equal(Object.hasOwn(self.body.data,'remark'),false);assert.ok(!JSON.stringify(self.body).includes(marker));assert.equal(self.body.data.display_name,'Public display');
  });
  await suite.test('omitted source group clears it, revokes old session and leaves all wallets and original marker unchanged',async()=>{
   const changed=await request('/api/user/',{method:'PUT',token:actorToken,body:{id:targetId,username:'root-created',remark:marker}});assert.deepEqual(changed.body,{success:true,message:''});
   assert.equal((await request('/api/user/self',{token:memberToken})).status,401);
   const row=(await db.query('SELECT group_name,quota,auth_version,remark FROM users WHERE id=$1',[targetId])).rows[0];assert.equal(row.group_name,'');assert.equal(row.quota,'1377');assert.equal(row.auth_version,'2');assert.equal(row.remark,marker);
   const actorRow=(await db.query('SELECT quota,remark FROM users WHERE id=$1',[actorId])).rows[0];assert.equal(actorRow.quota,'-37');assert.equal(actorRow.remark,marker);
   assert.equal((await request('/api/user/',{method:'POST',token:actorToken,body:{username:'forbidden-root',password,role:100}})).body.success,false);
   assert.equal((await db.query("SELECT count(*) AS n FROM users WHERE username='forbidden-root'")).rows[0].n,'0');
  });
 }finally{
  await app?.close();process.env.DATABASE_URL=original;
  if(origin===undefined)delete process.env.PUBLIC_ORIGIN;else process.env.PUBLIC_ORIGIN=origin;
  if(critical===undefined)delete process.env.CRITICAL_RATE_LIMIT_ENABLE;else process.env.CRITICAL_RATE_LIMIT_ENABLE=critical;
  await admin.query(`DROP SCHEMA "${schema}" CASCADE`);await admin.end();
 }
});
