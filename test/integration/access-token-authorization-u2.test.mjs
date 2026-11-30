import 'reflect-metadata';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {NestFactory} from '@nestjs/core';
import {Pool} from 'pg';
const root=process.env.AUTH_U2_TEST_DIST??'../../dist';
const {AuthModule}=await import(`${root}/modules/auth/auth.module.js`);
const {AuthService}=await import(`${root}/modules/auth/auth.service.js`);
const {DatabaseService}=await import(`${root}/infrastructure/database/database.service.js`);
const {AUTHORIZATION_POLICY_LOCK}=await import(`${root}/modules/authorization/authorization.service.js`);
/** 全部凭证/规则为独立schema合成样本，生命周期与并发只经过真实同池PG。 */
test('PAT U2 grant lifecycle linearizes current policy and verifies persisted writes',async suite=>{
 const saved=Object.fromEntries(['DATABASE_URL','PUBLIC_ORIGIN','CRITICAL_RATE_LIMIT_ENABLE'].map(k=>[k,process.env[k]]));
 const admin=new Pool({connectionString:saved.DATABASE_URL,max:1}),schema='pat_u2_'+randomUUID().replaceAll('-','');await admin.query(`CREATE SCHEMA "${schema}"`);
 const url=new URL(saved.DATABASE_URL);url.searchParams.set('options',`-c search_path=${schema}`);url.searchParams.set('application_name',schema);process.env.DATABASE_URL=url.href;process.env.PUBLIC_ORIGIN='http://127.0.0.1:5173';process.env.CRITICAL_RATE_LIMIT_ENABLE='false';let app;
 try{
  app=await NestFactory.create(AuthModule,{logger:false});await app.listen(0,'127.0.0.1');const base=await app.getUrl(),db=app.get(DatabaseService),auth=app.get(AuthService),password='Synthetic PAT U2 password!';
  const owner=Number((await db.query("INSERT INTO users(username,password_hash,role)VALUES('delegated',$1,10)RETURNING id",[await auth.hashPassword(password)])).rows[0].id),subject=`user:${owner}`;
  const request=async(path,{method='GET',token,body,proof}={})=>{const response=await fetch(base+path,{method,headers:{Origin:process.env.PUBLIC_ORIGIN,'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`} :{}),...(proof?{'X-Security-Proof':proof}:{})},body:body===undefined?undefined:JSON.stringify(body)});return{status:response.status,body:await response.json()};};
  const token=(await request('/api/user/login',{method:'POST',body:{username:'delegated',password}})).body.data.access_token;
  const proofFor=async(scope,context)=>{const reply=await request('/api/verify',{method:'POST',token,body:{method:'password',password,scope,context}});assert.equal(reply.status,200);return reply.body.data.proof_token;};
  const grant=async(scopes,name='delegated')=>request('/api/user/access_tokens',{method:'POST',token,proof:await proofFor('access_token.generate',{scopes,expires_at:0}),body:{name,scopes,expires_at:0}});
  const allow=async()=>db.query("INSERT INTO authorization_policy_rules(subject,resource,action,effect)VALUES($1,'audit','read','allow'),($1,'task_plugin','bind','allow'),($1,'channel','sensitive_write','allow')ON CONFLICT DO NOTHING",[subject]);
  const auditCount=async()=>Number((await db.query('SELECT count(*) FROM security_audit_events WHERE user_id=$1',[owner])).rows[0].count);
  const tokenCount=async()=>Number((await db.query('SELECT count(*) FROM user_access_tokens WHERE user_id=$1',[owner])).rows[0].count);
  await suite.test('current catalog grants delegated actions while full dictionary survives later revocation',async()=>{
   await allow();const catalog=await request('/api/user/access_tokens/catalog',{token});
   assert.equal(catalog.status,200);assert.ok(catalog.body.data.groups.flatMap(g=>g.resources).some(r=>r.resource==='audit'));
   const created=await grant(['audit:read','task_plugin:bind','channel:sensitive_write','profile:read']);assert.equal(created.status,200);
   await db.query('DELETE FROM authorization_policy_rules WHERE subject=$1',[subject]);
   const req={headers:{authorization:`Bearer ${created.body.data.token}`},method:'GET',path:'/api/user/self'};
   const identity=await auth.requireUser(req);assert.deepEqual(identity.scopes,['audit:read','channel:sensitive_write','profile:read','task_plugin:bind']);assert.equal(identity.user.permissions.admin_permissions.audit.read,false);
   await db.transaction(async client=>{await client.query('SELECT pg_advisory_xact_lock_shared($1)',[AUTHORIZATION_POLICY_LOCK]);await auth.assertSecurityActor(client,identity);});
   const dictionary=await request('/api/user/access_tokens/scopes',{token});assert.ok(dictionary.body.data.resources.some(r=>r.resource==='audit'));
   const denied=await grant(['audit:read']);assert.equal(denied.status,400);
  });
  await suite.test('PAT static route scope is retained without adding dynamic condition scopes',async()=>{
   const created=await grant(['channel:write']);assert.equal(created.status,200);
   const identity=await auth.requireUser({headers:{authorization:`Bearer ${created.body.data.token}`},method:'PUT',path:'/api/channel'});
   assert.deepEqual(identity.scopes,['channel:write']);assert.equal(identity.user.permissions.admin_permissions.channel.sensitive_write,false);
   // 本断言只验证通用认证合同；实际条件写宿主由A补当前user权限检查，不在Auth伪造可写成功。
   await assert.rejects(auth.requireUser({headers:{authorization:`Bearer ${created.body.data.token}`},method:'GET',path:'/api/task_plugin_options'}),e=>e.getStatus()===403);
  });
  await suite.test('exclusive revocation committed while grant waits causes no PAT or success audit',async()=>{
   await allow();const scopes=['audit:read'],proof=await proofFor('access_token.generate',{scopes,expires_at:0}),before=await tokenCount(),events=await auditCount();
   const locker=db.dataSource.createQueryRunner();await locker.startTransaction();let pending;
   try{
    await locker.query('SELECT pg_advisory_xact_lock($1)',[AUTHORIZATION_POLICY_LOCK]);
    pending=request('/api/user/access_tokens',{method:'POST',token,proof,body:{name:'revoked while waiting',scopes,expires_at:0}});
    const deadline=Date.now()+10000;let waiting=false;
    while(Date.now()<deadline){waiting=(await db.query("SELECT EXISTS(SELECT 1 FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid WHERE a.application_name=$2 AND l.locktype='advisory' AND l.objid=$1::oid AND NOT l.granted)AS waiting",[AUTHORIZATION_POLICY_LOCK,schema])).rows[0].waiting;if(waiting)break;await new Promise(resolve=>setTimeout(resolve,10));}
    assert.ok(waiting,'grant must wait for shared policy lock before locking user');
    await locker.query('DELETE FROM authorization_policy_rules WHERE subject=$1',[subject]);await locker.commitTransaction();
    assert.equal((await pending).status,400);assert.equal(await tokenCount(),before);assert.equal(await auditCount(),events);
   }finally{if(locker.isTransactionActive)await locker.rollbackTransaction();await locker.release();await pending;}
  });
  await suite.test('a granted transaction keeps shared policy until commit before exclusive revocation',async()=>{
   await allow();const gateKey=1_000_000_000+parseInt(randomUUID().replaceAll('-','').slice(0,7),16),gate=db.dataSource.createQueryRunner();await gate.startTransaction();
   let pending,revocation;
   await db.query(`CREATE FUNCTION hold_pat_insert()RETURNS trigger LANGUAGE plpgsql AS $$BEGIN PERFORM pg_advisory_xact_lock(${gateKey}); RETURN NEW; END$$`);await db.query('CREATE TRIGGER hold_pat_insert BEFORE INSERT ON user_access_tokens FOR EACH ROW EXECUTE FUNCTION hold_pat_insert()');
   // 只看本应用名backend真实等待事件，不能用固定sleep猜授权步骤。
   const wait=async(key,mode)=>{const deadline=Date.now()+10000;while(Date.now()<deadline){const found=(await db.query("SELECT EXISTS(SELECT 1 FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid WHERE a.application_name=$2 AND l.locktype='advisory' AND l.objid=$1::oid AND NOT l.granted AND l.mode=$3)AS waiting",[key,schema,mode])).rows[0].waiting;if(found)return;await new Promise(resolve=>setTimeout(resolve,10));}assert.fail('Expected real PG advisory waiting event');};
   try{
    await gate.query('SELECT pg_advisory_xact_lock($1)',[gateKey]);pending=grant(['audit:read'],'grant before revoke');await wait(gateKey,'ExclusiveLock');
    revocation=db.transaction(async client=>{await client.query('SELECT pg_advisory_xact_lock($1)',[AUTHORIZATION_POLICY_LOCK]);await client.query('DELETE FROM authorization_policy_rules WHERE subject=$1',[subject]);});
    await wait(AUTHORIZATION_POLICY_LOCK,'ExclusiveLock');await gate.commitTransaction();
    const result=await pending;assert.equal(result.status,200);await revocation;
    assert.deepEqual(result.body.data.item.scopes,['audit:read']);const current=await auth.projectSelfUser((await db.query('SELECT * FROM users WHERE id=$1',[owner])).rows[0]);
    assert.deepEqual((await db.query('SELECT scopes FROM user_access_tokens WHERE id=$1',[result.body.data.item.id])).rows[0].scopes,['audit:read']);assert.equal(current.permissions.admin_permissions.audit.read,false);
   }finally{if(gate.isTransactionActive)await gate.rollbackTransaction();await gate.release();await pending;await revocation;await db.query('DROP TRIGGER hold_pat_insert ON user_access_tokens');await db.query('DROP FUNCTION hold_pat_insert()');}
  });
  await suite.test('scope updates waiting behind revocation cannot persist a now-forbidden grant',async()=>{
   await allow();const target=await grant(['profile:read']),item=target.body.data.item,scopes=['audit:read','profile:read'],proof=await proofFor('access_token.update',{token_id:item.id,scopes});
   const locker=db.dataSource.createQueryRunner();await locker.startTransaction();let pending;
   try{
    await locker.query('SELECT pg_advisory_xact_lock($1)',[AUTHORIZATION_POLICY_LOCK]);pending=request(`/api/user/access_tokens/${item.id}`,{method:'PATCH',token,proof,body:{name:'must rollback',scopes}});
    const deadline=Date.now()+10000;let waiting=false;while(Date.now()<deadline){waiting=(await db.query("SELECT EXISTS(SELECT 1 FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid WHERE a.application_name=$2 AND l.locktype='advisory' AND l.objid=$1::oid AND NOT l.granted AND l.mode='ShareLock')AS waiting",[AUTHORIZATION_POLICY_LOCK,schema])).rows[0].waiting;if(waiting)break;await new Promise(resolve=>setTimeout(resolve,10));}assert.ok(waiting);
    await locker.query('DELETE FROM authorization_policy_rules WHERE subject=$1',[subject]);await locker.commitTransaction();assert.equal((await pending).status,400);
    const stored=(await db.query('SELECT name,scopes FROM user_access_tokens WHERE id=$1',[item.id])).rows[0];assert.equal(stored.name,item.name);assert.deepEqual(stored.scopes,['profile:read']);
   }finally{if(locker.isTransactionActive)await locker.rollbackTransaction();await locker.release();await pending;}
  });
  await suite.test('a repeatable-read deployment default cannot freeze an obsolete grant before the policy wait',async()=>{
   await allow();const target=(await grant(['profile:read'])).body.data.item,scopes=['audit:read'],proof=await proofFor('access_token.generate',{scopes,expires_at:0}),before=await tokenCount();
   // 只在此fixture自己的真实QueryRunner设置默认隔离，所有SQL/锁/HTTP仍为生产实现。
   const original=db.transaction.bind(db);db.transaction=work=>original(async client=>{await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');return work(client);});
   const locker=db.dataSource.createQueryRunner();await locker.startTransaction();let pending;
   try{
    await locker.query('SELECT pg_advisory_xact_lock($1)',[AUTHORIZATION_POLICY_LOCK]);pending=request('/api/user/access_tokens',{method:'POST',token,proof,body:{name:'stale repeatable snapshot',scopes,expires_at:0}});
    const deadline=Date.now()+10000;let waiting=false;while(Date.now()<deadline){waiting=(await db.query("SELECT EXISTS(SELECT 1 FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid WHERE a.application_name=$2 AND l.locktype='advisory' AND l.objid=$1::oid AND NOT l.granted AND l.mode='ShareLock')AS waiting",[AUTHORIZATION_POLICY_LOCK,schema])).rows[0].waiting;if(waiting)break;await new Promise(resolve=>setTimeout(resolve,10));}assert.ok(waiting);
    await locker.query('DELETE FROM authorization_policy_rules WHERE subject=$1',[subject]);await locker.commitTransaction();
    assert.equal((await pending).status,500);assert.equal(await tokenCount(),before);
    const rename=await request(`/api/user/access_tokens/${target.id}`,{method:'PATCH',token,body:{name:'RR rename must fail'}});assert.equal(rename.status,500);assert.equal((await db.query('SELECT name FROM user_access_tokens WHERE id=$1',[target.id])).rows[0].name,target.name);
   }finally{if(locker.isTransactionActive)await locker.rollbackTransaction();await locker.release();await pending;db.transaction=original;}
  });
  await suite.test('Admin PAT user proofs require only their exact source user-write scope',async()=>{
   const writer=await grant(['user:write']),reader=await grant(['user:read']);assert.equal(writer.status,200);assert.equal(reader.status,200);
   const signed=await request('/api/verify',{method:'POST',token:writer.body.data.token,body:{method:'password',password,scope:'admin.user.update',context:{user_id:owner}}});assert.equal(signed.status,200);
   const req={headers:{authorization:`Bearer ${writer.body.data.token}`,'x-security-proof':signed.body.data.proof_token},method:'PUT',path:'/api/user'};
   assert.equal((await auth.consumeProof(req,'admin.user.update',{user_id:owner})).credentialKind,'access_token');
   assert.equal((await request('/api/verify',{method:'POST',token:reader.body.data.token,body:{method:'password',password,scope:'admin.user.update',context:{user_id:owner}}})).status,403);
   assert.equal((await request('/api/verify/methods?scope=channel.key.read',{token:writer.body.data.token})).status,403);
  });
  await suite.test('suppressed or rewritten INSERT/UPDATE cannot return an unpersisted credential grant',async()=>{
   for(const operation of ['INSERT','UPDATE'])for(const statement of ['RETURN NULL;',"NEW.name='rewritten'; RETURN NEW;"]){
    const target=await grant(['profile:read']);assert.equal(target.status,200);const item=target.body.data.item,events=await auditCount(),before=await tokenCount();
    await db.query(`CREATE FUNCTION corrupt_pat()RETURNS trigger LANGUAGE plpgsql AS $$BEGIN ${statement} END$$`);await db.query(`CREATE TRIGGER corrupt_pat BEFORE ${operation} ON user_access_tokens FOR EACH ROW EXECUTE FUNCTION corrupt_pat()`);
    try{
     const response=operation==='INSERT'?await grant(['profile:read'],'expected'):await request(`/api/user/access_tokens/${item.id}`,{method:'PATCH',token,body:{name:'expected'}});
     assert.equal(response.status,500);assert.equal(await tokenCount(),before);assert.equal(await auditCount(),events);
     assert.equal((await db.query('SELECT name FROM user_access_tokens WHERE id=$1',[item.id])).rows[0].name,item.name);
    }finally{await db.query('DROP TRIGGER corrupt_pat ON user_access_tokens');await db.query('DROP FUNCTION corrupt_pat()');}
   }
  });
  await suite.test('AFTER trigger grant rewrites roll back creation and scoped updates',async()=>{
   const target=await grant(['profile:read']),item=target.body.data.item,before=await tokenCount(),events=await auditCount();
   await db.query("CREATE FUNCTION late_corrupt_pat()RETURNS trigger LANGUAGE plpgsql AS $$BEGIN IF pg_trigger_depth()=1 THEN UPDATE user_access_tokens SET scopes='[\"user:write\"]' WHERE id=NEW.id; END IF; RETURN NEW; END$$");await db.query('CREATE TRIGGER late_corrupt_pat AFTER INSERT OR UPDATE ON user_access_tokens FOR EACH ROW EXECUTE FUNCTION late_corrupt_pat()');
   try{
    assert.equal((await grant(['profile:read'])).status,500);
    const scopes=['profile:read','profile:write'],proof=await proofFor('access_token.update',{token_id:item.id,scopes});
    assert.equal((await request(`/api/user/access_tokens/${item.id}`,{method:'PATCH',token,proof,body:{name:'expected',scopes}})).status,500);
    assert.equal(await tokenCount(),before);assert.equal(await auditCount(),events);assert.deepEqual((await db.query('SELECT scopes FROM user_access_tokens WHERE id=$1',[item.id])).rows[0].scopes,['profile:read']);
   }finally{await db.query('DROP TRIGGER late_corrupt_pat ON user_access_tokens');await db.query('DROP FUNCTION late_corrupt_pat()');}
  });
 }finally{await app?.close();await admin.query(`DROP SCHEMA "${schema}" CASCADE`);await admin.end();for(const[k,v]of Object.entries(saved))if(v===undefined)delete process.env[k];else process.env[k]=v;}
});
