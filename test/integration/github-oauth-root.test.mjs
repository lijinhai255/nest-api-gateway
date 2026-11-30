import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {Pool} from 'pg';
import {NestFactory} from '@nestjs/core';

/**
 * 生产根模块/唯一实体清单/真实设置入口；GitHub只用合成transport，不访问外部。
 * @param suite Node测试父上下文，串行验证同一临时schema的真实API。
 * @returns 所有断言及应用/临时schema清理完成；失败仍在finally释放连接。
 */
test('production GitHub assembly gates real settings and completes an existing identity without rewards',async suite=>{
 // original保留调用方测试连接，admin只管理schema，schema为随机隔离名；不读取业务库。
 const original=process.env.DATABASE_URL;assert.ok(original);const admin=new Pool({connectionString:original,max:1}),schema='oauth_root_'+randomUUID().replaceAll('-','');await admin.query(`CREATE SCHEMA "${schema}"`);
 // scoped仅把本进程测试连接切到随机schema；Origin和CT开关用于本机合成HTTP。
 const scoped=new URL(original);scoped.searchParams.set('options',`-c search_path=${schema}`);process.env.DATABASE_URL=scoped.href;process.env.PUBLIC_ORIGIN='http://localhost:5173';process.env.CRITICAL_RATE_LIMIT_ENABLE='false';
 // 各类来自实际根编译输出；provider token仅替换测试transport，不改变生产metadata。
 const {AppModule}=await import('../../dist/app.module.js'),{DatabaseService}=await import('../../dist/infrastructure/database/database.service.js'),{AuthService}=await import('../../dist/modules/auth/auth.service.js'),{ApiErrorFilter}=await import('../../dist/common/api-error.filter.js'),{GITHUB_OAUTH_TRANSPORT}=await import('../../dist/modules/oauth/oauth.types.js');
 // app是真实Nest根应用，去敏filter与正式入口一致，最终总会关闭。
 const app=await NestFactory.create(AppModule,{logger:false});app.useGlobalFilters(new ApiErrorFilter());
 try{
  // db/auth/base为当前临时应用服务；password只是合成登录口令。
  await app.listen(0,'127.0.0.1');const db=app.get(DatabaseService),auth=app.get(AuthService),base=await app.getUrl(),password='Synthetic OAuth root passphrase!';
  // owner是临时Root的真实主键，负钱包用于证明登录不改钱，GitHub subject只属本fixture。
  const owner=Number((await db.query("INSERT INTO users(username,password_hash,role,quota,github_id)VALUES('oauth-production-root',$1,100,-29,'4242')RETURNING id",[await auth.hashPassword(password)])).rows[0].id);
  // access是本机真实会话；calls统计合成provider请求，证明被拒分支没有出站。
  let access,calls=0;
  /** @param path 当前本机API路径。 @param options 可选HTTP表单、会话或该仪式nonce Cookie。 @returns 原始响应，不吞业务错误。 */
  const request=(path,{method='GET',body,token=access,cookie}={})=>fetch(base+path,{method,headers:{'Content-Type':'application/json',Origin:process.env.PUBLIC_ORIGIN,...(token?{Authorization:'Bearer '+token}:{}),...(cookie?{Cookie:cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
  access=(await(await request('/api/user/login',{method:'POST',body:{username:'oauth-production-root',password}})).json()).data.access_token;
  /** @param key 已接入设置名。 @param value 合成配置值。 @returns 实际状态和Go信封；只向本机写测试配置。 */
  const put=async(key,value)=>{const response=await request('/api/option/',{method:'PUT',body:{key,value}});return{status:response.status,json:await response.json()};};
  await suite.test('production metadata registers both non-cascading OAuth entities and provider transport',()=>{
   const flow=db.dataSource.getMetadata('OAuthFlow');assert.equal(flow.tableName,'oauth_flows');assert.equal(flow.findRelationWithPropertyPath('user').onDelete,'NO ACTION');assert.equal(flow.findRelationWithPropertyPath('session').onDelete,'NO ACTION');
   assert.equal(db.dataSource.getMetadata('OAuthIdentityClaim').tableName,'oauth_identity_claims');assert.equal(db.dataSource.getMetadata('GatewayUser').findColumnWithPropertyName('display_name').type,'text');
   // 027仅注册内部规则实体，没有Controller或HTTP权限扩张。
   assert.equal(db.dataSource.getMetadata('AuthorizationPolicy').tableName,'authorization_policy_rules');
   app.get(GITHUB_OAUTH_TRANSPORT).request=async url=>{calls++;if(url.href==='https://github.com/login/oauth/access_token')return Response.json({access_token:'synthetic-provider-secret'});if(url.href==='https://api.github.com/user')return Response.json({id:4242,login:'synthetic-github-root',name:'Fixture',email:null});throw new Error('Unexpected external endpoint');};
  });
  await suite.test('real encrypted settings hide client secret and advertise only configured GitHub host',async()=>{
   let status=(await(await request('/api/status')).json()).data;assert.equal(status.github_oauth,false);assert.equal(status.github_client_id,'');
   const incomplete=await put('GitHubOAuthEnabled',true);assert.equal(incomplete.status,400);
   assert.equal((await put('GitHubClientId','synthetic-client')).status,200);assert.equal((await put('GitHubClientSecret','synthetic-client-secret')).status,200);assert.equal((await put('GitHubOAuthEnabled',true)).status,200);
   status=(await(await request('/api/status')).json()).data;assert.equal(status.github_oauth,true);assert.equal(status.oauth_register_enabled,true);assert.equal(status.github_client_id,'synthetic-client');assert.equal(status.discord_oauth,false);assert.ok(!JSON.stringify(status).includes('synthetic-client-secret'));
   const options=await(await request('/api/option/')).json();assert.ok(!options.data.some(row=>row.key==='GitHubClientSecret'));assert.ok(!JSON.stringify(options).includes('synthetic-client-secret'));
   const stored=(await db.query("SELECT value FROM gateway_settings WHERE key='go.option.GitHubClientSecret'")).rows[0];assert.ok(stored);assert.ok(!JSON.stringify(stored).includes('synthetic-client-secret'));
  });
  await suite.test('production callback uses per-state browser cookie and creates only a GitHub session',async()=>{
   assert.equal((await put('RegisterEnabled',false)).status,200);assert.equal((await(await request('/api/status')).json()).data.oauth_register_enabled,false);
   const response=await request('/api/oauth/state',{method:'POST',body:{provider:'github',intent:'login'},token:null});assert.equal(response.status,200);const payload=await response.json();assert.equal(payload.success,true);const state=payload.data.flow_token,cookie=response.headers.getSetCookie().find(value=>value.startsWith('new_api_oauth_')).split(';')[0];
   const path='/api/oauth/github?state='+state+'&code=synthetic-code';assert.equal((await request(path,{token:null})).status,403);assert.equal(calls,0);
   const callback=await request(path,{token:null,cookie});assert.equal(callback.status,200);const data=(await callback.json()).data;assert.equal(data.user.id,owner);assert.equal(data.session.login_method,'github');assert.equal(data.user.quota,-29);assert.ok(data.access_token);assert.equal(calls,2);assert.equal((await request(path,{token:null,cookie})).status,403);assert.equal(calls,2);
   assert.equal((await db.query('SELECT count(*) FROM account_creation_receipts')).rows[0].count,'0');assert.equal((await db.query('SELECT count(*) FROM api_keys')).rows[0].count,'0');assert.equal((await db.query('SELECT quota FROM users WHERE id=$1',[owner])).rows[0].quota,'-29');
   const claim=await db.dataSource.getRepository('OAuthIdentityClaim').findOneByOrFail({provider:'github',subject:'4242'});assert.equal(claim.user_id,owner);
  });
  await suite.test('provider disable removes discovery and rejects callback before outbound work',async()=>{
   assert.equal((await put('GitHubOAuthEnabled',false)).status,200);assert.equal((await(await request('/api/status')).json()).data.github_oauth,false);
   const response=await request('/api/oauth/state',{method:'POST',token:null,body:{provider:'github',intent:'login'}});const state=(await response.json()).data.flow_token,cookie=response.headers.getSetCookie().find(value=>value.startsWith('new_api_oauth_')).split(';')[0];
   // Go允许为已注册但关闭的provider建立state，真正交换必须在出站之前拒绝。
   const rejected=await request('/api/oauth/github?state='+state+'&code=synthetic-code',{token:null,cookie});assert.equal((await rejected.json()).success,false);assert.equal(calls,2);
  });
 }finally{await app.close();await admin.query(`DROP SCHEMA "${schema}" CASCADE`);await admin.end();process.env.DATABASE_URL=original;delete process.env.CRITICAL_RATE_LIMIT_ENABLE;}
});
