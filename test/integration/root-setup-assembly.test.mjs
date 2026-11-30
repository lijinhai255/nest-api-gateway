import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {Pool} from 'pg';
import {NestFactory} from '@nestjs/core';

/** 生产AppModule及同一ORM注册表的真实HTTP/PG验收；每个场景只使用独立合成schema。 */
test('production root setup assembly preserves bootstrap accounting and stored modes',async suite=>{
 // compiled为固定输出，original/admin仅用于本次schema创建与最终删除。
 const compiled=process.env.ROOT_ASSEMBLY_DIST??'../../dist',original=process.env.DATABASE_URL;assert.ok(original);
 const admin=new Pool({connectionString:original,max:1}),schema='root_assembly_'+randomUUID().replaceAll('-','');await admin.query(`CREATE SCHEMA "${schema}"`);
 const scoped=new URL(original);scoped.searchParams.set('options',`-c search_path=${schema}`);process.env.DATABASE_URL=scoped.href;process.env.PUBLIC_ORIGIN='http://127.0.0.1:5173';
 const {AppModule}=await import(`${compiled}/app.module.js`),{DatabaseService}=await import(`${compiled}/infrastructure/database/database.service.js`),{ApiErrorFilter}=await import(`${compiled}/common/api-error.filter.js`);
 let app,db,base;
 /** @returns 启动实际生产模块，无fixture entity补丁或服务替身。 */
 const open=async()=>{app=await NestFactory.create(AppModule,{logger:false});app.useGlobalFilters(new ApiErrorFilter());await app.listen(0,'127.0.0.1');db=app.get(DatabaseService);base=await app.getUrl();};
 try{
  await open();const password='Synthetic assembly Root password!';
  /** @param path 本机API路径。 @param body 可省略Go表单。 @returns HTTP/Go信封，不创建外部请求。 */
  const request=async(path,body)=>{const r=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',Origin:process.env.PUBLIC_ORIGIN},body:body===undefined?undefined:JSON.stringify(body)});return{status:r.status,body:await r.json()};};
  await suite.test('production metadata registers marker and immutable Root receipt relations',()=>{
   assert.equal(db.dataSource.getMetadata('SystemSetup').tableName,'system_setup');const receipt=db.dataSource.getMetadata('RootBootstrapReceipt');assert.equal(receipt.tableName,'root_bootstrap_receipts');const relation=receipt.findRelationWithPropertyPath('user');assert.equal(relation.inverseEntityMetadata.tableName,'users');assert.equal(relation.onDelete,'NO ACTION');assert.equal(relation.isCascadeRemove,false);
  });
  await suite.test('first setup exposes Go state and exact balance with persistent public modes',async()=>{
   assert.deepEqual((await request('/api/setup')).body.data,{status:false,root_init:false,database_type:'postgres'});
   const setup=await request('/api/setup',{username:'root',password,confirmPassword:password,SelfUseModeEnabled:true,DemoSiteEnabled:true});assert.equal(setup.status,200);assert.equal(setup.body.success,true);assert.equal(setup.body.data,null);
   const user=(await db.query('SELECT id,quota,display_name FROM users')).rows[0];assert.equal(user.quota,'100000000');assert.equal(user.display_name,'Root User');
   const receipt=await db.dataSource.getRepository('RootBootstrapReceipt').findOneOrFail({where:{id:1},relations:{user:true}});assert.equal(receipt.user_id,Number(user.id));assert.equal(receipt.user.quota,100000000);assert.equal(receipt.amount,100000000);assert.equal(receipt.balance_before,0);assert.equal(receipt.balance_after,100000000);
   const marker=await db.dataSource.getRepository('SystemSetup').findOneByOrFail({id:1});assert.ok(marker.initialized_at>0);
   const status=(await request('/api/status')).body.data;assert.equal(status.demo_site_enabled,true);assert.equal(status.self_use_mode_enabled,true);
   assert.equal((await request('/api/user/login',{username:'root',password})).body.data.user.quota,100000000);
   for(const table of ['account_creation_receipts','wallet_transactions','usage_logs','api_keys'])assert.equal((await db.query(`SELECT count(*)FROM ${table}`)).rows[0].count,'0');
  });
  await suite.test('restart preserves changed wallet and old Root receipt rather than awarding again',async()=>{
   await db.query('UPDATE users SET quota=123,used_quota=456,request_count=7');await app.close();await open();
   assert.deepEqual((await request('/api/setup')).body.data,{status:true,root_init:false,database_type:''});
   assert.deepEqual((await db.query('SELECT quota,used_quota,request_count FROM users')).rows[0],{quota:'123',used_quota:'456',request_count:'7'});
   assert.equal((await db.query('SELECT count(*)FROM root_bootstrap_receipts')).rows[0].count,'1');assert.equal((await request('/api/status')).body.data.demo_site_enabled,true);
  });
 }finally{await app?.close();await admin.query(`DROP SCHEMA "${schema}" CASCADE`);await admin.end();process.env.DATABASE_URL=original;}
});
