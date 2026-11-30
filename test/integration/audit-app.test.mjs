import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID,createHash} from 'node:crypto';
import {Pool} from 'pg';
import {NestFactory} from '@nestjs/core';
import {ValidationPipe} from '@nestjs/common';

/** 实际AppModule/main管线验证路由、Auth、策略、精确filter与losslessHTTP装配，无合成controller替代。 */
test('production audit routes preserve Go role and resource errors, self privacy and exact JSON numbers',async suite=>{
 const original=process.env.DATABASE_URL,origin=process.env.PUBLIC_ORIGIN,critical=process.env.CRITICAL_RATE_LIMIT_ENABLE;assert.ok(original);
 const schema='audit_app_'+randomUUID().replaceAll('-',''),admin=new Pool({connectionString:original,max:1});await admin.query(`CREATE SCHEMA "${schema}"`);const scoped=new URL(original);scoped.searchParams.set('options',`-c search_path=${schema}`);process.env.DATABASE_URL=scoped.href;process.env.PUBLIC_ORIGIN='http://localhost:5173';process.env.CRITICAL_RATE_LIMIT_ENABLE='false';
 const {AppModule}=await import('../../dist/app.module.js'),{DatabaseService}=await import('../../dist/infrastructure/database/database.service.js'),{AuthService}=await import('../../dist/modules/auth/auth.service.js'),{AuthorizationService}=await import('../../dist/modules/authorization/authorization.service.js'),{ApiErrorFilter}=await import('../../dist/common/api-error.filter.js'),{setupOpenApi}=await import('../../dist/openapi.js');let app;
 try{
  app=await NestFactory.create(AppModule,{logger:false,rawBody:true});app.useGlobalPipes(new ValidationPipe({whitelist:true,forbidNonWhitelisted:true,transform:true}));app.useGlobalFilters(new ApiErrorFilter());setupOpenApi(app);await app.listen(0,'127.0.0.1');
  const db=app.get(DatabaseService),auth=app.get(AuthService),authorization=app.get(AuthorizationService),base=await app.getUrl(),password='Synthetic audit root test!',ids={},tokens={};
  /** @param path 本轮loopback路由。 @param token 合成Bearer。 @param body 可选POST体。 @returns 原JSON文本与解析对象同时保留，精度验证不依赖JSON.parse。 */
  const request=async(path,token,body)=>{const response=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{Origin:process.env.PUBLIC_ORIGIN,'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});const text=await response.text();return{status:response.status,text,body:JSON.parse(text)};};
  for(const[name,role]of [['root',100],['admin',10],['member',1]]){ids[name]=Number((await db.query('INSERT INTO users(username,password_hash,role)VALUES($1,$2,$3)RETURNING id',['audit-'+name,await auth.hashPassword(password),role])).rows[0].id);const login=await request('/api/user/login',undefined,{username:'audit-'+name,password});assert.equal(login.status,200);tokens[name]=login.body.data.access_token;}
  await suite.test('actual Swagger and route dispatcher expose audit handlers and enforce Auth before malformed query',async()=>{
   const doc=(await request('/docs-json')).body;assert.ok(doc.paths['/api/audit']);assert.ok(doc.paths['/api/audit/self']);assert.equal((await request('/api/audit?p=-1')).status,401);assert.equal((await request('/api/audit/self?p=-1')).status,401);
  });
  await suite.test('role rejection keeps AUTH code while permission rejection uses exact source envelope with no invented code',async()=>{
   const member=await request('/api/audit?p=-1',tokens.member),denied=await request('/api/audit?p=-1',tokens.admin);assert.equal(member.status,403);assert.deepEqual(member.body,{success:false,message:'Unauthorized, insufficient privileges',code:'AUTH_INSUFFICIENT_PRIVILEGE',message_key:'Unauthorized, insufficient privileges'});assert.equal(denied.status,403);assert.deepEqual(denied.body,{success:false,message:'Unauthorized, insufficient privileges'});
   await db.transaction(async client=>{await authorization.lockPolicy(client,'exclusive');await authorization.replaceUserPermissions(client,ids.admin,{audit:{read:true}});});const invalid=await request('/api/audit?p=-1',tokens.admin);assert.equal(invalid.status,200);assert.deepEqual(invalid.body,{success:false,message:'Invalid audit pagination'});
  });
  await suite.test('Go minimum-role gate precedes PAT static scope even when both would reject the same request',async()=>{
   const raw='nap_'+'a'.repeat(43);await db.query('INSERT INTO user_access_tokens(user_id,name,token_hash,token_hint,scopes,created_at)VALUES($1,$2,$3,$4,$5::jsonb,$6)',[ids.member,'source-order-fixture',createHash('sha256').update(raw).digest('hex'),raw.slice(-8),JSON.stringify(['usage:read']),Math.floor(Date.now()/1000)]);
   const rejected=await request('/api/audit?p=-1',raw);assert.equal(rejected.status,403);assert.deepEqual(rejected.body,{success:false,message:'Unauthorized, insufficient privileges',code:'AUTH_INSUFFICIENT_PRIVILEGE',message_key:'Unauthorized, insufficient privileges'});
   const own=await request('/api/audit/self?p=-1',raw);assert.equal(own.status,200);assert.deepEqual(own.body,{success:false,message:'Invalid audit pagination'});
  });
  const other='{"op":{"action":"fixture","params":{"exact":9223372036854775807,"decimal":0.1234567890123456789}},"admin_info":{"admin_id":1},"root_info":{"hidden":true},"audit_info":{"method":"GET","route":"/api/audit","path":"/api/audit","status":200,"success":true}}';
  await db.query("INSERT INTO audit_logs(id,event_id,user_id,username,actor_role,created_at,category,action,request_id,other)VALUES(9223372036854775807,'root-fixture',$1,'source-root',100,9007199254740993,'operation','fixture','fixture-only',$2::json)",[ids.root,other]);
  await db.query("INSERT INTO audit_logs(event_id,user_id,username,actor_role,created_at,category,action,request_id,other)VALUES('member-fixture',$1,'source-member',1,1710000000,'operation','fixture','fixture-only',$2::json)",[ids.member,other]);
  await suite.test('Root global preserves integer/decimal JSON numbers and source roles while Root self strips privileged metadata',async()=>{
   const global=await request('/api/audit?request_id=fixture-only',tokens.root);assert.equal(global.status,200);assert.equal(global.body.data.total,2);assert.match(global.text,/"id":9223372036854775807/);assert.match(global.text,/"created_at":9007199254740993/);assert.match(global.text,/"exact":9223372036854775807/);assert.match(global.text,/"decimal":0\.1234567890123456789/);assert.ok(!global.text.includes('source_fingerprint'));
   const self=await request('/api/audit/self?request_id=fixture-only&username=source-member&user_id='+ids.member,tokens.root);assert.equal(self.body.data.total,1);assert.equal(self.body.data.items[0].event_id,'root-fixture');for(const field of ['root_info','admin_info','audit_info'])assert.equal(Object.hasOwn(self.body.data.items[0].other,field),false);
  });
  await suite.test('delegated Admin sees only event-time member/Admin roles; empty offset still carries real count',async()=>{
   const page=await request('/api/audit?request_id=fixture-only',tokens.admin);assert.equal(page.body.data.total,1);assert.equal(page.body.data.items[0].event_id,'member-fixture');assert.equal(Object.hasOwn(page.body.data.items[0].other,'root_info'),false);assert.ok(page.body.data.items[0].other.admin_info);const empty=await request('/api/audit?request_id=fixture-only&p=100',tokens.admin);assert.equal(empty.body.data.total,1);assert.deepEqual(empty.body.data.items,[]);
  });
  await suite.test('invalid stored metadata returns a fixed failure through actual global filter rather than a partial successful page',async()=>{
   await db.query("UPDATE audit_logs SET other='{\"login_method\":false}'::json WHERE event_id='member-fixture'");const failed=await request('/api/audit?request_id=fixture-only',tokens.root);assert.equal(failed.status,500);assert.equal(failed.body.success,false);assert.equal(failed.body.message,'Unable to read audit logs');assert.equal(Object.hasOwn(failed.body,'data'),false);
  });
 }finally{await app?.close();process.env.DATABASE_URL=original;if(origin===undefined)delete process.env.PUBLIC_ORIGIN;else process.env.PUBLIC_ORIGIN=origin;if(critical===undefined)delete process.env.CRITICAL_RATE_LIMIT_ENABLE;else process.env.CRITICAL_RATE_LIMIT_ENABLE=critical;await admin.query(`DROP SCHEMA "${schema}" CASCADE`);await admin.end();}
});
