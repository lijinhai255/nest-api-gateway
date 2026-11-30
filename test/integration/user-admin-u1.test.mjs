import 'reflect-metadata';
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';
import {Pool} from 'pg';
import {readFileSync} from 'node:fs';
// 实际禁网Go owning CreateUser+FinishInsert(0)输出，固定f756，不从Node实现反推。
const goOrdinarySetting=JSON.parse(readFileSync(new URL('../fixtures/go-ordinary-user-setting.json',import.meta.url),'utf8'));
import {NestFactory} from '@nestjs/core';
import {Module} from '@nestjs/common';
// compiled只指向本域固定源码输出，不能占用共享dist。
const compiled=process.env.USER_ADMIN_TEST_DIST??'../../dist';
const {UsersModule}=await import(`${compiled}/modules/users/users.module.js`);
const {AuthModule}=await import(`${compiled}/modules/auth/auth.module.js`);
const {DatabaseService}=await import(`${compiled}/infrastructure/database/database.service.js`);
const {AuthService}=await import(`${compiled}/modules/auth/auth.service.js`);
const {SecretsService}=await import(`${compiled}/common/secrets.service.js`);
const {ApiErrorFilter}=await import(`${compiled}/common/api-error.filter.js`);
const {GO_OPTIONS_LOCK,writeGoOptions}=await import(`${compiled}/infrastructure/settings/go-options.js`);
const {AUTHORIZATION_POLICY_LOCK}=await import(`${compiled}/modules/authorization/authorization.service.js`);

