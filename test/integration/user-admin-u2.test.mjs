import 'reflect-metadata';
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {NestFactory} from '@nestjs/core';
import {Module} from '@nestjs/common';
import {Pool} from 'pg';
const root=process.env.USER_U2_TEST_DIST??'../../dist';
const {UsersModule}=await import(`${root}/modules/users/users.module.js`);
const {AuthService}=await import(`${root}/modules/auth/auth.service.js`);
const {AuthModule}=await import(`${root}/modules/auth/auth.module.js`);
/** 与生产App一致先注册Auth静态self，再注册Users动态ID，防测试Host自己吞静态GET。 */
class UserU2Fixture{} Module({imports:[AuthModule,UsersModule]})(UserU2Fixture);
const {DatabaseService}=await import(`${root}/infrastructure/database/database.service.js`);
const {SecretsService}=await import(`${root}/common/secrets.service.js`);
const {AuthorizationService,AUTHORIZATION_POLICY_LOCK}=await import(`${root}/modules/authorization/authorization.service.js`);
const {GO_OPTIONS_LOCK,writeGoOptions}=await import(`${root}/infrastructure/settings/go-options.js`);
/** 本轮只创建合成身份、策略与收据，真实HTTP/Auth/PG，不连接私有archive或外部厂商。 */
test('Users U2 preserves Go administrator proof order, live matrix, finances and postcommit audit',async suite=>{
 const saved=Object.fromEntries(['DATABASE_URL','PUBLIC_ORIGIN','CRITICAL_RATE_LIMIT_ENABLE'].map(key=>[key,process.env[key]]));assert.ok(saved.DATABASE_URL);
 const pool=new Pool({connectionString:saved.DATABASE_URL,max:2}),schema='users_u2_'+randomUUID().replaceAll('-','');await pool.query(`CREATE SCHEMA "${schema}"`);
 const url=new URL(saved.DATABASE_URL);url.searchParams.set('options',`-c search_path=${schema}`);url.searchParams.set('application_name',schema);process.env.DATABASE_URL=url.href;process.env.PUBLIC_ORIGIN='http://localhost:5173';process.env.CRITICAL_RATE_LIMIT_ENABLE='false';let app;
 try{
  app=await NestFactory.create(UserU2Fixture,{logger:false});await app.listen(0,'127.0.0.1');
  const db=app.get(DatabaseService),auth=app.get(AuthService),policy=app.get(AuthorizationService),secrets=app.get(SecretsService),base=await app.getUrl(),password='Synthetic Users U2 password!';
  const hash=await auth.hashPassword(password),ids={},tokens={};
  for(const[name,role]of [['root',100],['admin',10],['peer',10],['member',1],['password-target',1]])ids[name]=Number((await db.query('INSERT INTO users(username,password_hash,role,quota,used_quota,request_count,aff_count,aff_quota,aff_history_quota,setting)VALUES($1,$2,$3,211,17,3,2,19,23,$4)RETURNING id',[name,hash,role,JSON.stringify({language:'en',webhook_secret:'private-setting-marker'})])).rows[0].id);
  const request=async(path,{method='GET',token,proof,body}={})=>{const response=await fetch(base+path,{method,headers:{Origin:process.env.PUBLIC_ORIGIN,'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`} :{}),...(proof?{'X-Security-Proof':proof}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});return{status:response.status,body:await response.json()};};
  const login=async(name,pw=password)=>{const response=await request('/api/user/login',{method:'POST',body:{username:name,password:pw}});assert.equal(response.status,200);return response.body.data;};
  for(const name of Object.keys(ids))tokens[name]=(await login(name)).access_token;
  const proofFor=async(name,scope,context)=>{const result=await request('/api/verify',{method:'POST',token:tokens[name],body:{scope,context,method:'password',password}});assert.equal(result.status,200,JSON.stringify(result.body));return result.body.data.proof_token;};
  const consumed=async proof=>(await db.query('SELECT consumed_at IS NOT NULL AS used FROM auth_proofs WHERE proof_hash=$1',[createHash('sha256').update(proof).digest('hex')])).rows[0].used;
  const row=async id=>(await db.query('SELECT * FROM users WHERE id=$1',[id])).rows[0];
  const matrix=async id=>(await request('/api/user/'+id,{token:tokens.root})).body.data.admin_permissions;
  const form=(id,extra={})=>({id,username:Object.keys(ids).find(key=>ids[key]===id),group:'default',...extra});
  const update=(name,id,extra,proof)=>request('/api/user/',{method:'PUT',token:tokens[name],proof,body:form(id,extra)});
  await db.transaction(async client=>{await client.query('SELECT pg_advisory_xact_lock($1)',[GO_OPTIONS_LOCK]);await writeGoOptions(client,secrets,{QuotaForNewUser:'1377','payment_setting.compliance_confirmed':'true','payment_setting.compliance_terms_version':'v1'});});
  await suite.test('all Admin entrypoints enforce current role before missing PAT scope or malformed user parameters',async()=>{
   const token='nap_'+randomBytes(32).toString('hex').slice(0,43),before=await row(ids.member);
   await db.query('INSERT INTO user_access_tokens(user_id,name,token_hash,token_hint,scopes,created_at)VALUES($1,$2,$3,$4,$5::jsonb,0)',[ids.member,'role priority',createHash('sha256').update(token).digest('hex'),token.slice(-8),'["profile:read"]']);
   for(const path of ['/api/user/','/api/user/manage']){const response=await request(path,{method:'POST',token,body:path.endsWith('manage')?{action:'add_quota',id:ids.member,mode:'add',value:99}:{username:null,password:3}});assert.equal(response.status,403);assert.equal(response.body.code,'AUTH_INSUFFICIENT_PRIVILEGE');}
   assert.deepEqual(await row(ids.member),before);
  });
  await suite.test('Root creates Admin10 only with exact create proof, Go prefs and one atomic credit receipt',async()=>{
   const denied=await request('/api/user/',{method:'POST',token:tokens.root,body:{username:'missing-proof',password,role:10}});assert.equal(denied.status,403);assert.equal((await db.query("SELECT count(*) FROM users WHERE username='missing-proof'")).rows[0].count,'0');
   const proof=await proofFor('root','admin.user.create',{role:10}),before=await row(ids.root);
   const result=await request('/api/user/',{method:'POST',token:tokens.root,proof,body:{username:'new-admin',password,role:10,group:'ignored',quota:999999,status:2,email:'ignored@example.invalid',setting:'ignored',admin_permissions:{audit:{read:true}}}});
   assert.deepEqual(result,{status:200,body:{success:true,message:''}});assert.equal(await consumed(proof),true);
   const created=(await db.query("SELECT * FROM users WHERE username='new-admin'")).rows[0];assert.equal(created.role,10);assert.equal(created.quota,'1377');assert.equal(created.group_name,'default');assert.equal(created.email,'');assert.equal(created.status,1);
   const golden=JSON.parse(readFileSync(new URL('../fixtures/go-admin-user-setting.json',import.meta.url),'utf8'));assert.equal(created.setting,JSON.stringify(golden));assert.equal((await db.query('SELECT count(*) FROM account_creation_receipts WHERE new_user_id=$1',[created.id])).rows[0].count,'1');assert.equal((await row(ids.root)).quota,before.quota);
   const signed=await login('new-admin');assert.equal(signed.user.permissions.admin_permissions.audit.read,true);
  });
  await suite.test('ordinary creation produces one real Go audit row owned by its operator after commit',async()=>{
   const response=await request('/api/user/',{method:'POST',token:tokens.admin,body:{username:'u2-audit-ordinary',password,role:0}});assert.deepEqual(response.body,{success:true,message:''});
   const target=(await db.query("SELECT id FROM users WHERE username='u2-audit-ordinary'")).rows[0],events=(await db.query("SELECT user_id,username,actor_role,other::text AS other_json FROM audit_logs WHERE action='user.create' AND other->'op'->'params'->>'username'='u2-audit-ordinary'")).rows;
   assert.equal(events.length,1);assert.equal(Number(events[0].user_id),ids.admin);assert.equal(events[0].username,'admin');assert.equal(events[0].actor_role,10);
   const other=JSON.parse(events[0].other_json);assert.deepEqual(other.op.params,{role:0,username:'u2-audit-ordinary',target_user_id:Number(target.id)});assert.equal(other.admin_info.admin_username,'admin');
   assert.equal((await db.query('SELECT count(*) FROM account_creation_receipts WHERE new_user_id=$1',[target.id])).rows[0].count,'1');
  });
  await suite.test('Root matrix updates replace only submitted resources while nil and empty-map proof rules remain distinct',async()=>{
   const before=await row(ids.peer),sid=(await login('peer')).session.sid;
   let proof=await proofFor('root','admin.user.update',{user_id:ids.peer});assert.deepEqual((await update('root',ids.peer,{admin_permissions:{channel:{write:false,sensitive_write:true},audit:{read:true}}},proof)).body,{success:true,message:''});
   let value=await matrix(ids.peer);assert.equal(value.channel.write,false);assert.equal(value.channel.sensitive_write,true);assert.equal(value.audit.read,true);assert.equal((await row(ids.peer)).auth_version,before.auth_version);assert.equal((await db.query('SELECT revoked FROM auth_sessions WHERE id=$1',[sid])).rows[0].revoked,false);
   proof=await proofFor('root','admin.user.update',{user_id:ids.peer});await update('root',ids.peer,{admin_permissions:{channel:{read:false}}},proof);value=await matrix(ids.peer);assert.equal(value.channel.read,false);assert.equal(value.channel.write,true);assert.equal(value.channel.sensitive_write,false);assert.equal(value.audit.read,true);
   const rules=(await db.query('SELECT resource,action,effect FROM authorization_policy_rules WHERE subject=$1 ORDER BY resource,action',[`user:${ids.peer}`])).rows;
   proof=await proofFor('root','admin.user.update',{user_id:ids.peer});assert.deepEqual((await update('root',ids.peer,{admin_permissions:{}},proof)).body,{success:true,message:''});assert.equal(await consumed(proof),true);assert.deepEqual((await db.query('SELECT resource,action,effect FROM authorization_policy_rules WHERE subject=$1 ORDER BY resource,action',[`user:${ids.peer}`])).rows,rules);
   const unused=await proofFor('root','admin.user.update',{user_id:ids.peer});await update('root',ids.peer,{admin_permissions:null},unused);assert.equal(await consumed(unused),false);assert.deepEqual((await db.query('SELECT resource,action,effect FROM authorization_policy_rules WHERE subject=$1 ORDER BY resource,action',[`user:${ids.peer}`])).rows,rules);
  });
  await suite.test('resource-null clears one override and Go null booleans persist explicit false denies',async()=>{
   let proof=await proofFor('root','admin.user.update',{user_id:ids.peer});await update('root',ids.peer,{admin_permissions:{channel:null}},proof);assert.equal((await matrix(ids.peer)).channel.read,true);assert.equal((await matrix(ids.peer)).audit.read,true);
   proof=await proofFor('root','admin.user.update',{user_id:ids.peer});const result=await update('root',ids.peer,{admin_permissions:{channel:{read:null,write:null}}},proof);assert.deepEqual(result.body,{success:true,message:''});assert.equal((await matrix(ids.peer)).channel.read,false);assert.equal((await matrix(ids.peer)).channel.write,false);
  });
  await suite.test('Root nil implicitly clears only known ordinary-user overrides without consuming a supplied proof',async()=>{
   await db.transaction(async client=>{await policy.lockPolicy(client,'exclusive');await client.query("INSERT INTO authorization_policy_rules(subject,resource,action,effect)VALUES($1,'audit','read','allow'),($1,'future','unknown','allow')",[`user:${ids.member}`]);});
   const proof=await proofFor('root','admin.user.update',{user_id:ids.member}),before=await row(ids.member);assert.deepEqual((await update('root',ids.member,{admin_permissions:null},proof)).body,{success:true,message:''});assert.equal(await consumed(proof),false);
   assert.deepEqual((await db.query('SELECT resource FROM authorization_policy_rules WHERE subject=$1',[`user:${ids.member}`])).rows,[{resource:'future'}]);assert.equal((await row(ids.member)).auth_version,before.auth_version);
  });
  await suite.test('Admin matrix rejection happens after one-shot proof and rolls back the same transaction profile write',async()=>{
   const before=await row(ids.member),proof=await proofFor('admin','admin.user.update',{user_id:ids.member});
   const result=await update('admin',ids.member,{display_name:'must rollback',remark:'must rollback',admin_permissions:{}},proof);assert.deepEqual(result,{status:200,body:{success:false,message:'only root can update admin permissions'}});assert.deepEqual(await row(ids.member),before);assert.equal(await consumed(proof),true);
   assert.equal((await update('admin',ids.member,{password:'New target password!'},proof)).status,403);
  });
  await suite.test('ordinary explicit matrix follows Go Root gate without create proof and never credits a rejected Admin create',async()=>{
   const before=Number((await db.query('SELECT count(*) FROM account_creation_receipts')).rows[0].count);
   const denied=await request('/api/user/',{method:'POST',token:tokens.admin,body:{username:'denied-matrix-user',password,admin_permissions:{}}});assert.deepEqual(denied,{status:200,body:{success:false,message:'only root can update admin permissions'}});assert.equal((await db.query("SELECT count(*) FROM users WHERE username='denied-matrix-user'")).rows[0].count,'0');assert.equal(Number((await db.query('SELECT count(*) FROM account_creation_receipts')).rows[0].count),before);
   const accepted=await request('/api/user/',{method:'POST',token:tokens.root,body:{username:'root-matrix-user',password,admin_permissions:{audit:{read:true}}}});assert.deepEqual(accepted.body,{success:true,message:''});
   const created=(await db.query("SELECT id,role FROM users WHERE username='root-matrix-user'")).rows[0];assert.equal(created.role,1);assert.equal((await db.query('SELECT count(*) FROM authorization_policy_rules WHERE subject=$1',[`user:${created.id}`])).rows[0].count,'0');
  });
  await suite.test('a suppressed policy INSERT rolls profile and grants back while the consumed proof stays spent',async()=>{
   const before=await row(ids.peer),auditCount=(await db.query("SELECT count(*) FROM audit_logs WHERE action='user.update'")).rows[0].count,proof=await proofFor('root','admin.user.update',{user_id:ids.peer});
   await db.query("CREATE FUNCTION suppress_u2_policy()RETURNS trigger LANGUAGE plpgsql AS $$BEGIN IF NEW.subject='user:"+ids.peer+"' AND NEW.resource='audit' THEN RETURN NULL;END IF;RETURN NEW;END$$");await db.query('CREATE TRIGGER suppress_u2_policy BEFORE INSERT ON authorization_policy_rules FOR EACH ROW EXECUTE FUNCTION suppress_u2_policy()');
   try{const failed=await update('root',ids.peer,{display_name:'must rollback',admin_permissions:{audit:{read:true}}},proof);assert.equal(failed.status,500);assert.deepEqual(await row(ids.peer),before);assert.equal(await consumed(proof),true);assert.equal((await matrix(ids.peer)).audit.read,true);assert.equal((await db.query("SELECT count(*) FROM audit_logs WHERE action='user.update'")).rows[0].count,auditCount);}finally{await db.query('DROP TRIGGER suppress_u2_policy ON authorization_policy_rules');await db.query('DROP FUNCTION suppress_u2_policy()');}
  });
  await suite.test('postcommit audit faults cannot turn a credited user into failure or duplicate a creation receipt',async()=>{
   await db.query("CREATE FUNCTION fail_u2_audit()RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'synthetic audit unavailable';END$$");await db.query('CREATE TRIGGER fail_u2_audit BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION fail_u2_audit()');await db.query('CREATE TRIGGER fail_u2_legacy_audit BEFORE INSERT ON security_audit_events FOR EACH ROW EXECUTE FUNCTION fail_u2_audit()');
   try{const body={username:'audit-fault-user',password},result=await request('/api/user/',{method:'POST',token:tokens.admin,body});assert.deepEqual(result,{status:200,body:{success:true,message:''}});const created=(await db.query("SELECT id,quota FROM users WHERE username='audit-fault-user'")).rows[0];assert.equal(created.quota,'1377');assert.equal((await db.query('SELECT count(*) FROM account_creation_receipts WHERE new_user_id=$1',[created.id])).rows[0].count,'1');const duplicate=await request('/api/user/',{method:'POST',token:tokens.admin,body});assert.equal(duplicate.body.success,false);assert.equal((await db.query('SELECT count(*) FROM account_creation_receipts WHERE new_user_id=$1',[created.id])).rows[0].count,'1');}finally{await db.query('DROP TRIGGER fail_u2_audit ON audit_logs');await db.query('DROP TRIGGER fail_u2_legacy_audit ON security_audit_events');await db.query('DROP FUNCTION fail_u2_audit()');}
  });
  await suite.test('Admin resets a strictly lower user with exact proof and preserves wallet, role, settings and PAT',async()=>{
   const id=ids['password-target'],before=await row(id),proof=await proofFor('admin','admin.user.update',{user_id:id}),pat='nap_'+randomBytes(32).toString('hex').slice(0,43);
   await db.query('INSERT INTO user_access_tokens(user_id,name,token_hash,token_hint,scopes,created_at)VALUES($1,$2,$3,$4,$5::jsonb,0)',[id,'retained',createHash('sha256').update(pat).digest('hex'),pat.slice(-8),'["profile:read"]']);
   const result=await update('admin',id,{password:'New target password!',quota:9999,status:2,role:1,email:'ignored@example.invalid',setting:'ignored'},proof);assert.deepEqual(result.body,{success:true,message:''});
   const actual=await row(id);assert.notEqual(actual.password_hash,before.password_hash);assert.equal(actual.auth_version,'2');for(const key of ['quota','used_quota','aff_count','aff_quota','aff_history_quota','role','status','email','setting'])assert.equal(actual[key],before[key]);
   assert.equal((await request('/api/user/self',{token:tokens['password-target']})).status,401);assert.equal((await request('/api/user/self',{token:pat})).status,200);assert.equal((await login('password-target','New target password!')).user.id,id);
  });
  await suite.test('short and long update passwords consume proof then return the Go plain length failure',async()=>{
   for(const password of ['short','x'.repeat(129)]){
    const proof=await proofFor('root','admin.user.update',{user_id:ids.member}),before=await row(ids.member),result=await update('root',ids.member,{password},proof);
    assert.deepEqual(result,{status:200,body:{success:false,message:'Password must contain between 8 and 128 characters.'}});assert.equal(await consumed(proof),true);assert.deepEqual(await row(ids.member),before);
   }
  });
  await suite.test('target hierarchy and wrong context reject before consuming the matching proof',async()=>{
   const peerProof=await proofFor('admin','admin.user.update',{user_id:ids.peer}),before=await row(ids.peer),denied=await update('admin',ids.peer,{password:'Forbidden peer password!'},peerProof);
   assert.equal(denied.status,200);assert.equal(denied.body.success,false);assert.equal(await consumed(peerProof),false);assert.deepEqual(await row(ids.peer),before);
   const wrong=await proofFor('root','admin.user.update',{user_id:ids.peer});assert.equal((await update('root',ids.member,{password:'Wrong context password!'},wrong)).status,403);assert.equal(await consumed(wrong),false);
  });
  await suite.test('source Admin catalog accepts browser or user:read PAT and preserves role-before-scope denial',async()=>{
   const catalog=await request('/api/authz/catalog',{token:tokens.root});assert.equal(catalog.status,200);assert.equal(catalog.body.data.resources.flatMap(resource=>resource.actions).length,7);assert.deepEqual(catalog.body.data.roles.map(role=>role.key),['root','admin']);
   assert.deepEqual(await request('/api/authz/catalog',{token:tokens.admin}),catalog);
   // 每个PAT直接保存合成旧grant，以验证当前角色门优先且静态user:read仍独立执行。
   for(const[owner,scopes,status,code]of [[ids.admin,['user:read'],200,undefined],[ids.admin,['profile:read'],403,'ACCESS_TOKEN_SCOPE_DENIED'],[ids.member,['user:read'],403,'AUTH_INSUFFICIENT_PRIVILEGE'],[ids.member,['profile:read'],403,'AUTH_INSUFFICIENT_PRIVILEGE']]){
    const token='nap_'+randomBytes(32).toString('hex').slice(0,43);
    await db.query('INSERT INTO user_access_tokens(user_id,name,token_hash,token_hint,scopes,created_at)VALUES($1,$2,$3,$4,$5::jsonb,0)',[owner,'catalog contract',createHash('sha256').update(token).digest('hex'),token.slice(-8),JSON.stringify(scopes)]);
    const response=await request('/api/authz/catalog',{token});assert.equal(response.status,status);if(code)assert.equal(response.body.code,code);else assert.deepEqual(response.body,catalog.body);
   }
   assert.equal((await request('/api/authz/catalog')).status,401);
  });
  await suite.test('an actor revoked after consuming matrix proof cannot commit a queued profile or permission change',async()=>{
   const fresh=await login('root'),oldToken=tokens.root;tokens.root=fresh.access_token;let proof;try{proof=await proofFor('root','admin.user.update',{user_id:ids.peer});}finally{tokens.root=oldToken;}
   const before=await row(ids.peer),rules=(await db.query('SELECT resource,action,effect FROM authorization_policy_rules WHERE subject=$1 ORDER BY resource,action',[`user:${ids.peer}`])).rows,locker=db.dataSource.createQueryRunner();await locker.startTransaction();let pending;
   try{
    await locker.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[ids.peer]);pending=request('/api/user/',{method:'PUT',token:fresh.access_token,proof,body:form(ids.peer,{display_name:'must never commit',admin_permissions:{channel:{read:true}}})});
    const until=Date.now()+5000;let waiting=false;while(Date.now()<until){waiting=(await db.query("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE application_name=$1 AND wait_event_type='Lock' AND query ILIKE '%users%' AND query ILIKE '%FOR UPDATE%')AS found",[schema])).rows[0].found;if(waiting)break;await new Promise(resolve=>setTimeout(resolve,10));}assert.ok(waiting);assert.equal(await consumed(proof),true);
    await locker.query('UPDATE auth_sessions SET revoked=true WHERE id=$1',[fresh.session.sid]);await locker.commitTransaction();assert.equal((await pending).status,401);assert.deepEqual(await row(ids.peer),before);assert.deepEqual((await db.query('SELECT resource,action,effect FROM authorization_policy_rules WHERE subject=$1 ORDER BY resource,action',[`user:${ids.peer}`])).rows,rules);assert.equal(await consumed(proof),true);
   }finally{if(locker.isTransactionActive)await locker.rollbackTransaction();await locker.release();await pending;}
  });
  await suite.test('self preference save returns the current matrix without private settings',async()=>{
   await db.transaction(async client=>{await policy.lockPolicy(client,'exclusive');await policy.replaceUserPermissions(client,ids.admin,{audit:{read:true}});});
   const response=await request('/api/user/self',{method:'PUT',token:tokens.admin,body:{language:'zh'}});assert.equal(response.status,200);assert.equal(response.body.data.permissions.admin_permissions.audit.read,true);assert.ok(!JSON.stringify(response.body).includes('private-setting-marker'));
  });
  await suite.test('a revoked browser waiting on its self-profile row cannot write',async()=>{
   const fresh=await login('admin'),before=await row(ids.admin),locker=db.dataSource.createQueryRunner();await locker.startTransaction();let pending;
   try{
    await locker.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[ids.admin]);pending=request('/api/user/self',{method:'PUT',token:fresh.access_token,body:{language:'ja'}});
    const until=Date.now()+5000;let waiting=false;while(Date.now()<until){waiting=(await db.query("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE application_name=$1 AND wait_event_type='Lock' AND query ILIKE '%users%' AND query ILIKE '%FOR UPDATE%')AS found",[schema])).rows[0].found;if(waiting)break;await new Promise(resolve=>setTimeout(resolve,10));}assert.ok(waiting);
    await locker.query('UPDATE auth_sessions SET revoked=true WHERE id=$1',[fresh.session.sid]);await locker.commitTransaction();assert.equal((await pending).status,401);assert.equal((await row(ids.admin)).setting,before.setting);
   }finally{if(locker.isTransactionActive)await locker.rollbackTransaction();await locker.release();await pending;}
  });
  await suite.test('independent review: policy AFTER trigger cannot silently change the protected target wallet after profile verification',async()=>{
   const id=ids.peer,before=await row(id),proof=await proofFor('root','admin.user.update',{user_id:id}),rules=(await db.query('SELECT resource,action,effect FROM authorization_policy_rules WHERE subject=$1 ORDER BY resource,action',[`user:${id}`])).rows;
   await db.query("CREATE FUNCTION mutate_wallet_after_policy()RETURNS trigger LANGUAGE plpgsql AS $$BEGIN IF NEW.subject='user:"+id+"' AND NEW.resource='task_plugin' THEN UPDATE users SET quota=quota+1 WHERE id="+id+"; END IF;RETURN NEW;END$$");await db.query('CREATE TRIGGER mutate_wallet_after_policy AFTER INSERT ON authorization_policy_rules FOR EACH ROW EXECUTE FUNCTION mutate_wallet_after_policy()');
   try{const response=await update('root',id,{display_name:'must rollback',admin_permissions:{task_plugin:{bind:true}}},proof);assert.equal(response.status,500);assert.deepEqual(await row(id),before);assert.equal(await consumed(proof),true);assert.deepEqual((await db.query('SELECT resource,action,effect FROM authorization_policy_rules WHERE subject=$1 ORDER BY resource,action',[`user:${id}`])).rows,rules);}finally{await db.query('DROP TRIGGER mutate_wallet_after_policy ON authorization_policy_rules');await db.query('DROP FUNCTION mutate_wallet_after_policy()');}
  });
  await suite.test('session revocation AFTER trigger cannot change protected identity after the first profile check',async()=>{
   const id=ids.peer,before=await row(id),sessions=(await db.query('SELECT id,revoked FROM auth_sessions WHERE user_id=$1 ORDER BY id',[id])).rows,proof=await proofFor('root','admin.user.update',{user_id:id});assert.ok(sessions.length);
   await db.query("CREATE FUNCTION mutate_wallet_after_revoke()RETURNS trigger LANGUAGE plpgsql AS $$BEGIN IF NEW.user_id="+id+" AND NEW.revoked THEN UPDATE users SET quota=quota+1 WHERE id="+id+"; END IF;RETURN NEW;END$$");await db.query('CREATE TRIGGER mutate_wallet_after_revoke AFTER UPDATE ON auth_sessions FOR EACH ROW EXECUTE FUNCTION mutate_wallet_after_revoke()');
   try{const result=await update('root',id,{password:'Must roll back password!'},proof);assert.equal(result.status,500);assert.deepEqual(await row(id),before);assert.equal(await consumed(proof),true);assert.deepEqual((await db.query('SELECT id,revoked FROM auth_sessions WHERE user_id=$1 ORDER BY id',[id])).rows,sessions);}finally{await db.query('DROP TRIGGER mutate_wallet_after_revoke ON auth_sessions');await db.query('DROP FUNCTION mutate_wallet_after_revoke()');}
  });

 }finally{await app?.close();await pool.query(`DROP SCHEMA "${schema}" CASCADE`);await pool.end();for(const[key,value]of Object.entries(saved))if(value===undefined)delete process.env[key];else process.env[key]=value;}
});
