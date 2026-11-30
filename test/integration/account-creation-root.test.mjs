import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {Pool} from 'pg';
import {NestFactory} from '@nestjs/core';

/** 根模块真实HTTP验证配置→注册→Billing→ORM映射，不替换业务服务或接触外部邮件。 */
test('root assembly exposes supported account creation policy with registered financial entities',async suite=>{
 // original/scoped限定本次合成schema；root选择独立冻结编译输出。
 const original=process.env.DATABASE_URL,root=process.env.CREATION_ROOT_DIST??'../../dist';assert.ok(original);
 const admin=new Pool({connectionString:original,max:1}),schema=`creation_root_${randomUUID().replaceAll('-','')}`;await admin.query(`CREATE SCHEMA "${schema}"`);
 const scoped=new URL(original);scoped.searchParams.set('options',`-c search_path=${schema}`);process.env.DATABASE_URL=scoped.href;
 process.env.PUBLIC_ORIGIN='http://127.0.0.1:5173';process.env.GENERATE_DEFAULT_TOKEN='false';process.env.CRITICAL_RATE_LIMIT_ENABLE='false';
 const {AppModule}=await import(`${root}/app.module.js`),{DatabaseService}=await import(`${root}/infrastructure/database/database.service.js`),{AuthService}=await import(`${root}/modules/auth/auth.service.js`),{ApiErrorFilter}=await import(`${root}/common/api-error.filter.js`);
 const app=await NestFactory.create(AppModule,{logger:false});app.useGlobalFilters(new ApiErrorFilter());
 try{
  await app.listen(0,'127.0.0.1');const db=app.get(DatabaseService),auth=app.get(AuthService),base=await app.getUrl();
  const password='Synthetic root creation test!',actor=(await db.query("INSERT INTO users(username,password_hash,role,aff_code)VALUES('creation-root',$1,100,'root-ref')RETURNING id",[await auth.hashPassword(password)])).rows[0];let token;
  /** @param path 本机真实HTTP路径。 @param method HTTP方法。 @param body Go表单。 @returns 脱敏状态和业务JSON。 */
  const req=async(path,method='GET',body)=>{const r=await fetch(base+path,{method,headers:{'Content-Type':'application/json',Origin:process.env.PUBLIC_ORIGIN,...(token?{Authorization:`Bearer ${token}`}:{})},body:body===undefined?undefined:JSON.stringify(body)});return{status:r.status,body:await r.json()};};
  token=(await req('/api/user/login','POST',{username:'creation-root',password})).body.data.access_token;assert.ok(token);
  const put=(key,value)=>req('/api/option/','PUT',{key,value});
  await suite.test('receipt and nullable system actor are in the production DataSource metadata',()=>{
   assert.equal(db.dataSource.getMetadata('AccountCreationReceipt').tableName,'account_creation_receipts');
   const wallet=db.dataSource.getMetadata('WalletTransaction');assert.equal(wallet.findColumnWithPropertyName('actor_id').isNullable,true);assert.equal(wallet.findColumnWithPropertyName('actor_kind').default,'user');assert.equal(wallet.findRelationWithPropertyPath('actor').isNullable,true);assert.equal(wallet.findRelationWithPropertyPath('creation').inverseEntityMetadata.tableName,'account_creation_receipts');
  });
  await suite.test('root can activate base rewards; invitation writes are gated before any persistence',async()=>{
   assert.equal((await put('QuotaForNewUser','37')).status,200);
   assert.equal((await req('/api/status')).body.data.register_enabled,true);
   assert.equal((await put('QuotaForInviter','7')).status,400);
   assert.equal((await db.query("SELECT count(*)FROM gateway_settings WHERE key='go.option.QuotaForInviter'")).rows[0].count,'0');
   assert.equal((await req('/api/option/payment_compliance','POST',{confirmed:true})).status,200);
   assert.equal((await put('QuotaForInviter','7')).status,200);assert.equal((await put('QuotaForInvitee','5')).status,200);
  });
  await suite.test('registered user and inviter receive exact atomic credits with queryable receipts',async()=>{
   const registered=await req('/api/user/register','POST',{username:'creation-child',password,aff_code:'root-ref',quota:999999});assert.equal(registered.status,200);assert.equal(registered.body.success,true);
   const child=(await db.query("SELECT id,quota FROM users WHERE username='creation-child'")).rows[0];assert.equal(child.quota,'42');
   const inviter=(await db.query('SELECT aff_quota,aff_count FROM users WHERE id=$1',[actor.id])).rows[0];assert.deepEqual(inviter,{aff_quota:'7',aff_count:'1'});
   const receipt=await db.dataSource.getRepository('AccountCreationReceipt').findOneByOrFail({new_user_id:Number(child.id)});assert.equal(receipt.actor_id,null);
   const events=await db.dataSource.getRepository('WalletTransaction').find({where:{creation_id:receipt.id},relations:{creation:true,actor:true}});assert.equal(events.length,3);assert.ok(events.every(x=>x.actor_kind==='system_policy'&&x.actor_id===null&&x.actor===null&&x.creation.id===receipt.id));
   assert.equal((await db.query('SELECT count(*)FROM usage_logs WHERE wallet_transaction_id IS NOT NULL AND type=4')).rows[0].count,'3');
   assert.equal((await req('/api/user/register','POST',{username:'creation-child',password,aff_code:'root-ref'})).body.success,false);assert.equal((await db.query('SELECT count(*)FROM wallet_transactions')).rows[0].count,'3');
  });
  await suite.test('default-token discovery supports the real concrete-group issuer and production receipt relation',async()=>{
   assert.equal((await put('DefaultUseAutoGroup',false)).status,200);process.env.GENERATE_DEFAULT_TOKEN='true';
   try{
    const status=(await req('/api/status')).body.data;assert.equal(status.register_enabled,true);assert.equal(status.default_use_auto_group,false);
    const registered=await req('/api/user/register','POST',{username:'default-key-child',password});assert.equal(registered.status,200);assert.equal(registered.body.success,true);assert.ok(!JSON.stringify(registered.body).includes('sk-'));
    const child=(await db.query("SELECT id,quota FROM users WHERE username='default-key-child'")).rows[0];assert.equal(child.quota,'37');
    const receipt=await db.dataSource.getRepository('AccountCreationReceipt').findOneOrFail({where:{new_user_id:Number(child.id)},relations:{defaultKey:true}});assert.ok(receipt.default_key_id);assert.equal(receipt.defaultKey.user_id,Number(child.id));assert.equal(receipt.defaultKey.group_name,'');assert.equal(receipt.defaultKey.unlimited_quota,true);
    assert.equal((await db.query('SELECT count(*)FROM api_keys')).rows[0].count,'1');
   }finally{process.env.GENERATE_DEFAULT_TOKEN='false';}
  });
  await suite.test('unsupported automatic group only disables registrations that actually need a default token',async()=>{
   assert.equal((await put('DefaultUseAutoGroup',true)).status,200);process.env.GENERATE_DEFAULT_TOKEN='true';
   try{assert.equal((await req('/api/status')).body.data.register_enabled,false);assert.equal((await req('/api/user/register','POST',{username:'blocked-key',password})).status,501);assert.equal((await db.query("SELECT count(*)FROM users WHERE username='blocked-key'")).rows[0].count,'0');}finally{process.env.GENERATE_DEFAULT_TOKEN='false';}
   assert.equal((await req('/api/status')).body.data.register_enabled,true);assert.equal((await req('/api/user/register','POST',{username:'no-default-key',password})).body.success,true);assert.equal((await db.query('SELECT count(*)FROM api_keys')).rows[0].count,'1');
   await put('DefaultUseAutoGroup',false);
  });
  await suite.test('Go demo flag is a real persistent footer flag and does not invent a read-only host',async()=>{
   assert.equal((await put('DemoSiteEnabled',true)).status,200);assert.equal((await req('/api/status')).body.data.demo_site_enabled,true);
   assert.equal((await put('SystemName','Synthetic footer fixture')).status,200);assert.equal((await put('DemoSiteEnabled',false)).status,200);assert.equal((await req('/api/status')).body.data.demo_site_enabled,false);
  });
 }finally{await app.close();await admin.query(`DROP SCHEMA "${schema}" CASCADE`);await admin.end();process.env.DATABASE_URL=original;delete process.env.GENERATE_DEFAULT_TOKEN;delete process.env.CRITICAL_RATE_LIMIT_ENABLE;}
});