/** U1真实HTTP/PG：角色/目标检查、忽略财务、事务重验；不触其它业务数据库或外部服务。 */
test('Go administrator ordinary user management U1',async suite=>{
 const original=process.env.DATABASE_URL;assert.ok(original);
 const admin=new Pool({connectionString:original,max:2}),schema=`user_admin_u1_${randomUUID().replaceAll('-','')}`;
 await admin.query(`CREATE SCHEMA "${schema}"`);
 const scoped=new URL(original);scoped.searchParams.set('options',`-c search_path=${schema}`);scoped.searchParams.set('application_name',schema);process.env.DATABASE_URL=scoped.href;process.env.PUBLIC_ORIGIN='http://localhost:5173';process.env.CRITICAL_RATE_LIMIT_ENABLE='false';
 class Fixture{} Module({imports:[AuthModule,UsersModule]})(Fixture);
 let app;
 try{
  app=await NestFactory.create(Fixture,{logger:false});app.useGlobalFilters(new ApiErrorFilter());await app.listen(0,'127.0.0.1');
  const db=app.get(DatabaseService),auth=app.get(AuthService),secrets=app.get(SecretsService),base=await app.getUrl(),password='Synthetic U1 password!';
  /** @param path 实际HTTP路径。 @param options 合成请求；凭证只保存在测试内存。 @returns HTTP状态和真实业务JSON。 */
  const request=async(path,{method='GET',body,token}={})=>{const response=await fetch(base+path,{method,headers:{'Content-Type':'application/json',Origin:process.env.PUBLIC_ORIGIN,...(token?{Authorization:`Bearer ${token}`}:{})},body:body===undefined?undefined:JSON.stringify(body)});return{status:response.status,body:await response.json()};};
  const hash=await auth.hashPassword(password);
  /** @param name 唯一合成用户名。 @param role 原系统角色。 @param extras 合成DB状态。 @returns 新行ID；不模拟资金业务。 */
  const seed=async(name,role,extras={})=>{const row=(await db.query('INSERT INTO users(username,password_hash,role,display_name,group_name,aff_code,quota,used_quota,request_count,aff_count,aff_quota,aff_history_quota,email,setting)VALUES($1,$2,$3,$8,$4,$5,211,17,3,2,19,23,$6,$7)RETURNING id',[name,hash,role,extras.group??'default',name.slice(0,20),`${name}@example.invalid`,JSON.stringify({webhook_secret:'synthetic-private',language:'en'}),name])).rows[0];return Number(row.id);};
  const rootId=await seed('goldenroot',100),adminId=await seed('goldenadmin',10),peerId=await seed('goldenpeer',10),memberId=await seed('goldenmember',1,{group:'u1-custom'}),deletedId=await seed('goldendeleted',1,{group:'u1-custom'}),disabledId=await seed('goldendisabled',1);
  await db.query('UPDATE users SET deleted_at=now() WHERE id=$1',[deletedId]);await db.query('UPDATE users SET status=2 WHERE id=$1',[disabledId]);
  /** @param username 原合成账号。 @returns 由真实登录端点签发的会话。 */
  const login=async username=>{const result=await request('/api/user/login',{method:'POST',body:{username,password}});assert.equal(result.status,200,JSON.stringify(result));return result.body.data.access_token;};
  const rootToken=await login('goldenroot'),adminToken=await login('goldenadmin'),memberToken=await login('goldenmember');
  // goUserKeys来自禁网Go golden完整keys：空remark省略，sidebar_modules只属于self DTO。
  const goUserKeys=['DeletedAt','aff_code','aff_count','aff_history_quota','aff_quota','created_at','discord_id','display_name','email','github_id','group','id','inviter_id','last_login_at','linux_do_id','oidc_id','original_password','password','quota','request_count','role','setting','status','stripe_customer','telegram_id','used_quota','username','verification_code','wechat_id'].sort();
  /** @param options 合成Go设置。 @returns 在固定全局锁下完成原子更新。 */
  const configure=options=>db.transaction(async client=>{await client.query('SELECT pg_advisory_xact_lock($1)',[GO_OPTIONS_LOCK]);await writeGoOptions(client,secrets,options);});
  await configure({QuotaForNewUser:'1377',QuotaForInvitee:'13',QuotaForInviter:'17','payment_setting.compliance_confirmed':'true','payment_setting.compliance_terms_version':'v1'});
  /** @param predicate 真实PG wait屏障。 @returns 确认请求已等待；不以sleep推断先后。 */
  const waitForLock=async predicate=>{for(let attempt=0;attempt<300;attempt++){if((await db.query(`SELECT 1 FROM pg_stat_activity WHERE application_name=$1 AND wait_event_type='Lock' AND (${predicate})`,[schema])).rowCount)return;await delay(10);}assert.fail('HTTP operation did not reach expected PG lock');};
  /** @param id 待核对用户。 @returns 当前六个财务事实，后续资料写不可覆盖。 */
  const finances=async id=>(await db.query('SELECT quota,used_quota,request_count,aff_count,aff_quota,aff_history_quota FROM users WHERE id=$1',[id])).rows[0];

  await suite.test('entry authentication remains 401/403 and Admin lists all roles including soft deleted rows',async()=>{
   assert.equal((await request('/api/user/')).status,401);assert.equal((await request('/api/user/',{token:memberToken})).status,403);
   const listed=await request('/api/user/?page_size=100&sort_by=id&sort_order=asc',{token:adminToken});assert.equal(listed.status,200,JSON.stringify(listed));assert.equal(listed.body.success,true);assert.deepEqual(listed.body.data.items.map(row=>row.id),[rootId,adminId,peerId,memberId,deletedId,disabledId]);
   assert.notEqual(listed.body.data.items.find(row=>row.id===deletedId).DeletedAt,null);
   for(const row of listed.body.data.items){assert.deepEqual(Object.keys(row).sort(),goUserKeys);for(const secret of ['password_hash','auth_version','access_hash','refresh_hash'])assert.ok(!Object.hasOwn(row,secret));assert.ok(!JSON.stringify(row).includes('synthetic-private'));}
  });
  await suite.test('malformed user paths still require entry authentication before parameter errors',async()=>{
   assert.equal((await request('/api/user/not-an-id')).status,401);assert.equal((await request('/api/user/not-an-id',{token:memberToken})).status,403);const authorized=await request('/api/user/not-an-id',{token:adminToken});assert.equal(authorized.status,200);assert.equal(authorized.body.success,false);
  });
  await suite.test('Admin frontend group lookups use real configured names while ordinary users remain forbidden',async()=>{
   const adminGroups=await request('/api/group/',{token:adminToken}),rootGroups=await request('/api/group/',{token:rootToken});
   assert.equal(adminGroups.status,200,JSON.stringify(adminGroups));assert.deepEqual(adminGroups.body,rootGroups.body);assert.ok(adminGroups.body.data.includes('default'));assert.equal((await request('/api/group/',{token:memberToken})).status,403);
  });
  await suite.test('search preserves numeric ID, deleted-only, exact group, invalid-filter and sort fallback contracts',async()=>{
   for(const [query,ids]of [[`keyword=${rootId}`,[rootId]],['group=u1-custom',[deletedId,memberId]],['status=-1',[deletedId]],['status=1',[memberId,peerId,adminId,rootId]],['role=10',[peerId,adminId]],['role=bad&status=bad',[disabledId,deletedId,memberId,peerId,adminId,rootId]],['role=99',[]],['sort_by=quota%3BDROP&sort_order=bad',[disabledId,deletedId,memberId,peerId,adminId,rootId]]]){
    const result=await request('/api/user/search?page_size=100&'+query,{token:adminToken});assert.equal(result.status,200,JSON.stringify(result));assert.deepEqual(result.body.data.items.map(row=>row.id),ids,query);
   }
   const page=await request('/api/user/?p=2&ps=2&sort_by=quota&sort_order=asc',{token:adminToken});assert.equal(page.body.data.page_size,2);assert.deepEqual(page.body.data.items.map(row=>row.id),[memberId,peerId]);
  });
  await suite.test('created_at sorting uses the Go visible second and id-desc tie order',async()=>{
   const earlier=await seed('u1sorta',1),later=await seed('u1sortb',1);
   await db.query("UPDATE users SET created_at='2040-01-01T00:00:00.100Z' WHERE id=$1",[earlier]);await db.query("UPDATE users SET created_at='2040-01-01T00:00:00.900Z' WHERE id=$1",[later]);
   const sorted=await request('/api/user/search?keyword=u1sort&sort_by=created_at&sort_order=asc',{token:adminToken});assert.equal(sorted.body.data.items[0].created_at,sorted.body.data.items[1].created_at);assert.deepEqual(sorted.body.data.items.map(row=>row.id),[later,earlier]);
  });
  await suite.test('detail has Go hierarchy and 200 business failures without credentials',async()=>{
   for(const target of [adminId,peerId,rootId,deletedId]){const result=await request(`/api/user/${target}`,{token:adminToken});assert.equal(result.status,200);assert.equal(result.body.success,false);if(target!==deletedId)assert.equal(result.body.message_key,result.body.message);}
   const root=await request(`/api/user/${rootId}`,{token:rootToken});assert.equal(root.body.success,true);assert.ok(root.body.data.admin_permissions);
   const member=await request(`/api/user/${memberId}`,{token:adminToken});assert.equal(member.body.success,true);assert.equal(member.body.data.group,'u1-custom');assert.equal(member.body.data.DeletedAt,null);assert.deepEqual(Object.keys(member.body.data).sort(),[...goUserKeys,'admin_permissions'].sort());assert.equal((await request('/api/user/9999999',{token:rootToken})).body.success,false);
  });
  await suite.test('Admin creates real ordinary accounts role0 or omitted, ignores group/finance and allocates unique affiliate codes',async()=>{
   const rootBefore=await finances(rootId),adminBefore=await finances(adminId);
   for(const [index,extra]of [{},{role:0,group:''},{role:1,group:'u1-client-supplied'}].entries()){
    const result=await request('/api/user/',{method:'POST',token:adminToken,body:{username:`u1new${index}`,password,id:99999,status:2,quota:99999,used_quota:888,request_count:777,aff_count:99,aff_quota:99,aff_history_quota:99,aff_code:'goldenroot',inviter_id:rootId,email:'ignored@example.invalid',github_id:'ignored',setting:'attacker',remark:'ignored',auth_version:999,...extra}});assert.equal(result.status,200,JSON.stringify(result));assert.deepEqual(result.body,{success:true,message:''},JSON.stringify(result));
    const row=(await db.query('SELECT * FROM users WHERE username=$1',[`u1new${index}`])).rows[0];assert.equal(row.role,1);assert.equal(row.group_name,'default');assert.equal(row.status,1);assert.equal(row.email,'');assert.equal(row.github_id,'');assert.equal(row.remark,'');assert.equal(row.auth_version,'1');assert.equal(row.quota,'1377');assert.equal(row.used_quota,'0');assert.equal(row.request_count,'0');assert.equal(row.aff_count,'0');assert.equal(row.aff_quota,'0');assert.equal(row.aff_history_quota,'0');assert.equal(row.inviter_id,'0');assert.deepEqual(JSON.parse(row.setting||'{}'),goOrdinarySetting);assert.match(row.aff_code,/^[A-Za-z0-9]{4}$/);assert.notEqual(Number(row.id),99999);
    const logged=await request('/api/user/login',{method:'POST',body:{username:`u1new${index}`,password}});assert.equal(logged.status,200);assert.deepEqual(JSON.parse(logged.body.data.user.setting),goOrdinarySetting);assert.equal(logged.body.data.user.sidebar_modules,goOrdinarySetting.sidebar_modules);
    assert.equal((await db.query('SELECT count(*) AS n FROM account_creation_receipts WHERE new_user_id=$1 AND actor_id=$2 AND entrypoint=\'admin_create\'',[row.id,adminId])).rows[0].n,'1');
   }
   assert.equal((await db.query("SELECT count(DISTINCT aff_code) AS n FROM users WHERE username LIKE 'u1new%'")).rows[0].n,'3');
   assert.deepEqual(await finances(rootId),rootBefore);assert.deepEqual(await finances(adminId),adminBefore);
  });
  await suite.test('Go Unicode short names and invalid forms obey real HTTP contracts without inserting bad users',async()=>{
   const created=await request('/api/user/',{method:'POST',token:adminToken,body:{username:'用户🙂',password:'密码密码密码密码'}});assert.deepEqual(created.body,{success:true,message:''});const logged=await request('/api/user/login',{method:'POST',body:{username:'用户🙂',password:'密码密码密码密码'}});assert.equal(logged.status,200);const own=await request('/api/user/self',{method:'PUT',token:logged.body.data.access_token,body:{username:'用户🙂',display_name:'Unicode profile'}});assert.equal(own.status,200,JSON.stringify(own));assert.equal(own.body.data.username,'用户🙂');
   for(const form of [{username:'',password},{username:'x'.repeat(21),password},{username:'u1short',password:'short'},{username:'u1badtyped',password,quota:'100'},{username:'u1badrole',password,role:99}]){const rejected=await request('/api/user/',{method:'POST',token:adminToken,body:form});assert.equal(rejected.status,200);assert.equal(rejected.body.success,false);}
   const duplicate=await request('/api/user/',{method:'POST',token:adminToken,body:{username:'用户🙂',password}});assert.equal(duplicate.status,200);assert.equal(duplicate.body.success,false);assert.equal((await db.query("SELECT count(*) AS n FROM users WHERE username IN('u1short','u1badtyped','u1badrole')")).rows[0].n,'0');
  });
  await suite.test('ordinary profile uses source map fields and clears omitted group while preserving finance and bindings',async()=>{
   for(const [index,extra,group]of [[0,{},''],[1,{group:''},''],[2,{group:'u1-arbitrary'},'u1-arbitrary']]){
    const target=await seed(`u1edit${index}`,1,{group:'before'}),before=await finances(target),old=(await db.query('SELECT email,github_id,setting,password_hash FROM users WHERE id=$1',[target])).rows[0];
    const result=await request('/api/user/',{method:'PUT',token:adminToken,body:{id:target,username:`u1edit${index}`,display_name:'Edited',remark:'New remark',role:0,status:2,quota:99999,used_quota:99999,request_count:99999,aff_count:99999,aff_quota:99999,aff_history_quota:99999,email:'ignore@example.invalid',github_id:'ignore',setting:'ignore',auth_version:999,...extra}});assert.equal(result.status,200,JSON.stringify(result));assert.deepEqual(result.body,{success:true,message:''});assert.deepEqual(await finances(target),before);
    const row=(await db.query('SELECT * FROM users WHERE id=$1',[target])).rows[0];assert.equal(row.group_name,group);if(index===0){const detail=await request(`/api/user/${target}`,{token:adminToken});assert.deepEqual(Object.keys(detail.body.data).sort(),[...goUserKeys,'remark','admin_permissions'].sort());assert.equal(detail.body.data.remark,'New remark');}assert.equal(row.auth_version,'2');assert.equal(row.status,1);assert.equal(row.role,1);for(const key of ['email','github_id','setting','password_hash'])assert.equal(row[key],old[key]);
   }
   const unchanged=await seed('u1samegroup',1,{group:'keep'});const result=await request('/api/user/',{method:'PUT',token:adminToken,body:{id:unchanged,username:'u1samegroup',group:'keep'}});assert.equal(result.body.success,true);const row=(await db.query('SELECT auth_version,display_name,remark FROM users WHERE id=$1',[unchanged])).rows[0];assert.deepEqual(row,{auth_version:'1',display_name:'',remark:''});
  });
  await suite.test('user scopes remain enforced and changed groups revoke browser sessions without deleting PAT grants',async()=>{
   /** @param userId 合成owner。 @param scopes 既有PAT scope。 @returns 不打印的高熵合成PAT。 */
   const pat=async(userId,scopes)=>{const raw='nap_'+randomBytes(32).toString('hex').slice(0,43);await db.query('INSERT INTO user_access_tokens(user_id,name,token_hash,token_hint,scopes,created_at)VALUES($1,$2,$3,$4,$5::jsonb,$6)',[userId,'U1 fixture',createHash('sha256').update(raw).digest('hex'),raw.slice(-8),JSON.stringify(scopes),Math.floor(Date.now()/1000)]);return raw;};
   const readonly=await pat(adminId,['user:read']);assert.equal((await request('/api/group/',{token:readonly})).status,403);assert.equal((await request('/api/user/',{token:readonly})).status,200);assert.equal((await request('/api/user/',{method:'PUT',token:readonly,body:{id:memberId,username:'blocked'}})).status,403);
   const writer=await pat(adminId,['user:write']);assert.equal((await request('/api/user/',{token:writer})).status,403);
   const target=await seed('u1session',1,{group:'before'}),browser=await login('u1session'),personal=await pat(target,['profile:read']);
   const changed=await request('/api/user/',{method:'PUT',token:writer,body:{id:target,username:'u1session',group:'after'}});assert.deepEqual(changed.body,{success:true,message:''});
   assert.equal((await request('/api/user/self',{token:browser})).status,401);assert.equal((await request('/api/user/self',{token:personal})).status,200);assert.equal((await db.query('SELECT bool_and(revoked) AS revoked FROM auth_sessions WHERE user_id=$1',[target])).rows[0].revoked,true);
  });
  await suite.test('sensitive and higher-level operations stay denied until their vertical implementation',async()=>{
   const before=await finances(memberId);
   for(const target of [rootId,adminId,peerId]){const result=await request('/api/user/',{method:'PUT',token:adminToken,body:{id:target,username:'nochange'}});assert.equal(result.status,200);assert.equal(result.body.success,false);}
   for(const extra of [{password:'new synthetic password!'},{admin_permissions:{}},{admin_permissions:{channel:{write:true}}}]){const result=await request('/api/user/',{method:'PUT',token:adminToken,body:{id:memberId,username:'goldenmember',...extra}});assert.ok([403,501].includes(result.status));assert.equal(result.body.success,false);}
   assert.equal((await request('/api/user/',{method:'POST',token:rootToken,body:{username:'u1noadmin',password,role:10}})).status,403);
   const escalation=await request('/api/user/',{method:'POST',token:adminToken,body:{username:'u1nopeer',password,role:10}});assert.equal(escalation.status,200);assert.equal(escalation.body.success,false);
   const roleChange=await request('/api/user/',{method:'PUT',token:adminToken,body:{id:memberId,username:'goldenmember',role:10}});assert.equal(roleChange.status,200);assert.equal(roleChange.body.success,false);
   assert.deepEqual(await finances(memberId),before);
  });
  await suite.test('update rechecks actor disabled or target promoted while waiting for stable user locks',async()=>{
   for(const change of ['actor-disabled','target-promoted']){
    const operator=await seed(`u1race${change==='actor-disabled'?'a':'b'}`,10),target=await seed(`u1target${change==='actor-disabled'?'a':'b'}`,1),token=await login(`u1race${change==='actor-disabled'?'a':'b'}`);
    const runner=db.dataSource.createQueryRunner();await runner.startTransaction();await runner.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[Math.min(operator,target)]);
    let pending;
    try{pending=request('/api/user/',{method:'PUT',token,body:{id:target,username:'race-write',group:'next'}});await waitForLock("query LIKE '%FROM users%' AND query ILIKE '%FOR UPDATE%'");assert.ok((await db.query("SELECT 1 FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid WHERE a.application_name=$1 AND l.locktype='advisory' AND l.objid=$2::oid AND l.mode='ExclusiveLock' AND l.granted",[schema,AUTHORIZATION_POLICY_LOCK])).rowCount,'policy exclusive lock for implicit permission clearing must precede actor/target waits');await runner.query(change==='actor-disabled'?'UPDATE users SET status=2,auth_version=auth_version+1 WHERE id=$1':'UPDATE users SET role=10 WHERE id=$1',[change==='actor-disabled'?operator:target]);await runner.commitTransaction();const result=await pending;assert.equal(result.body.success,false);assert.ok(change==='actor-disabled'?result.status===401:result.status===200);assert.equal((await db.query('SELECT username FROM users WHERE id=$1',[target])).rows[0].username,`u1target${change==='actor-disabled'?'a':'b'}`);}finally{if(runner.isTransactionActive)await runner.rollbackTransaction();await runner.release();if(pending)await pending;}
   }
  });
  await suite.test('create waiting for settings or affiliate allocation cannot outlive its actor credentials',async()=>{
   for(const lock of ['settings','affiliate']){
    const operator=await seed(`u1create${lock==='settings'?'a':'b'}`,10),token=await login(`u1create${lock==='settings'?'a':'b'}`),runner=db.dataSource.createQueryRunner();await runner.startTransaction();await runner.query(lock==='settings'?'SELECT pg_advisory_xact_lock($1)':"SELECT pg_advisory_xact_lock(hashtextextended('new-api:affiliate-code-allocation',0))",lock==='settings'?[GO_OPTIONS_LOCK]:[]);
    let pending;
    try{pending=request('/api/user/',{method:'POST',token,body:{username:`u1blocked${lock}`,password}});await waitForLock("query ILIKE '%pg_advisory_xact_lock%'");await runner.query(lock==='settings'?'UPDATE auth_sessions SET revoked=true WHERE user_id=$1':'UPDATE users SET auth_version=auth_version+1 WHERE id=$1',[operator]);await runner.commitTransaction();const result=await pending;assert.equal(result.status,401);assert.equal((await db.query('SELECT count(*) AS n FROM users WHERE username=$1',[`u1blocked${lock}`])).rows[0].n,'0');}finally{if(runner.isTransactionActive)await runner.rollbackTransaction();await runner.release();if(pending)await pending;}
   }
  });
  await suite.test('creation cannot use a browser access credential that expired while its transaction waited',async()=>{
   const operator=await seed('u1expiry',10),token=await login('u1expiry'),runner=db.dataSource.createQueryRunner();await runner.startTransaction();await runner.query('SELECT pg_advisory_xact_lock($1)',[GO_OPTIONS_LOCK]);
   let pending;
   try{pending=request('/api/user/',{method:'POST',token,body:{username:'u1expiredchild',password}});await waitForLock("query ILIKE '%pg_advisory_xact_lock_shared%'");await runner.query('UPDATE auth_sessions SET access_expires_at=clock_timestamp() WHERE user_id=$1',[operator]);await runner.commitTransaction();const result=await pending;assert.equal(result.status,401,JSON.stringify(result));assert.equal((await db.query("SELECT count(*) AS n FROM users WHERE username='u1expiredchild'")).rows[0].n,'0');assert.equal((await db.query('SELECT count(*) AS n FROM account_creation_receipts WHERE actor_id=$1',[operator])).rows[0].n,'0');assert.equal((await db.query('SELECT count(*) AS n FROM wallet_transactions WHERE user_id=$1',[operator])).rows[0].n,'0');}finally{if(runner.isTransactionActive)await runner.rollbackTransaction();await runner.release();if(pending)await pending;}
  });
  await suite.test('successful management audit belongs to immutable ingress operator and keeps only Go op facts',async()=>{
   const created=await request('/api/user/',{method:'POST',token:adminToken,body:{username:'u1auditnew',password,role:0,email:'must-not-log@example.invalid'}});assert.deepEqual(created.body,{success:true,message:''});
   const target=Number((await db.query("SELECT id FROM users WHERE username='u1auditnew'")).rows[0].id);
   const audit=async action=>(await db.query("SELECT user_id,params_json FROM security_audit_events WHERE event_key=$1 AND params_json->'op'->'params'->>'target_user_id'=$2 ORDER BY id DESC LIMIT 1",[action,String(target)])).rows[0];
   const creation=await audit('user.create');assert.ok(creation,'user.create producer must exist');assert.equal(Number(creation.user_id),adminId);assert.deepEqual(creation.params_json,{success:true,admin_info:{admin_id:adminId,admin_username:'goldenadmin',admin_role:10,auth_method:'session'},op:{action:'user.create',params:{role:0,username:'u1auditnew',target_user_id:target}}});
   assert.deepEqual((await request('/api/user/',{method:'PUT',token:adminToken,body:{id:target,username:'u1auditrenamed',group:'default'}})).body,{success:true,message:''});const updated=await audit('user.update');assert.equal(Number(updated.user_id),adminId);assert.deepEqual(updated.params_json.op,{action:'user.update',params:{username:'u1auditnew',id:target,target_user_id:target}});
   const proof=await request('/api/verify',{method:'POST',token:rootToken,body:{method:'password',password,scope:'admin.user.update',context:{user_id:target}}});assert.equal(proof.status,200);const rawProof=proof.body.data.proof_token;
   const response=await fetch(base+'/api/user/',{method:'PUT',headers:{'Content-Type':'application/json',Origin:process.env.PUBLIC_ORIGIN,Authorization:`Bearer ${rootToken}`,'X-Security-Proof':rawProof},body:JSON.stringify({id:target,username:'u1auditrenamed',group:'default',password:'Audited replacement password!',verification_method:'client-forged'})});assert.equal(response.status,200);assert.deepEqual(await response.json(),{success:true,message:''});
   const reset=await audit('user.update');assert.equal(Number(reset.user_id),rootId);assert.deepEqual(reset.params_json.op.params,{username:'u1auditrenamed',id:target,target_user_id:target,verification_method:'password',password_reset:true,admin_permissions_updated:false});
   for(const forbidden of [password,'Audited replacement password!',rawProof,'must-not-log@example.invalid','client-forged'])assert.ok(!JSON.stringify(reset.params_json).includes(forbidden));
   const self=await request('/api/user/',{method:'PUT',token:rootToken,body:{id:rootId,username:'goldenroot',group:'default'}});assert.equal(self.body.success,true);const selfAudit=(await db.query("SELECT params_json FROM security_audit_events WHERE user_id=$1 AND event_key='user.update' ORDER BY id DESC LIMIT 1",[rootId])).rows[0];assert.equal(selfAudit.params_json.op.params.id,rootId);assert.ok(!Object.hasOwn(selfAudit.params_json.op.params,'target_user_id'));
  });
  await suite.test('audit snapshot keeps admission name while display changes during settings wait',async()=>{
   const operator=await seed('u1auditor',10),token=await login('u1auditor'),runner=db.dataSource.createQueryRunner();await runner.startTransaction();await runner.query('SELECT pg_advisory_xact_lock($1)',[GO_OPTIONS_LOCK]);let pending;
   try{pending=request('/api/user/',{method:'POST',token,body:{username:'u1auditfrozen',password}});await waitForLock("query ILIKE '%pg_advisory_xact_lock_shared%'");await runner.query("UPDATE users SET username='u1auditornow' WHERE id=$1",[operator]);await runner.commitTransaction();assert.equal((await pending).body.success,true);const row=(await db.query("SELECT params_json FROM security_audit_events WHERE user_id=$1 AND event_key='user.create' ORDER BY id DESC LIMIT 1",[operator])).rows[0];assert.ok(row);assert.deepEqual(row.params_json.admin_info,{admin_id:operator,admin_username:'u1auditor',admin_role:10,auth_method:'session'});}finally{if(runner.isTransactionActive)await runner.rollbackTransaction();await runner.release();if(pending)await pending;}
  });
  await suite.test('audit storage failure occurs after commit and cannot cause repeated account creation credits',async()=>{
   await db.query('CREATE SEQUENCE u1_audit_attempts');await db.query("CREATE FUNCTION u1_fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM nextval('u1_audit_attempts'); RAISE EXCEPTION 'synthetic audit sink failure'; END $$");await db.query("CREATE TRIGGER u1_fail_audit BEFORE INSERT ON security_audit_events FOR EACH ROW WHEN(NEW.event_key IN('user.create','user.update')) EXECUTE FUNCTION u1_fail_audit()");
   try{const created=await request('/api/user/',{method:'POST',token:adminToken,body:{username:'u1auditfault',password}});assert.deepEqual(created.body,{success:true,message:''});const user=(await db.query("SELECT id,quota FROM users WHERE username='u1auditfault'")).rows[0];assert.equal(user.quota,'1377');assert.equal((await db.query('SELECT is_called FROM u1_audit_attempts')).rows[0].is_called,true);assert.equal((await db.query('SELECT count(*) AS n FROM account_creation_receipts WHERE new_user_id=$1',[user.id])).rows[0].n,'1');assert.equal((await db.query('SELECT count(*) AS n FROM wallet_transactions WHERE user_id=$1',[user.id])).rows[0].n,'1');
    const duplicate=await request('/api/user/',{method:'POST',token:adminToken,body:{username:'u1auditfault',password}});assert.equal(duplicate.body.success,false);assert.equal((await db.query('SELECT count(*) AS n FROM account_creation_receipts WHERE new_user_id=$1',[user.id])).rows[0].n,'1');assert.equal((await db.query('SELECT count(*) AS n FROM wallet_transactions WHERE user_id=$1',[user.id])).rows[0].n,'1');assert.equal((await db.query('SELECT last_value FROM u1_audit_attempts')).rows[0].last_value,'1');
    const updated=await request('/api/user/',{method:'PUT',token:adminToken,body:{id:Number(user.id),username:'u1auditfault',display_name:'Committed',group:'default'}});assert.deepEqual(updated.body,{success:true,message:''});assert.equal((await db.query('SELECT display_name FROM users WHERE id=$1',[user.id])).rows[0].display_name,'Committed');assert.equal((await db.query('SELECT last_value FROM u1_audit_attempts')).rows[0].last_value,'2');
   }finally{await db.query('DROP TRIGGER u1_fail_audit ON security_audit_events');await db.query('DROP FUNCTION u1_fail_audit()');await db.query('DROP SEQUENCE u1_audit_attempts');}
  });
  await suite.test('suppressed profile UPDATE and rewritten INSERT fail instead of inventing successful user facts',async()=>{
   const before=(await db.query("SELECT count(*) AS n FROM security_audit_events WHERE event_key IN('user.create','user.update')")).rows[0].n;
   const target=await seed('u1trigger',1);
   await db.query("CREATE FUNCTION u1_suppress_update() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$");await db.query(`CREATE TRIGGER u1_suppress_update BEFORE UPDATE ON users FOR EACH ROW WHEN(OLD.id=${target}) EXECUTE FUNCTION u1_suppress_update()`);
   try{const result=await request('/api/user/',{method:'PUT',token:adminToken,body:{id:target,username:'u1changed',group:'new'}});assert.equal(result.status,500);assert.equal((await db.query('SELECT username FROM users WHERE id=$1',[target])).rows[0].username,'u1trigger');}finally{await db.query('DROP TRIGGER u1_suppress_update ON users');await db.query('DROP FUNCTION u1_suppress_update()');}
   await db.query("CREATE FUNCTION u1_rewrite_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.role=10;RETURN NEW; END $$");await db.query("CREATE TRIGGER u1_rewrite_insert BEFORE INSERT ON users FOR EACH ROW WHEN(NEW.username='u1triggercreate') EXECUTE FUNCTION u1_rewrite_insert()");
   try{const result=await request('/api/user/',{method:'POST',token:adminToken,body:{username:'u1triggercreate',password}});assert.equal(result.body.success,false);assert.equal((await db.query("SELECT count(*) AS n FROM users WHERE username='u1triggercreate'")).rows[0].n,'0');}finally{await db.query('DROP TRIGGER u1_rewrite_insert ON users');await db.query('DROP FUNCTION u1_rewrite_insert()');}
   assert.equal((await db.query("SELECT count(*) AS n FROM security_audit_events WHERE event_key IN('user.create','user.update')")).rows[0].n,before);
  });
 }finally{if(app)await app.close();process.env.DATABASE_URL=original;await admin.query(`DROP SCHEMA "${schema}" CASCADE`);await admin.end();}
});
