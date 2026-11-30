import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {Pool} from 'pg';
import {Module} from '@nestjs/common';
import {NestFactory} from '@nestjs/core';
import {SwaggerModule,DocumentBuilder} from '@nestjs/swagger';
const compiled=process.env.KEY_USAGE_TEST_DIST??'../../dist';
const load=path=>import(`${compiled}/${path}.js`);

/** @param suite 合成真实HTTP/PG父套件。 @returns 专用只读Key用量与日志契约；不请求真实Key或上游。 */
test('Go read-only key usage and token logs preserve privacy, raw numbers, flags and auth boundaries',async suite=>{
 const {KeyUsageModule}=await load('modules/key-usage/key-usage.module').catch(()=>({}));assert.equal(typeof KeyUsageModule,'function','missing dedicated key usage module');
 const {AuthModule}=await load('modules/auth/auth.module'),{ApiKeysModule}=await load('modules/api-keys/api-keys.module'),{DatabaseService}=await load('infrastructure/database/database.service'),{AuthService}=await load('modules/auth/auth.service'),{ApiKeysService}=await load('modules/api-keys/api-keys.service'),{SecretsService,keyHash}=await load('common/secrets.service'),{ApiErrorFilter}=await load('common/api-error.filter');
 const original=process.env.DATABASE_URL;assert.ok(original);const admin=new Pool({connectionString:original}),schema=`key_usage_${randomUUID().replaceAll('-','')}`;await admin.query(`CREATE SCHEMA "${schema}"`);const scoped=new URL(original);scoped.searchParams.set('options',`-c search_path=${schema}`);process.env.DATABASE_URL=scoped.href;process.env.PUBLIC_ORIGIN='http://localhost:5173';process.env.CRITICAL_RATE_LIMIT_ENABLE='false';
 class Fixture{}Module({imports:[AuthModule,ApiKeysModule,KeyUsageModule]})(Fixture);let app;
 try{
  app=await NestFactory.create(Fixture,{logger:false});app.useGlobalFilters(new ApiErrorFilter());await app.listen(0,'127.0.0.1');const db=app.get(DatabaseService),auth=app.get(AuthService),keys=app.get(ApiKeysService),secrets=app.get(SecretsService),base=await app.getUrl(),password='Synthetic key usage passphrase!';
  const hash=await auth.hashPassword(password),owner=Number((await db.query("INSERT INTO users(username,password_hash,role,quota,used_quota,email)VALUES('key-usage-owner',$1,100,-12345,19,'private-email-marker@example.test')RETURNING id",[hash])).rows[0].id),other=Number((await db.query("INSERT INTO users(username,password_hash,quota)VALUES('key-usage-other',$1,100)RETURNING id",[hash])).rows[0].id);
  const form={name:'usage key',remain_quota:100,expired_time:-1,unlimited_quota:false,group:'default',model_limits_enabled:false,model_limits:'',allow_ips:''};
  const created=await keys.create(owner,form),keyId=created.id,foreign=await keys.create(other,form);const raw=`sk-${secrets.decrypt((await db.query('SELECT key_ciphertext FROM api_keys WHERE id=$1',[keyId])).rows[0].key_ciphertext)}`;
  const request=async(path,authorization=raw,{method='GET',body,headers={}}={})=>{const response=await fetch(base+path,{method,headers:{...(authorization?{authorization:authorization.startsWith('Bearer ')||authorization.startsWith('bearer ')?authorization:`Bearer ${authorization}`}:{ }),'content-type':'application/json',...headers},...(body===undefined?{}:{body:JSON.stringify(body)})});const text=await response.text();return{status:response.status,headers:response.headers,text,json:text?JSON.parse(text):undefined};};
  const usage=()=>request('/api/usage/token/'),logs=query=>request('/api/log/token'+(query??''));
  await suite.test('OpenAPI publishes exact readonly budget and ordinary log schemas with the correct API-key scheme',async()=>{
   const document=SwaggerModule.createDocument(app,new DocumentBuilder().setTitle('Key usage fixture').setVersion('1').addBearerAuth({type:'http',scheme:'bearer'},'api-key').build());
   const usage=document.paths['/api/usage/token'].get,logs=document.paths['/api/log/token'].get;
   assert.deepEqual(usage.security,[{'api-key':[]}]);assert.equal(usage.responses['200'].content['application/json'].schema.oneOf[0].properties.data.properties.total_granted.format,'int64');
   assert.equal(logs.responses['200'].content['application/json'].schema.properties.data.maxItems,1000);
  });
  await suite.test('usage exact code envelope has no secret or user identity and defaults to no wallet disclosure',async()=>{
   await db.query('UPDATE api_keys SET used_quota=7,model_limits=$1 WHERE id=$2',[' x,,__proto__,constructor,x',keyId]);const response=await usage();assert.equal(response.status,200);assert.deepEqual(response.json,{code:true,message:'ok',data:{object:'token_usage',name:'usage key',total_granted:107,total_used:7,total_available:100,unlimited_quota:false,model_limits:{' x':true,'':true,['__proto__']:true,constructor:true,x:true},model_limits_enabled:false,expires_at:0}});
   for(const marker of [raw,'password_hash','private-email-marker','key_ciphertext','user_id','auth_version'])assert.ok(!response.text.includes(marker),marker);assert.equal(response.headers.get('cache-control'),'no-store');
  });
  await suite.test('strict flag create update preserve and disable genuinely controls signed owner wallet projection',async()=>{
   const session=(await request('/api/user/login',null,{method:'POST',body:{username:'key-usage-owner',password}})).json.data.access_token;
   const enabled=await request('/api/token',session,{method:'POST',body:{...form,name:'flag-enabled',allow_user_quota_query:true}});assert.equal(enabled.status,200);assert.equal(enabled.json.data.allow_user_quota_query,true);
   assert.equal((await request('/api/token',session,{method:'PUT',body:{...form,id:keyId,allow_user_quota_query:true}})).status,200);assert.deepEqual((await usage()).json.data.user_quota,{total_available:-12345,total_used:19});
   await request('/api/token',session,{method:'PUT',body:{...form,id:keyId}});assert.ok((await usage()).json.data.user_quota);
   await request('/api/token',session,{method:'PUT',body:{...form,id:keyId,allow_user_quota_query:false}});assert.equal((await usage()).json.data.user_quota,undefined);
   for(const value of ['true',1,null])assert.equal((await request('/api/token',session,{method:'PUT',body:{...form,id:keyId,allow_user_quota_query:value}})).status,400);
   assert.equal((await db.query('SELECT quota,used_quota FROM users WHERE id=$1',[owner])).rows[0].quota,'-12345');
  });
  await suite.test('unsafe total granted stays exact JSON numeric lexeme rather than rounding or stringifying',async()=>{
   await db.query('UPDATE api_keys SET remain_quota=$1,used_quota=2 WHERE id=$2',[Number.MAX_SAFE_INTEGER,keyId]);const response=await usage();assert.equal(response.status,200);assert.match(response.text,/"total_granted":9007199254740993/u);
   let lexeme;JSON.parse(response.text,(key,value,context)=>{if(key==='total_granted')lexeme=context.source;return value;});assert.equal(lexeme,'9007199254740993');assert.ok(!response.text.includes('"9007199254740993"'));
   await db.query('UPDATE api_keys SET remain_quota=100,used_quota=7 WHERE id=$1',[keyId]);
  });
  await suite.test('only expired exhausted readonly is allowed; explicit disable owner state and IP still reject without mutation',async()=>{
   for(const status of [1,3,4]){await db.query('UPDATE api_keys SET status=$1,remain_quota=0,expired_time=0 WHERE id=$2',[status,keyId]);assert.equal((await usage()).status,200);assert.equal((await logs()).status,200);assert.equal((await db.query('SELECT status FROM api_keys WHERE id=$1',[keyId])).rows[0].status,status);}
   await db.query('UPDATE api_keys SET status=2 WHERE id=$1',[keyId]);assert.equal((await usage()).status,401);assert.equal((await logs()).status,401);
   await db.query('UPDATE api_keys SET status=1,allow_ips=$1 WHERE id=$2',['10.0.0.0/8',keyId]);assert.equal((await usage()).status,403);assert.equal((await logs()).status,403);
   await db.query("UPDATE api_keys SET allow_ips='' WHERE id=$1",[keyId]);await db.query('UPDATE users SET status=2 WHERE id=$1',[owner]);assert.equal((await usage()).status,403);await db.query('UPDATE users SET status=1,deleted_at=now() WHERE id=$1',[owner]);assert.equal((await logs()).status,401);await db.query('UPDATE users SET deleted_at=NULL WHERE id=$1',[owner]);
   await db.query('UPDATE api_keys SET deleted_at=now() WHERE id=$1',[keyId]);assert.equal((await usage()).status,401);await db.query('UPDATE api_keys SET deleted_at=NULL WHERE id=$1',[keyId]);
  });
  await suite.test('Go raw log auth and usage second Bearer parsing stay distinct without weakening normal auth',async()=>{
   const legacy='L'.repeat(48);await db.query("INSERT INTO api_keys(user_id,name,key_hash,key_ciphertext,remain_quota,expired_time,created_time)VALUES($1,'legacy',$2,$3,1,1700000001,0)",[owner,keyHash('sk-'+legacy),secrets.encrypt(legacy)]);
   for(const header of [legacy,'sk-'+legacy]){assert.equal((await request('/api/log/token',null,{headers:{authorization:header}})).status,200);const rejected=await request('/api/usage/token/',null,{headers:{authorization:header}});assert.equal(rejected.status,401);assert.equal(rejected.json.message,'Invalid Bearer token');}
   assert.equal((await request('/api/usage/token/',null,{headers:{authorization:'bearer sk-'+legacy}})).json.data.expires_at,1700000001);
   assert.equal((await request('/api/log/token',null,{headers:{authorization:'Bearer  sk-'+legacy}})).status,200);assert.equal((await request('/api/usage/token/',null,{headers:{authorization:'Bearer  sk-'+legacy}})).status,401);
   assert.equal((await request('/api/log/token',null,{headers:{authorization:'Bearer sk-'+legacy+'-7'}})).status,200);const missing=await request('/api/usage/token/',null,{headers:{authorization:'Bearer sk-'+legacy+'-7'}});assert.equal(missing.status,200);assert.deepEqual(missing.json,{success:false,message:'Failed to get token info, please try again later'});
   await assert.rejects(keys.authenticate({headers:{authorization:legacy},ip:'127.0.0.1'},''),error=>error.getStatus()===401);
  });
  await suite.test('token logs are owner-key scoped latest1000 sequential display ids and always ordinary projection',async()=>{
   const originalOther='{"admin_info":{"password":"admin-secret-marker"},"root_info":{"api_key":"root-secret-marker"},"audit_info":{"ip":"private-audit-marker"},"channel_id":9,"channel_name":"private-channel-marker","channel_type":1,"reject_reason":"private-reject-marker","public_int":9007199254740993,"cache_ratio":0.1}';
   await db.query("INSERT INTO usage_logs(user_id,token_id,channel,model_name,type,quota,prompt_tokens,completion_tokens,use_time,is_stream,content,is_historical,source_username,source_token_name,other,source_request_id,upstream_request_id,ip)SELECT $1,$2,9,'fixture',2,3,4,5,1,false,'own-'||n,true,'frozen owner','frozen key',$3,'trace-'||n,'upstream-'||n,'192.0.2.8' FROM generate_series(1,1002)n",[owner,keyId,originalOther]);
   await db.query("INSERT INTO usage_logs(user_id,token_id,channel,model_name,type,quota,prompt_tokens,completion_tokens,use_time,is_stream,content,is_historical,other)VALUES($1,$2,1,'foreign',2,0,0,0,0,false,'foreign-log-marker',true,'{}')",[other,foreign.id]);
   const response=await logs(`?token_id=${foreign.id}&user_id=${other}&p=999&model_name=foreign`);assert.equal(response.status,200);assert.equal(response.json.success,true);assert.equal(response.json.data.length,1000);assert.equal(response.json.data[0].content,'own-1002');assert.equal(response.json.data.at(-1).content,'own-3');assert.deepEqual(response.json.data.map(row=>row.id),Array.from({length:1000},(_,i)=>i+1));
   const row=response.json.data[0];assert.equal(row.username,'frozen owner');assert.equal(row.token_name,'frozen key');assert.equal(row.channel_name,'');assert.equal(row.channel,9);assert.equal(row.token_id,keyId);assert.equal(row.request_id,'trace-1002');assert.equal(row.upstream_request_id,'upstream-1002');assert.match(row.other,/9007199254740993/u);
   for(const marker of ['foreign-log-marker','admin-secret-marker','root-secret-marker','private-audit-marker','private-channel-marker','private-reject-marker','key_ciphertext','price_snapshot','manual_adjustment_id'])assert.ok(!response.text.includes(marker),marker);
   await db.query("UPDATE usage_logs SET other='invalid json' WHERE token_id=$1 AND content='own-1002'",[keyId]);assert.equal((await logs()).json.data[0].other,'{}');
  });
  await suite.test('CORS preflight succeeds without credentials; endpoint remains strict against management sessions',async()=>{
   for(const path of ['/api/usage/token/','/api/log/token']){const preflight=await request(path,null,{method:'OPTIONS',headers:{origin:'https://example.test','access-control-request-method':'GET','access-control-request-headers':'authorization'}});assert.equal(preflight.status,204);assert.equal(preflight.headers.get('access-control-allow-origin'),'*');assert.equal(preflight.headers.get('access-control-allow-credentials'),'true');assert.equal((await request(path,null)).status,401);assert.equal((await request(path,'nap_'+'a'.repeat(43))).status,401);}
  });
  await suite.test('live log name fallback does not overwrite known frozen empty token name',async()=>{
   await db.query('UPDATE users SET username=$1 WHERE id=$2',['renamed owner',owner]);await db.query('UPDATE api_keys SET name=$1 WHERE id=$2',['renamed key',keyId]);
   // 合成旧实时行仍用真实预留FK，以区别历史快照与缺失admission名字的兼容记录。
   for(const [username,token,expected]of [['captured owner','','captured owner'],['','','renamed owner']]){const requestId=randomUUID();await db.query("INSERT INTO billing_ledger(request_id,user_id,key_id,channel_id,model_name,state,reserved,input_rate,output_rate,is_stream)VALUES($1,$2,$3,1,'fixture','settled',0,0,0,false)",[requestId,owner,keyId]);await db.query("INSERT INTO usage_logs(request_id,user_id,token_id,channel,model_name,type,quota,prompt_tokens,completion_tokens,use_time,is_stream,source_username,source_token_name,other)VALUES($1,$2,$3,1,'fixture',2,0,0,0,0,false,$4,$5,'{}')",[requestId,owner,keyId,username,token]);const row=(await logs()).json.data[0];assert.equal(row.username,expected);assert.equal(row.token_name,username?'':'renamed key');}
  });
  await suite.test('critical IP bucket precedes readonly authentication for both routes',async()=>{
   await app.close();app=undefined;process.env.CRITICAL_RATE_LIMIT_ENABLE='true';process.env.CRITICAL_RATE_LIMIT='2';process.env.CRITICAL_RATE_LIMIT_DURATION='1200';
   app=await NestFactory.create(Fixture,{logger:false});app.useGlobalFilters(new ApiErrorFilter());await app.listen(0,'127.0.0.1');const origin=await app.getUrl();
   for(const [path,expected]of [['/api/usage/token/',401],['/api/log/token',401],['/api/usage/token/',429]]){const response=await fetch(origin+path);assert.equal(response.status,expected);if(expected===429)assert.ok(Number(response.headers.get('retry-after'))>0);assert.equal(response.headers.get('access-control-allow-origin'),'*');}
  });
 }finally{await app?.close();process.env.DATABASE_URL=original;process.env.CRITICAL_RATE_LIMIT_ENABLE='false';delete process.env.CRITICAL_RATE_LIMIT;delete process.env.CRITICAL_RATE_LIMIT_DURATION;await admin.query(`DROP SCHEMA "${schema}" CASCADE`);await admin.end();}
});
