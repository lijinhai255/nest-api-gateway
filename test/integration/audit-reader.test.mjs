import 'reflect-metadata';
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import test from 'node:test';
import {NestFactory} from '@nestjs/core';
import {Pool} from 'pg';
const root=process.env.AUDIT_READER_TEST_DIST??'../../dist';
const imported=await import(`${root}/modules/audit-reader/audit-reader.module.js`).catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return{};throw error;});
test('audit reader exposes its standalone host module',()=>assert.equal(typeof imported.AuditReaderModule,'function'));
if(imported.AuditReaderModule)test('audit reader enforces live authorization and source event visibility over actual HTTP and PG',async suite=>{
 const saved=Object.fromEntries(['DATABASE_URL','PUBLIC_ORIGIN','CRITICAL_RATE_LIMIT_ENABLE'].map(key=>[key,process.env[key]]));assert.ok(saved.DATABASE_URL);
 const admin=new Pool({connectionString:saved.DATABASE_URL,max:2}),schema='audit_reader_'+randomUUID().replaceAll('-','');await admin.query(`CREATE SCHEMA "${schema}"`);
 const scoped=new URL(saved.DATABASE_URL);scoped.searchParams.set('options',`-c search_path=${schema}`);scoped.searchParams.set('application_name',schema);
 process.env.DATABASE_URL=scoped.href;process.env.PUBLIC_ORIGIN='http://localhost:5173';process.env.CRITICAL_RATE_LIMIT_ENABLE='false';let app;
 try{
  const {AuthService}=await import(`${root}/modules/auth/auth.service.js`),{DatabaseService}=await import(`${root}/infrastructure/database/database.service.js`),{AuthorizationService,AUTHORIZATION_POLICY_LOCK}=await import(`${root}/modules/authorization/authorization.service.js`),{ApiErrorFilter}=await import(`${root}/common/api-error.filter.js`);
  // 采用main的生产错误出口；Auth提前角色门和域资源门仍保留各自源信封断言。
  app=await NestFactory.create(imported.AuditReaderModule,{logger:false});app.useGlobalFilters(new ApiErrorFilter());await app.listen(0,'127.0.0.1');
  const db=app.get(DatabaseService),auth=app.get(AuthService),policy=app.get(AuthorizationService),base=await app.getUrl(),password='Synthetic audit-reader password!';
  const passwordHash=await auth.hashPassword(password),users={};
  for(const[name,role]of [['root',100],['admin',10],['member',1]])users[name]=Number((await db.query('INSERT INTO users(username,password_hash,role)VALUES($1,$2,$3)RETURNING id',[name,passwordHash,role])).rows[0].id);
  const request=async(path,token,options={})=>{const response=await fetch(base+path,{method:options.method??'GET',headers:{Origin:process.env.PUBLIC_ORIGIN,'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},...(options.body===undefined?{}:{body:JSON.stringify(options.body)})});const text=await response.text();return{status:response.status,body:JSON.parse(text),text,cache:response.headers.get('cache-control')};};
  const tokens={};for(const name of Object.keys(users)){const login=await request('/api/user/login',undefined,{method:'POST',body:{username:name,password}});assert.equal(login.status,200);tokens[name]=login.body.data.access_token;}
  // 登录producer由独立真实HTTP套件验证；本随机schema只清理初始化登录，给下面可见性样本固定基数。
  await db.query("DELETE FROM audit_logs WHERE category='login' AND user_id=ANY($1::bigint[])",[Object.values(users)]);
  const allow=()=>db.transaction(async client=>{await policy.lockPolicy(client,'exclusive');await client.query("DELETE FROM authorization_policy_rules WHERE subject=$1 AND resource='audit'",[`user:${users.admin}`]);await client.query("INSERT INTO authorization_policy_rules(subject,resource,action,effect)VALUES($1,'audit','read','allow')",[`user:${users.admin}`]);});
  const rootMarker='private-root-'+randomUUID(),fingerprint=createHash('sha256').update(randomUUID()).digest('hex');
  // 仅一条合成事件携带私有来源元数据，真实FK收据也留在本轮随机schema，绝不hydrate任何实际archive。
  await db.query("INSERT INTO go_imports(fingerprint,source_counts)VALUES($1,'{\"audit_logs\":1}'::jsonb)",[fingerprint]);
  await db.query('INSERT INTO go_audit_import_receipts(fingerprint,source_count,source_digest)VALUES($1,1,$2)',[fingerprint,createHash('sha256').update('synthetic audit fixture only').digest('hex')]);
  const other={op:{action:'sample',params:{target_user_id:88}},admin_info:{admin_id:users.root,admin_username:'operator-snapshot',admin_role:100,auth_method:'session'},audit_info:{method:'GET',route:'/api/audit',path:'/api/audit',status:200,success:true},root_info:{marker:rootMarker}};
  const insert=async({event,owner=users.member,role=1,time=100,username='member-history',category='operation',success=true,tokenRef='',table='audit_logs',metadata=other})=>{
   assert.ok(['audit_logs','audit_rows'].includes(table));
   return db.query(`INSERT INTO ${table}(event_id,user_id,username,actor_role,created_at,category,action,token_ref,auth_method,ip,user_agent,method,route,status,success,request_id,content,other,source_fingerprint,source_ordinal)VALUES($1,$2,$3,$4,$5,$6,'sample',$7,'session','127.0.0.1','fixture','GET','/api/audit',200,$8,$1,'safe',$9::json,$10,$11)`,[event,owner,username,role,time,category,tokenRef,success,JSON.stringify(metadata),event==='m-a'?fingerprint:null,event==='m-a'?998877:null]);
  };
  // 所有行都是本轮合成事件，当前owner role故意不同于部分事件的冻结actor_role。
  await insert({event:'m-a'});await insert({event:'m-admin',role:10,time:200});await insert({event:'m-root',role:100,time:300});
  await insert({event:'a-admin',owner:users.admin,role:10,time:400,username:'admin-history'});
  await insert({event:'r-root',owner:users.root,role:100,time:500,username:'root-history'});await insert({event:'r-past',owner:users.root,role:1,time:250,username:'root-history'});
  await insert({event:'unknown',owner:999999,role:0,time:600,username:'deleted-owner'});
  await suite.test('authentication, min-role and audit permission precede parsing',async()=>{
   assert.equal((await request('/api/audit?category=invalid')).status,401);
   const memberDenied=await request('/api/audit?category=invalid',tokens.member),permissionDenied=await request('/api/audit?category=invalid',tokens.admin);
   await allow();
   assert.equal(memberDenied.status,403);assert.deepEqual(memberDenied.body,{success:false,message:'Unauthorized, insufficient privileges',code:'AUTH_INSUFFICIENT_PRIVILEGE',message_key:'Unauthorized, insufficient privileges'});
   assert.equal(permissionDenied.status,403);assert.deepEqual(permissionDenied.body,{success:false,message:'Unauthorized, insufficient privileges'});
   const invalid=await request('/api/audit?category=invalid',tokens.admin);assert.equal(invalid.status,200);assert.deepEqual(invalid.body,{success:false,message:'Invalid audit filters'});
  });
  await suite.test('Admin global uses frozen actor roles without joining current owners and Root sees unknown roles',async()=>{
   const result=await request('/api/audit?page_size=100',tokens.admin);assert.equal(result.status,200);assert.equal(result.cache,'no-store');
   assert.equal(result.body.data.total,4);assert.deepEqual(result.body.data.items.map(row=>row.event_id),['a-admin','r-past','m-admin','m-a']);
   for(const row of result.body.data.items){assert.equal(Object.keys(row).length,19);assert.equal(Object.hasOwn(row.other,'root_info'),false);assert.ok(row.other.admin_info);assert.ok(row.other.audit_info);}
   assert.ok(!JSON.stringify(result.body).includes(fingerprint));assert.ok(!JSON.stringify(result.body).includes('source_ordinal'));
   const full=await request('/api/audit?page_size=100',tokens.root);assert.equal(full.body.data.total,7);assert.ok(full.body.data.items.some(row=>row.actor_role===0));assert.ok(JSON.stringify(full.body).includes(rootMarker));
  });
  await suite.test('self forces owner, ignores spoofed query identity and strips privileged metadata even for Root',async()=>{
   const own=await request(`/api/audit/self?user_id=${users.root}&username=root-history&page_size=100`,tokens.member);
   assert.equal(own.body.data.total,2);assert.deepEqual(own.body.data.items.map(row=>row.event_id),['m-admin','m-a']);
   for(const row of own.body.data.items){assert.equal(row.user_id,users.member);for(const key of ['root_info','admin_info','audit_info'])assert.equal(Object.hasOwn(row.other,key),false);}
   const rootOwn=await request('/api/audit/self?page_size=100',tokens.root);assert.equal(rootOwn.body.data.total,2);assert.ok(rootOwn.body.data.items.some(row=>row.actor_role===100));
   for(const row of rootOwn.body.data.items)for(const key of ['root_info','admin_info','audit_info'])assert.equal(Object.hasOwn(row.other,key),false);
  });
  await suite.test('Go filters and time-event ordering preserve false, token exclusions and empty-page totals',async()=>{
   await insert({event:'filter-a',time:900,category:'login',success:false,tokenRef:'a'.repeat(64)});await insert({event:'filter-b',time:900,category:'login',success:false,tokenRef:'b'.repeat(64)});
   const query='/api/audit?username=member-history&category=login&success=false&start_timestamp=900&end_timestamp=900';
   assert.deepEqual((await request(query,tokens.admin)).body.data.items.map(row=>row.event_id),['filter-b','filter-a']);
   assert.deepEqual((await request(query+'&exclude_token_ref='+'a'.repeat(64),tokens.admin)).body.data.items.map(row=>row.event_id),['filter-b']);
   assert.deepEqual((await request(query+'&token_ref='+'a'.repeat(64),tokens.admin)).body.data.items.map(row=>row.event_id),['filter-a']);
   const empty=(await request(query+'&p=99&page_size=1',tokens.admin)).body.data;assert.deepEqual(empty,{items:[],total:2,page:99,page_size:1});
   for(const[suffix,message]of [['p=-1','Invalid audit pagination'],['success=1','Invalid audit result'],['start_timestamp=-1','Invalid audit time range'],['token_ref=bad','Invalid audit filters']])assert.deepEqual((await request('/api/audit?'+suffix,tokens.admin)).body,{success:false,message});
  });
  await suite.test('PAT routes require only their static audit:read or usage:read plus current viewer policy',async()=>{
   const pat=async(name,scopes)=>{const value='nap_'+randomBytes(32).toString('hex').slice(0,43);await db.query('INSERT INTO user_access_tokens(user_id,name,token_hash,token_hint,scopes,created_at)VALUES($1,$2,$3,$4,$5::jsonb,0)',[users[name],'fixture',createHash('sha256').update(value).digest('hex'),value.slice(-8),JSON.stringify(scopes)]);return value;};
   const adminPat=await pat('admin',['audit:read']),memberPat=await pat('member',['usage:read']);
   assert.equal((await request('/api/audit',adminPat)).status,200);assert.equal((await request('/api/audit/self',memberPat)).status,200);
   assert.equal((await request('/api/audit',memberPat)).status,403);assert.equal((await request('/api/audit/self',adminPat)).status,403);
   await db.transaction(async client=>{await policy.lockPolicy(client,'exclusive');await client.query("DELETE FROM authorization_policy_rules WHERE subject=$1 AND resource='audit'",[`user:${users.admin}`]);});
   assert.equal((await request('/api/audit',adminPat)).status,403);await allow();
  });
  await suite.test('actual PG JSON text and int64 columns reach HTTP as unrounded JSON numbers',async()=>{
   await insert({event:'lossless'});
   try{
    await db.query('UPDATE audit_logs SET created_at=$1,other=$2::json WHERE event_id=$3',['9223372036854775807','{"op":{"action":"sample","params":{"precise":9007199254740993,"decimal":1.234567890123456789}}}','lossless']);
    const response=await request('/api/audit?request_id=lossless',tokens.root);assert.equal(response.status,200);
    assert.ok(response.text.includes('"created_at":9223372036854775807'));assert.ok(response.text.includes('"precise":9007199254740993'));assert.ok(response.text.includes('"decimal":1.234567890123456789'));
   }finally{await db.query("DELETE FROM audit_logs WHERE event_id='lossless'");}
  });
  /** @param key 本轮策略锁。 @returns 真实PG等待事件，超过5秒失败而非固定sleep猜步骤。 */
  const wait=async key=>{const until=Date.now()+5000;while(Date.now()<until){if((await db.query("SELECT 1 FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid WHERE a.application_name=$2 AND l.locktype='advisory' AND l.objid=$1::oid AND NOT l.granted",[key,schema])).rows.length)return;await new Promise(resolve=>setTimeout(resolve,10));}throw Error('reader policy wait not observed');};
  await suite.test('a revocation committed while read waits is enforced before the audit query',async()=>{
   const locker=db.dataSource.createQueryRunner();await locker.startTransaction();let pending;
   try{await locker.query('SELECT pg_advisory_xact_lock($1)',[AUTHORIZATION_POLICY_LOCK]);pending=request('/api/audit',tokens.admin);await wait(AUTHORIZATION_POLICY_LOCK);await locker.query("DELETE FROM authorization_policy_rules WHERE subject=$1 AND resource='audit'",[`user:${users.admin}`]);await locker.commitTransaction();assert.equal((await pending).status,403);}finally{if(locker.isTransactionActive)await locker.rollbackTransaction();await locker.release();await pending;await allow();}
  });
  await suite.test('current role and browser revocation are rechecked after a policy wait',async()=>{
   for(const mode of ['role','session']){
    const login=await request('/api/user/login',undefined,{method:'POST',body:{username:'admin',password}}),token=login.body.data.access_token,sid=login.body.data.session.sid;
    const locker=db.dataSource.createQueryRunner();await locker.startTransaction();let pending;
    try{await locker.query('SELECT pg_advisory_xact_lock($1)',[AUTHORIZATION_POLICY_LOCK]);pending=request('/api/audit?category=invalid',token);await wait(AUTHORIZATION_POLICY_LOCK);
     if(mode==='role')await locker.query('UPDATE users SET role=1 WHERE id=$1',[users.admin]);else await locker.query('UPDATE auth_sessions SET revoked=true WHERE id=$1',[sid]);
     await locker.commitTransaction();assert.equal((await pending).status,mode==='role'?403:401);
    }finally{if(locker.isTransactionActive)await locker.rollbackTransaction();await locker.release();await pending;await db.query('UPDATE users SET role=10 WHERE id=$1',[users.admin]);}
   }
  });
  await suite.test('count and page share one statement snapshot while a concurrent event commits',async()=>{
   const before=(await request('/api/audit/self?page_size=100',tokens.member)).body.data.total,key=1_000_000_000+parseInt(randomBytes(3).toString('hex'),16),gate=db.dataSource.createQueryRunner();await gate.startTransaction();let pending;
   await db.query('ALTER TABLE audit_logs RENAME TO audit_rows');await db.query(`CREATE FUNCTION audit_snapshot_gate()RETURNS boolean LANGUAGE plpgsql AS $$BEGIN PERFORM pg_advisory_xact_lock(${key}); RETURN true; END$$`);await db.query('CREATE VIEW audit_logs AS SELECT * FROM audit_rows WHERE audit_snapshot_gate()');
   try{await gate.query('SELECT pg_advisory_xact_lock($1)',[key]);pending=request('/api/audit/self?page_size=100',tokens.member);await wait(key);await insert({event:'snapshot-new',time:999,table:'audit_rows'});await gate.commitTransaction();
    const page=(await pending).body.data;assert.equal(page.total,before);assert.equal(page.items.length,before);assert.ok(!page.items.some(row=>row.event_id==='snapshot-new'));
   }finally{if(gate.isTransactionActive)await gate.rollbackTransaction();await gate.release();await pending;await db.query('DROP VIEW audit_logs');await db.query('DROP FUNCTION audit_snapshot_gate()');await db.query('ALTER TABLE audit_rows RENAME TO audit_logs');}
   assert.equal((await request('/api/audit/self?page_size=100',tokens.member)).body.data.total,before+1);
  });
  await suite.test('SQL and known-metadata failures return real fixed 500 without an empty partial page',async()=>{
   await db.query('ALTER TABLE audit_logs RENAME TO held_audit_logs');
   try{const response=await request('/api/audit/self',tokens.member);assert.equal(response.status,500);assert.equal(response.body.message,'Unable to read audit logs');assert.equal(response.body.data,undefined);assert.ok(!JSON.stringify(response.body).includes('held_audit_logs'));}finally{await db.query('ALTER TABLE held_audit_logs RENAME TO audit_logs');}
   await insert({event:'bad-metadata',metadata:{admin_info:{admin_id:'secret-metadata-marker'}}});
   try{const response=await request('/api/audit/self?request_id=bad-metadata',tokens.member);assert.equal(response.status,500);assert.equal(response.body.message,'Unable to read audit logs');assert.equal(response.body.data,undefined);assert.ok(!JSON.stringify(response.body).includes('secret-metadata-marker'));}finally{await db.query("DELETE FROM audit_logs WHERE event_id='bad-metadata'");}
  });
 }finally{await app?.close();await admin.query(`DROP SCHEMA "${schema}" CASCADE`);await admin.end();for(const[key,value]of Object.entries(saved))if(value===undefined)delete process.env[key];else process.env[key]=value;}
});
