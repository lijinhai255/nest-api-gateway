import 'reflect-metadata';
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {NestFactory} from '@nestjs/core';
import {Module} from '@nestjs/common';
import {Pool} from 'pg';
const root=process.env.USER_U3_TEST_DIST??'../../dist';
const {UsersModule}=await import(`${root}/modules/users/users.module.js`);
const {AuthModule}=await import(`${root}/modules/auth/auth.module.js`);
const {AuthService}=await import(`${root}/modules/auth/auth.service.js`);
const {DatabaseService}=await import(`${root}/infrastructure/database/database.service.js`);
const {AuthorizationService,AUTHORIZATION_POLICY_LOCK}=await import(`${root}/modules/authorization/authorization.service.js`);
class ManageFixture{} Module({imports:[AuthModule,UsersModule]})(ManageFixture);
/** 真实HTTP/Auth/PG合同，只写随机schema；运行环境必须是专用合成验证库。 */
test('U3 four user actions preserve Go proofs, current authority and complete stored state',async suite=>{
 const saved=Object.fromEntries(['DATABASE_URL','PUBLIC_ORIGIN','CRITICAL_RATE_LIMIT_ENABLE'].map(k=>[k,process.env[k]]));assert.ok(saved.DATABASE_URL);
 const pool=new Pool({connectionString:saved.DATABASE_URL,max:1}),schema='user_manage_u3_'+randomUUID().replaceAll('-','');await pool.query(`CREATE SCHEMA "${schema}"`);
 const url=new URL(saved.DATABASE_URL);url.searchParams.set('options',`-c search_path=${schema}`);url.searchParams.set('application_name',schema);process.env.DATABASE_URL=url.href;process.env.PUBLIC_ORIGIN='http://localhost:5173';process.env.CRITICAL_RATE_LIMIT_ENABLE='false';let app;
 try{
  app=await NestFactory.create(ManageFixture,{logger:false});await app.listen(0,'127.0.0.1');
  const db=app.get(DatabaseService),auth=app.get(AuthService),policy=app.get(AuthorizationService),base=await app.getUrl(),password='Synthetic U3 pass phrase!',hash=await auth.hashPassword(password);
  let count=0;
  const req=async(path,{method='GET',token,proof,body}={})=>{const response=await fetch(base+path,{method,headers:{Origin:process.env.PUBLIC_ORIGIN,'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`} :{}),...(proof?{'X-Security-Proof':proof}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});return{status:response.status,body:await response.json()};};
  const row=async id=>(await db.query('SELECT * FROM users WHERE id=$1',[id])).rows[0];
  const login=async username=>{const r=await req('/api/user/login',{method:'POST',body:{username,password}});assert.equal(r.status,200);assert.equal(r.body.success,true);return r.body.data;};
  const user=async(role=1,status=1)=>{if(role===100)await db.query('UPDATE users SET role=1,auth_version=auth_version+1 WHERE role=100');const name='u3_'+(++count),id=Number((await db.query("INSERT INTO users(username,display_name,password_hash,role,status,quota,used_quota,request_count,aff_count,aff_quota,aff_history_quota,email,remark,github_id,setting)VALUES($1::text,$1::text,$2,$3,1,211,17,3,2,19,23,'preserved@example.invalid','private admin note','github-preserved','{}')RETURNING id",[name,hash,role])).rows[0].id),bundle=await login(name);if(status!==1)await db.query('UPDATE users SET status=$2 WHERE id=$1',[id,status]);return{id,name,bundle};};
  const proof=async(actor,target,action)=>{const r=await req('/api/verify',{method:'POST',token:actor.bundle.access_token,body:{scope:'admin.user.manage',context:{user_id:target.id,action},method:'password',password}});assert.equal(r.status,200,JSON.stringify(r.body));return r.body.data.proof_token;};
  const used=async value=>(await db.query('SELECT consumed_at IS NOT NULL AS used FROM auth_proofs WHERE proof_hash=$1',[createHash('sha256').update(value).digest('hex')])).rows[0]?.used;
  const manage=(actor,target,action,p,extra={})=>req('/api/user/manage',{method:'POST',token:actor.bundle.access_token,proof:p,body:{id:target.id,action,...extra}});
  const golden=(role,status)=>JSON.parse(readFileSync(new URL('../fixtures/go-user-manage-golden.json',import.meta.url),'utf8')).cases.find(c=>c.role===role&&c.status===status).data;
  const rules=async id=>(await db.query('SELECT * FROM authorization_policy_rules WHERE subject=$1 ORDER BY id',[`user:${id}`])).rows;
  const sessions=async id=>(await db.query('SELECT * FROM auth_sessions WHERE user_id=$1 ORDER BY id',[id])).rows;
  const preserved=(before,after,allowed)=>{const a={...before},b={...after};for(const k of allowed){delete a[k];delete b[k];}assert.deepEqual(b,a);};
  const pat=async actor=>{const token='nap_'+randomBytes(32).toString('hex').slice(0,43);const id=Number((await db.query('INSERT INTO user_access_tokens(user_id,name,token_hash,token_hint,scopes,created_at)VALUES($1,$2,$3,$4,$5::jsonb,0)RETURNING id',[actor.id,'u3 retained token',createHash('sha256').update(token).digest('hex'),token.slice(-8),'["user:read","user:write","profile:read"]'])).rows[0].id);return{id,token};};
  for(const action of ['enable','disable','promote','demote'])await suite.test(action+' has exact proof context and genuine zero-User JSON with no profile or money leakage',async()=>{
   const actor=await user(100),target=await user(action==='demote'?10:1,action==='enable'?2:1),before=await row(target.id),p=await proof(actor,target,action);
   const result=await manage(actor,target,action,p,{role:100,status:999,quota:999999,username:'spoof',setting:'spoof',admin_permissions:{audit:{read:true}}});
   assert.equal(result.status,200);assert.equal(result.body.success,true,JSON.stringify(result.body));const role=action==='promote'?10:action==='demote'?1:before.role,status=action==='enable'?1:action==='disable'?2:before.status;
   assert.deepEqual(result.body,{success:true,message:'',data:golden(role,status)});const actual=await row(target.id);assert.equal(actual.role,role);assert.equal(actual.status,status);assert.equal(Number(actual.auth_version),Number(before.auth_version)+1);preserved(before,actual,['role','status','auth_version','updated_at']);assert.equal(await used(p),true);
   assert.ok((await sessions(target.id)).every(s=>s.revoked));const event=(await db.query("SELECT other::text AS other FROM audit_logs WHERE action='user.manage' ORDER BY id DESC LIMIT 1")).rows[0];assert.ok(event);const params=JSON.parse(event.other).op.params;assert.deepEqual(params,{action,username:before.username,id:target.id,verification_method:'password',target_user_id:target.id});assert.ok(!event.other.includes('private admin note'));
  });
  await suite.test('successful manage uses one trusted server request id for response and committed audit',async()=>{
   const actor=await user(100),target=await user(1),p=await proof(actor,target,'disable');
   // 直接fetch检查响应头，避免给通用request结果加字段破坏其它精确信封断言。
   const response=await fetch(base+'/api/user/manage',{method:'POST',headers:{Origin:process.env.PUBLIC_ORIGIN,'Content-Type':'application/json',Authorization:`Bearer ${actor.bundle.access_token}`,'X-Security-Proof':p,'X-Oneapi-Request-Id':'client-must-not-own-trace','X-Request-Id':'another-client-marker'},body:JSON.stringify({id:target.id,action:'disable'})});
   assert.equal(response.status,200);assert.equal((await response.json()).success,true);const header=response.headers.get('X-Oneapi-Request-Id');assert.match(header,/^[a-f0-9-]{36}$/u);assert.notEqual(header,'client-must-not-own-trace');
   const event=(await db.query("SELECT request_id FROM audit_logs WHERE action='user.manage' AND user_id=$1 ORDER BY id DESC LIMIT 1",[actor.id])).rows[0];assert.ok(event);assert.equal(event.request_id,header);
  });
  await suite.test('Admin manages only lower roles, Root protections happen before proof, and id0 never selects an arbitrary user',async()=>{
   const admin=await user(10),rootUser=await user(100),member=await user(1),peer=await user(10);
   for(const[target,action,message]of [[member,'promote','Regular administrators cannot promote other users to administrator'],[peer,'enable','No permission to update users of same or higher permission level'],[rootUser,'disable','Cannot disable super administrator user'],[rootUser,'demote','Cannot demote super administrator user']]){
    const actor=target===rootUser?rootUser:admin,p=await proof(actor,target,action),before=await row(target.id),r=await manage(actor,target,action,p);assert.deepEqual(r,{status:200,body:{success:false,message,message_key:message}});assert.equal(await used(p),false);assert.deepEqual(await row(target.id),before);
   }
   const enabled=await proof(admin,member,'disable');assert.equal((await manage(admin,member,'disable',enabled)).body.success,true);
   const invalid=await req('/api/user/manage',{method:'POST',token:rootUser.bundle.access_token,body:{id:0,action:'enable'}});assert.equal(invalid.status,200);assert.equal(invalid.body.success,false);
  });
  await suite.test('wrong action, target and scope never consume a usable manage proof',async()=>{
   const actor=await user(100),target=await user(),other=await user(),p=await proof(actor,target,'enable'),before=await row(target.id);
   assert.equal((await manage(actor,target,'disable',p)).status,403);assert.equal((await manage(actor,other,'enable',p)).status,403);assert.equal(await used(p),false);assert.deepEqual(await row(target.id),before);
   const wrong=await req('/api/verify',{method:'POST',token:actor.bundle.access_token,body:{scope:'admin.user.update',context:{user_id:target.id},method:'password',password}});assert.equal((await manage(actor,target,'enable',wrong.body.data.proof_token)).status,403);assert.equal(await used(wrong.body.data.proof_token),false);
  });
  await suite.test('Root may enable Root and same-state enable does not bump auth version or revoke browser sessions',async()=>{
   const actor=await user(100),before=await row(actor.id),p=await proof(actor,actor,'enable'),beforeSessions=await sessions(actor.id),r=await manage(actor,actor,'enable',p);assert.deepEqual(r.body,{success:true,message:'',data:golden(100,1)});preserved(before,await row(actor.id),['updated_at']);assert.deepEqual(await sessions(actor.id),beforeSessions);
  });
  await suite.test('demotion clears only known user overrides and revokes browsers while retaining PATs with current role denial',async()=>{
   const actor=await user(100),target=await user(10),token=await pat(target);await db.transaction(async client=>{await policy.lockPolicy(client,'exclusive');await client.query("INSERT INTO authorization_policy_rules(subject,resource,action,effect)VALUES($1,'audit','read','allow'),($1,'future','opaque','allow')",[`user:${target.id}`]);});
   const p=await proof(actor,target,'demote'),r=await manage(actor,target,'demote',p);assert.equal(r.body.success,true);assert.deepEqual((await rules(target.id)).map(r=>r.resource),['future']);assert.equal((await db.query('SELECT count(*) FROM user_access_tokens WHERE id=$1',[token.id])).rows[0].count,'1');assert.equal((await req('/api/user/self',{token:target.bundle.access_token})).status,401);const denied=await req('/api/user/',{token:token.token});assert.equal(denied.status,403);assert.equal(denied.body.code,'AUTH_INSUFFICIENT_PRIVILEGE');assert.equal((await req('/api/user/self',{token:token.token})).body.data.role,1);
  });
  await suite.test('promotion preserves pre-existing known overrides rather than inventing a reset',async()=>{
   const actor=await user(100),target=await user(1);await db.transaction(async client=>{await policy.lockPolicy(client,'exclusive');await client.query("INSERT INTO authorization_policy_rules(subject,resource,action,effect)VALUES($1,'audit','read','deny')",[`user:${target.id}`]);});const before=await rules(target.id),p=await proof(actor,target,'promote');assert.equal((await manage(actor,target,'promote',p)).body.success,true);assert.deepEqual(await rules(target.id),before);
  });
  /** 锁事件屏障确认请求已消费proof并实际等待policy；绝不以固定sleep推断时点。 */
  const waitPolicy=async()=>{const deadline=Date.now()+8000;while(Date.now()<deadline){if((await db.query("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE application_name=$1 AND wait_event_type='Lock' AND query LIKE '%pg_advisory_xact_lock%') AS waiting",[schema])).rows[0].waiting)return;await new Promise(resolve=>setTimeout(resolve,10));}throw new Error('request did not reach policy lock barrier');};
  for(const change of ['actor-downgrade','actor-role-only','actor-disable','actor-version','session-revoke','session-expire','PAT-revoke','PAT-scopes','PAT-expire','target-promote','target-delete'])await suite.test('lock wait revalidates '+change+' and leaves the consumed proof spent on rollback',async()=>{
   if(change==='target-promote')await db.query('UPDATE users SET role=1,auth_version=auth_version+1 WHERE role=100');const actor=await user(change==='target-promote'?10:100),target=await user(1);if(change.startsWith('PAT-')){const token=await pat(actor);actor.bundle.access_token=token.token;actor.pat=token;}
   const p=await proof(actor,target,'disable'),before=await row(target.id),audit=(await db.query("SELECT count(*) FROM audit_logs WHERE action='user.manage'")).rows[0].count,locker=db.dataSource.createQueryRunner();await locker.startTransaction();let pending;
   try{await locker.query('SELECT pg_advisory_xact_lock($1)',[AUTHORIZATION_POLICY_LOCK]);pending=manage(actor,target,'disable',p);await waitPolicy();assert.equal(await used(p),true);
    if(change==='actor-downgrade')await locker.query('UPDATE users SET role=1,auth_version=auth_version+1 WHERE id=$1',[actor.id]);
    if(change==='actor-role-only')await locker.query('UPDATE users SET role=1 WHERE id=$1',[actor.id]);
    if(change==='actor-disable')await locker.query('UPDATE users SET status=2 WHERE id=$1',[actor.id]);
    if(change==='actor-version')await locker.query('UPDATE users SET auth_version=auth_version+1 WHERE id=$1',[actor.id]);
    if(change==='session-expire')await locker.query("UPDATE auth_sessions SET access_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[actor.bundle.session.sid]);
    if(change==='PAT-scopes')await locker.query("UPDATE user_access_tokens SET scopes='[\"profile:read\"]'::jsonb WHERE id=$1",[actor.pat.id]);
    if(change==='PAT-expire')await locker.query('UPDATE user_access_tokens SET expires_at=1 WHERE id=$1',[actor.pat.id]);
    if(change==='session-revoke')await locker.query('UPDATE auth_sessions SET revoked=true WHERE id=$1',[actor.bundle.session.sid]);
    if(change==='PAT-revoke')await locker.query('DELETE FROM user_access_tokens WHERE id=$1',[actor.pat.id]);
    if(change==='target-promote')await locker.query('UPDATE users SET role=100 WHERE id=$1',[target.id]);
    if(change==='target-delete')await locker.query('UPDATE users SET deleted_at=now() WHERE id=$1',[target.id]);
    await locker.commitTransaction();const expected=await row(target.id),r=await pending;assert.equal(r.status,change.startsWith('target-')?200:change==='actor-role-only'?403:401);assert.notEqual(r.body.success,true);assert.deepEqual(await row(target.id),expected);assert.equal((await db.query("SELECT count(*) FROM audit_logs WHERE action='user.manage'")).rows[0].count,audit);if(change==='PAT-revoke'){assert.equal((await db.query('SELECT count(*) FROM auth_proofs WHERE proof_hash=$1',[createHash('sha256').update(p).digest('hex')])).rows[0].count,'0');const replacement=await pat(actor),retry={...actor,bundle:{...actor.bundle,access_token:replacement.token}};assert.equal((await manage(retry,target,'disable',p)).status,403);}else assert.equal(await used(p),true);assert.notEqual((await manage(actor,target,'disable',p)).body.success,true);
   }finally{if(locker.isTransactionActive)await locker.rollbackTransaction();await locker.release();await pending;}
  });
  await suite.test('stable sorted user locks revalidate actor revocation when the lower target row blocks first',async()=>{
   const target=await user(1),actor=await user(100),p=await proof(actor,target,'disable'),before=await row(target.id),locker=db.dataSource.createQueryRunner();await locker.startTransaction();let pending;
   try{await locker.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[target.id]);pending=manage(actor,target,'disable',p);const deadline=Date.now()+8000;let waiting=false;while(Date.now()<deadline){waiting=(await db.query("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE application_name=$1 AND wait_event_type='Lock' AND query LIKE '%users%' AND query LIKE '%FOR UPDATE%') AS waiting",[schema])).rows[0].waiting;if(waiting)break;await new Promise(resolve=>setTimeout(resolve,10));}assert.ok(waiting);assert.equal(await used(p),true);await locker.query('UPDATE auth_sessions SET revoked=true WHERE id=$1',[actor.bundle.session.sid]);await locker.commitTransaction();assert.equal((await pending).status,401);assert.deepEqual(await row(target.id),before);assert.equal(await used(p),true);
   }finally{if(locker.isTransactionActive)await locker.rollbackTransaction();await locker.release();await pending;}
  });
  for(const trigger of ['suppress-user','rewrite-after-session','suppress-session','rewrite-after-rules'])await suite.test('final stored readback rejects '+trigger+' and rolls back user, sessions and overrides',async()=>{
   const actor=await user(100),target=await user(10),p=await proof(actor,target,'demote');await db.transaction(async client=>{await policy.lockPolicy(client,'exclusive');await client.query("INSERT INTO authorization_policy_rules(subject,resource,action,effect)VALUES($1,'audit','read','allow')",[`user:${target.id}`]);});const before=await row(target.id),beforeSessions=await sessions(target.id),beforeRules=await rules(target.id);
   const code=trigger==='suppress-user'?`IF NEW.id=${target.id} THEN RETURN NULL;END IF;RETURN NEW;`:trigger==='suppress-session'?`IF NEW.user_id=${target.id} THEN RETURN NULL;END IF;RETURN NEW;`:trigger==='rewrite-after-session'?`IF NEW.user_id=${target.id} THEN UPDATE users SET quota=quota+1 WHERE id=${target.id};END IF;RETURN NEW;`:`IF OLD.subject='user:${target.id}' THEN UPDATE users SET quota=quota+1 WHERE id=${target.id};END IF;RETURN OLD;`;
   const table=trigger==='suppress-user'?'users':trigger==='rewrite-after-rules'?'authorization_policy_rules':'auth_sessions',timing=trigger.startsWith('suppress')?'BEFORE UPDATE':trigger==='rewrite-after-rules'?'AFTER DELETE':'AFTER UPDATE';
   await db.query(`CREATE FUNCTION u3_fault()RETURNS trigger LANGUAGE plpgsql AS $$BEGIN ${code}END$$`);await db.query(`CREATE TRIGGER u3_fault ${timing} ON ${table} FOR EACH ROW EXECUTE FUNCTION u3_fault()`);
   try{const r=await manage(actor,target,'demote',p);assert.equal(r.status,500);assert.deepEqual(await row(target.id),before);assert.deepEqual(await sessions(target.id),beforeSessions);assert.deepEqual(await rules(target.id),beforeRules);assert.equal(await used(p),true);}finally{await db.query(`DROP TRIGGER u3_fault ON ${table}`);await db.query('DROP FUNCTION u3_fault()');}
  });
  for(const fault of ['user-update-rewrites-unknown','session-reinserts-known','clear-suppressed','clear-rewrites-session'])await suite.test('original pre-DML rules and sessions survive '+fault+' or the whole manage transaction rolls back',async()=>{
   const actor=await user(100),target=await user(10),p=await proof(actor,target,'demote');await db.transaction(async client=>{await policy.lockPolicy(client,'exclusive');await client.query("INSERT INTO authorization_policy_rules(subject,resource,action,effect)VALUES($1,'audit','read','allow'),($1,'future','opaque','allow')",[`user:${target.id}`]);});const before=await row(target.id),beforeRules=await rules(target.id),beforeSessions=await sessions(target.id);
   const table=fault==='user-update-rewrites-unknown'?'users':fault==='session-reinserts-known'?'auth_sessions':'authorization_policy_rules',timing=fault==='clear-suppressed'?'BEFORE DELETE':fault==='user-update-rewrites-unknown'?'AFTER UPDATE OF role':fault==='session-reinserts-known'?'AFTER UPDATE':'AFTER DELETE';
   const code=fault==='user-update-rewrites-unknown'?`IF NEW.id=${target.id} THEN UPDATE authorization_policy_rules SET legacy_extra='changed-by-target-update' WHERE subject='user:${target.id}' AND resource='future';END IF;RETURN NEW;`:fault==='session-reinserts-known'?`IF NEW.user_id=${target.id} THEN INSERT INTO authorization_policy_rules(subject,resource,action,effect)VALUES('user:${target.id}','audit','read','allow');END IF;RETURN NEW;`:fault==='clear-suppressed'?`IF OLD.subject='user:${target.id}' THEN RETURN NULL;END IF;RETURN OLD;`:`IF OLD.subject='user:${target.id}' THEN UPDATE auth_sessions SET expires_at=expires_at+interval '1 day' WHERE user_id=${target.id};END IF;RETURN OLD;`;
   await db.query(`CREATE FUNCTION u3_terminal_fault()RETURNS trigger LANGUAGE plpgsql AS $$BEGIN ${code}END$$`);await db.query(`CREATE TRIGGER u3_terminal_fault ${timing} ON ${table} FOR EACH ROW EXECUTE FUNCTION u3_terminal_fault()`);
   try{const r=await manage(actor,target,'demote',p);assert.equal(r.status,500);assert.deepEqual(await row(target.id),before);assert.deepEqual(await rules(target.id),beforeRules);assert.deepEqual(await sessions(target.id),beforeSessions);assert.equal(await used(p),true);}finally{await db.query(`DROP TRIGGER u3_terminal_fault ON ${table}`);await db.query('DROP FUNCTION u3_terminal_fault()');}
  });
  await suite.test('soft-deleted target cannot be restored, but proof is consumed after the unscoped preflight',async()=>{
   const actor=await user(100),target=await user(1),p=await proof(actor,target,'enable');await db.query('UPDATE users SET deleted_at=now() WHERE id=$1',[target.id]);const before=await row(target.id),r=await manage(actor,target,'enable',p);assert.deepEqual(r,{status:200,body:{success:false,message:'record not found'}});assert.equal(await used(p),true);assert.deepEqual(await row(target.id),before);
  });
  await suite.test('a positive missing target retains Go role0 preflight and consumes proof before scoped record-not-found',async()=>{
   const actor=await user(100),target={id:999999999},p=await proof(actor,target,'enable'),r=await manage(actor,target,'enable',p);assert.deepEqual(r,{status:200,body:{success:false,message:'record not found'}});assert.equal(await used(p),true);
  });
  await suite.test('postcommit audit storage faults do not turn a committed status change into failure',async()=>{
   const actor=await user(100),target=await user(),p=await proof(actor,target,'disable');await db.query("CREATE FUNCTION u3_audit_fail()RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'synthetic';END$$");await db.query('CREATE TRIGGER u3_audit_fail BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION u3_audit_fail()');
   try{const r=await manage(actor,target,'disable',p);assert.equal(r.body.success,true);assert.equal((await row(target.id)).status,2);assert.equal(await used(p),true);}finally{await db.query('DROP TRIGGER u3_audit_fail ON audit_logs');await db.query('DROP FUNCTION u3_audit_fail()');}
  });
 }finally{await app?.close();await pool.query(`DROP SCHEMA "${schema}" CASCADE`);await pool.end();for(const[k,v]of Object.entries(saved))if(v===undefined)delete process.env[k];else process.env[k]=v;}
});
