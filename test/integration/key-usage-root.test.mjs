import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {Pool} from 'pg';
import {NestFactory} from '@nestjs/core';
import {SwaggerModule,DocumentBuilder} from '@nestjs/swagger';

/**
 * 真实AppModule注册Key只读宿主；不修改fixture metadata，不访问真实凭证或厂商。
 * @param suite Node父测试上下文，同一临时schema中串行断言。
 * @returns 断言及临时应用/连接/schema清理全部完成；任何失败仍执行finally。
 */
test('production app exposes dedicated key usage and ordinary logs without compatibility fallback',async suite=>{
 // original保存测试连接，admin/schema只用于隔离随机schema的创建和删除。
 const original=process.env.DATABASE_URL;assert.ok(original);const admin=new Pool({connectionString:original,max:1}),schema='key_root_'+randomUUID().replaceAll('-','');await admin.query(`CREATE SCHEMA "${schema}"`);
 // scoped限制应用只访问本次schema；Origin与CT开关只影响本机fixture。
 const scoped=new URL(original);scoped.searchParams.set('options',`-c search_path=${schema}`);process.env.DATABASE_URL=scoped.href;process.env.PUBLIC_ORIGIN='http://localhost:5173';process.env.CRITICAL_RATE_LIMIT_ENABLE='false';
 // 实际根模块与服务类取自固定编译输出；没有测试专用Entity补丁。
 const {AppModule}=await import('../../dist/app.module.js'),{DatabaseService}=await import('../../dist/infrastructure/database/database.service.js'),{AuthService}=await import('../../dist/modules/auth/auth.service.js'),{SecretsService,keyHash}=await import('../../dist/common/secrets.service.js'),{ApiErrorFilter}=await import('../../dist/common/api-error.filter.js');
 // app是真实根应用，finally关闭；filter保持正式入口的去敏错误。
 const app=await NestFactory.create(AppModule,{logger:false});app.useGlobalFilters(new ApiErrorFilter());
 try{
  // db/auth/secrets/base属于临时应用，password为合成口令；随机端口不影响既有服务。
  await app.listen(0,'127.0.0.1');const db=app.get(DatabaseService),auth=app.get(AuthService),secrets=app.get(SecretsService),base=await app.getUrl(),password='Synthetic key root passphrase!';
  // owner是临时Root主键；key是仅测试使用的48字符原Go凭证，钱包故意为负。
  const owner=Number((await db.query("INSERT INTO users(username,password_hash,role,quota,used_quota)VALUES('key-root-owner',$1,100,-17,23)RETURNING id",[await auth.hashPassword(password)])).rows[0].id),key='R'.repeat(48);
  // token是该fixture当前Key的数据库主键，耗尽/过期状态专测readonly合同。
  const token=Number((await db.query("INSERT INTO api_keys(user_id,name,key_hash,key_ciphertext,status,remain_quota,used_quota,expired_time,created_time,allow_user_quota_query)VALUES($1,'root key',$2,$3,4,0,11,0,0,true)RETURNING id",[owner,keyHash('sk-'+key),secrets.encrypt(key)])).rows[0].id);
  /** @param path 本机API。 @param authorization 合成Key/会话；null表示匿名。 @param method 缺省GET。 @returns 未处理的真实Response。 */
  const request=(path,authorization='sk-'+key,method='GET')=>fetch(base+path,{method,headers:{...(authorization?{Authorization:'Bearer '+authorization}:{}),Origin:process.env.PUBLIC_ORIGIN}});
  await suite.test('actual root documentation contains precise readonly routes and API-key security',()=>{
   const document=SwaggerModule.createDocument(app,new DocumentBuilder().setTitle('Root fixture').setVersion('1').addBearerAuth({type:'http',scheme:'bearer'},'api-key').build());
   for(const path of ['/api/usage/token','/api/log/token']){assert.ok(document.paths[path]?.get);assert.deepEqual(document.paths[path].get.security,[{'api-key':[]}]);}
  });
  await suite.test('expired exhausted key reads signed wallet and remains unchanged through real root router',async()=>{
   const response=await request('/api/usage/token/');assert.equal(response.status,200);assert.deepEqual(await response.json(),{code:true,message:'ok',data:{object:'token_usage',name:'root key',total_granted:11,total_used:11,total_available:0,unlimited_quota:false,model_limits:{},model_limits_enabled:false,expires_at:0,user_quota:{total_available:-17,total_used:23}}});
   assert.deepEqual((await db.query('SELECT status,remain_quota,used_quota FROM api_keys WHERE id=$1',[token])).rows[0],{status:4,remain_quota:'0',used_quota:'11'});
  });
  await suite.test('root-owned key remains ordinary, and null metadata stays source-compatible in list and export',async()=>{
   await db.query("INSERT INTO usage_logs(user_id,token_id,channel,model_name,type,quota,prompt_tokens,completion_tokens,use_time,is_stream,is_historical,source_username,other)VALUES($1,$2,0,'fixture',2,0,0,0,0,false,true,'key-root-owner',$3)",[owner,token,JSON.stringify({public:'keep',root_info:{secret:'root-only'},admin_info:{secret:'admin-only'}})]);
   const result=await(await request('/api/log/token')).json();assert.equal(result.success,true);assert.equal(result.data.length,1);assert.deepEqual(JSON.parse(result.data[0].other),{public:'keep'});assert.equal(result.data[0].channel_name,'');
   await db.query("UPDATE usage_logs SET other='null' WHERE token_id=$1",[token]);assert.equal((await(await request('/api/log/token')).json()).data[0].other,'null');
   const login=await fetch(base+'/api/user/login',{method:'POST',headers:{'Content-Type':'application/json',Origin:process.env.PUBLIC_ORIGIN},body:JSON.stringify({username:'key-root-owner',password})});const session=(await login.json()).data.access_token;
   const self=await(await request('/api/log/self',session)).json();assert.equal(self.data.items[0].other,'null');
   const lines=(await(await request('/api/log/self/export',session)).text()).trim().split('\n').map(JSON.parse);assert.equal(lines[0].other,'null');assert.equal(lines.at(-1).success,true);
   for(const invalid of ['17','[17]','true']){await db.query('UPDATE usage_logs SET other=$1 WHERE token_id=$2',[invalid,token]);assert.equal((await(await request('/api/log/self',session)).json()).data.items[0].other,'{}');}
   const exact='{"":9007199254740993}';await db.query('UPDATE usage_logs SET other=$1 WHERE token_id=$2',[exact,token]);assert.equal((await(await request('/api/log/self',session)).json()).data.items[0].other,exact);
  });
  await suite.test('root middleware handles anonymous CORS preflight and does not accept sessions as keys',async()=>{
   const response=await request('/api/usage/token/',null,'OPTIONS');assert.equal(response.status,204);assert.equal(response.headers.get('Access-Control-Allow-Origin'),'*');assert.equal((await request('/api/log/token','nap_'+'x'.repeat(43))).status,401);
  });
 }finally{await app.close();await admin.query(`DROP SCHEMA "${schema}" CASCADE`);await admin.end();process.env.DATABASE_URL=original;delete process.env.CRITICAL_RATE_LIMIT_ENABLE;}
});
