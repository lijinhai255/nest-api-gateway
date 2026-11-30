import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {Pool} from 'pg';
import {Module} from '@nestjs/common';
import {NestFactory} from '@nestjs/core';
/** root指定本域编译树；load只导入固定业务模块。 @param path 相对业务模块路径。 @returns 模块导出。 */
const root=process.env.AUTH_PRIVACY_TEST_DIST??'../../dist',load=path=>import(`${root}/${path}.js`);
const {OAuthModule}=await load('modules/oauth/oauth.module'),{UsersModule}=await load('modules/users/users.module'),{GithubClient}=await load('modules/oauth/github.client'),{AuthService}=await load('modules/auth/auth.service'),{DatabaseService}=await load('infrastructure/database/database.service'),{SecretsService}=await load('common/secrets.service'),{AccountMailService}=await load('modules/notifications/account-mail.service'),{GO_OPTIONS_LOCK,writeGoOptions}=await load('infrastructure/settings/go-options');
/** 使用真实OAuth/Auth与自助资料路由，避免替换序列化器或会话服务。 */
class Fixture{}Module({imports:[OAuthModule,UsersModule]})(Fixture);
/** 真实HTTP与随机PG；仅GitHub和邮件传输替身。 @param suite 真实HTTP子用例宿主。 @returns 验证备注不出本人响应且不被数据库删除，finally清理专属schema。 */
test('administrator-only notes remain private across password and GitHub self authentication responses',async suite=>{
 // source/oldCT保留测试前配置；schema/scoped隔离本轮数据；admin仅建删schema，app持有真实HTTP入口。
 const source=process.env.DATABASE_URL,oldCT=process.env.CRITICAL_RATE_LIMIT_ENABLE;assert.ok(source);const schema='self_private_'+randomUUID().replaceAll('-',''),admin=new Pool({connectionString:source,max:1,connectionTimeoutMillis:5000});await admin.query(`CREATE SCHEMA "${schema}"`);const scoped=new URL(source);scoped.searchParams.set('options',`-c search_path=${schema}`);process.env.DATABASE_URL=scoped.href;process.env.CRITICAL_RATE_LIMIT_ENABLE='false';let app;
 try{
  // db/auth/secrets为真实持久化/认证/加密服务，origin为本机入口，marker/password是本轮合成隐私数据。
  app=await NestFactory.create(Fixture,{logger:false});await app.listen(0,'127.0.0.1');const db=app.get(DatabaseService),auth=app.get(AuthService),secrets=app.get(SecretsService),origin=await app.getUrl(),marker='ADMIN_ONLY_NOTE_'+randomUUID(),password='Self privacy fixture password 2026!';
  // 邮件不外发；Github transport仅按固定provider路径返回合成token/profile，绝不访问真实GitHub。
  app.get(AccountMailService).send=async()=>undefined;app.get(GithubClient).transport={request:async(url)=>new Response(JSON.stringify(url.pathname.endsWith('access_token')?{access_token:'synthetic-only'}:{id:7001,login:'private-octocat',name:'Public profile',email:null}))};
  // id来自刚落盘的普通账号；marker只存管理员remark列，便于确认每种本人输出都不含该值。
  const id=Number((await db.query("INSERT INTO users(username,password_hash,display_name,remark,github_id)VALUES('private-owner',$1,'Public profile',$2,'7001')RETURNING id",[await auth.hashPassword(password),marker])).rows[0].id);
  /** @param tx 同池设置事务；先取Go options锁再写本轮加密OAuth开关。 @returns 配置落盘，无真实provider凭证。 */
  await db.transaction(async tx=>{await tx.query('SELECT pg_advisory_xact_lock($1)',[GO_OPTIONS_LOCK]);await writeGoOptions(tx,secrets,{GitHubOAuthEnabled:'true',GitHubClientId:'fixture-client',GitHubClientSecret:'fixture-secret'});});
  /** @param path 本机API路径。 @param options 可选method/body/token/cookie/proof，只使用合成凭证。 @returns 真实HTTP状态、JSON及只驻内存的Set-Cookie。 */
  const request=async(path,{method='GET',body,token,cookie,proof}={})=>{const response=await fetch(origin+path,{method,headers:{Origin:process.env.PUBLIC_ORIGIN,'content-type':'application/json',...(token?{Authorization:'Bearer '+token}:{}),...(cookie?{Cookie:cookie}:{}),...(proof?{'X-Security-Proof':proof}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});return{status:response.status,body:await response.json(),cookies:response.headers.getSetCookie()};};
  /** @param response 本轮真实API响应。 @returns 验证完整嵌套输出没有管理员marker/remark键；不改变响应或数据库。 */
  const safe=response=>{assert.equal(response.status,200);assert.equal(response.body.success,true);assert.ok(!JSON.stringify(response.body).includes(marker),'Admin-only note marker leaked to its subject');const pending=[response.body];while(pending.length){const current=pending.pop();if(!current||typeof current!=='object')continue;for(const [key,value]of Object.entries(current)){assert.notEqual(key,'remark','Self user DTO exposed an administrator-only property');if(value&&typeof value==='object')pending.push(value);}}};
  /** @param response 原刷新Cookie响应。 @returns 只驻内存的Cookie键值，缺失时undefined；不得日志输出。 */
  const refreshCookie=response=>response.cookies.find(value=>value.startsWith('new_api_refresh='))?.split(';')[0];
  // current/cookie保存最近成功的实际AuthBundle与刷新Cookie；先赋值再断言，使RED各路径能独立复现。
  let current,cookie;
  await suite.test('password login returns public identity without administrator notes',async()=>{const response=await request('/api/user/login',{method:'POST',body:{username:'private-owner',password}});current=response.body.data;cookie=refreshCookie(response);safe(response);assert.equal(current.user.id,id);});
  await suite.test('authenticated self profile has no administrator-only property or marker',async()=>{safe(await request('/api/user/self',{token:current.access_token}));});
  await suite.test('refresh rotation retains safe user fields without returning the stored note',async()=>{const response=await request('/api/user/auth/refresh',{method:'POST',cookie});current=response.body.data;cookie=refreshCookie(response);safe(response);});
  await suite.test('password rotation emits neither the marker nor remark in flat or nested AuthBundle user fields',async()=>{const proof=(await request('/api/verify',{method:'POST',token:current.access_token,body:{method:'password',password,scope:'account.password.change',context:{}}})).body.data.proof_token;const response=await request('/api/user/self',{method:'PUT',token:current.access_token,proof,body:{original_password:password,password:'Rotated private profile password 2026!'}});current=response.body.data;cookie=refreshCookie(response);safe(response);assert.equal(current.user.id,id);});
  await suite.test('existing GitHub identity login cannot expose notes from its database user',async()=>{const flow=await request('/api/oauth/state',{method:'POST',body:{provider:'github',intent:'login'}}),nonce=flow.cookies.find(value=>value.startsWith('new_api_oauth_')).split(';')[0];const response=await request('/api/oauth/github?'+new URLSearchParams({state:flow.body.data.flow_token,code:'synthetic'}),{cookie:nonce});current=response.body.data;cookie=refreshCookie(response);safe(response);assert.equal(current.session.login_method,'github');assert.equal(current.user.id,id);});
  await suite.test('GitHub self and refresh share the same safe self DTO',async()=>{safe(await request('/api/user/self',{token:current.access_token}));const response=await request('/api/user/auth/refresh',{method:'POST',cookie});current=response.body.data;safe(response);assert.equal(current.session.login_method,'github');});
  await suite.test('privacy projection leaves administrator note stored unchanged and does not mint a replacement user',async()=>{assert.equal((await db.query('SELECT remark FROM users WHERE id=$1',[id])).rows[0].remark,marker);assert.equal((await db.query('SELECT count(*) AS n FROM users')).rows[0].n,'1');});
 }finally{await app?.close();process.env.DATABASE_URL=source;if(oldCT===undefined)delete process.env.CRITICAL_RATE_LIMIT_ENABLE;else process.env.CRITICAL_RATE_LIMIT_ENABLE=oldCT;await admin.query(`DROP SCHEMA "${schema}" CASCADE`);await admin.end();}
});
