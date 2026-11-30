import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import test from 'node:test';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Pool } from 'pg';

// compiled仅本域冻结输出；每个PG套件自建并销毁随机schema。
const compiled = process.env.SIGNED_WALLET_DIST ?? '../../dist';
const { BillingService } = await import(`${compiled}/modules/billing/billing.service.js`);
const { UsersModule } = await import(`${compiled}/modules/users/users.module.js`);
const { DatabaseService } = await import(`${compiled}/infrastructure/database/database.service.js`);
const { AuthService } = await import(`${compiled}/modules/auth/auth.service.js`);
const { ApiErrorFilter } = await import(`${compiled}/common/api-error.filter.js`);

/** @param suite 真HTTP/PG父套件。 @returns 验证Go人工额度、journal与后提交日志合同，最后清除合成数据。 */
test('manual quota uses signed Billing journal with Go role proof and post-commit log semantics', async suite => {
  assert.equal(typeof BillingService.prototype.adjustUserWallet, 'function');
  const source = process.env.DATABASE_URL;
  assert.ok(source);
  const admin = new Pool({ connectionString: source, max: 1 }), schema = `manual_${randomUUID().replaceAll('-', '')}`;
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const scoped = new URL(source); scoped.searchParams.set('options', `-c search_path=${schema}`);
  process.env.DATABASE_URL = scoped.href; process.env.PUBLIC_ORIGIN = 'http://localhost:5173'; process.env.CRITICAL_RATE_LIMIT_ENABLE = 'false';
  class FixtureModule {} Module({ imports: [UsersModule] })(FixtureModule);
  let app;
  try {
    app = await NestFactory.create(FixtureModule, { logger: false }); app.useGlobalFilters(new ApiErrorFilter()); await app.listen(0, '127.0.0.1');
    const db = app.get(DatabaseService), auth = app.get(AuthService), billing = app.get(BillingService), base = await app.getUrl();
    const password = 'Synthetic manual quota password!';
    const rows = (await db.query("INSERT INTO users(username,password_hash,role,quota,aff_quota,aff_history_quota,aff_count,used_quota,request_count) VALUES('manual-root',$1,100,0,0,0,0,0,0),('manual-admin',$1,10,0,0,0,0,0,0),('manual-user',$1,1,1000,13,17,3,19,5),('manual-peer',$1,10,0,0,0,0,0,0) RETURNING id,username", [await auth.hashPassword(password)])).rows;
    const targetId = Number(rows.find(row => row.username === 'manual-user').id), actorId = Number(rows.find(row => row.username === 'manual-root').id);
    /** @param path 本地HTTP路径。 @param body 外部JSON。 @param token 已认证真实会话。 @returns 完整HTTP状态/Go信封/trace。 */
    const post = async (path, body, token) => { const response = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: process.env.PUBLIC_ORIGIN, ...(token ? { Authorization: `Bearer ${token}` } : {}), 'X-Oneapi-Request-Id': 'client-trace-is-not-idempotency' }, body: JSON.stringify(body) }); return { status: response.status, body: await response.json(), trace: response.headers.get('x-oneapi-request-id') }; };
    const rootToken = (await post('/api/user/login', { username: 'manual-root', password })).body.data.access_token, adminToken = (await post('/api/user/login', { username: 'manual-admin', password })).body.data.access_token, userToken = (await post('/api/user/login', { username: 'manual-user', password })).body.data.access_token;
    const adjust = (mode, value, token = rootToken, id = targetId) => post('/api/user/manage', { id, action: 'add_quota', mode, value }, token);
    const balance = async id => (await db.query('SELECT quota,used_quota,request_count,aff_quota,aff_history_quota,aff_count FROM users WHERE id=$1', [id ?? targetId])).rows[0];
    const counts = async () => (await db.query('SELECT (SELECT count(*) FROM manual_quota_adjustments) AS journal,(SELECT count(*) FROM usage_logs WHERE manual_adjustment_id IS NOT NULL) AS logs')).rows[0];

    await suite.test('Go add subtract override including negative and unchanged always journal without changing usage or affiliate', async () => {
      const baseline = await balance();
      for (const [mode, value, expected] of [['add', 500, 1500], ['subtract', 500, 1000], ['override', 500, 500], ['override', 500, 500], ['override', 0, 0], ['override', -1, -1]]) {
        const result = await adjust(mode, value);
        assert.equal(result.status, 200, JSON.stringify(result)); assert.equal(result.body.success, true);
        assert.match(result.trace, /^[a-f0-9-]{36}$/u);
        assert.notEqual(result.trace, 'client-trace-is-not-idempotency');
        const current = await balance(); assert.equal(current.quota, String(expected));
        assert.deepEqual({ ...current, quota: baseline.quota }, baseline);
      }
      assert.deepEqual(await counts(), { journal: '6', logs: '6' });
      assert.equal((await db.query('SELECT count(*) FROM billing_ledger')).rows[0].count, '0');
    });

    await suite.test('add and subtract require positive value; failures are Go envelopes and do not mint', async () => {
      const before = await counts(), wallet = await balance();
      for (const [mode, value] of [['add', 0], ['subtract', 0], ['add', -1], ['subtract', -1], ['invalid', 1], ['override', '1'], ['override', 1.5], ['override', Number.MAX_SAFE_INTEGER + 1]]) {
        const result = await adjust(mode, value); assert.equal(result.status, 200); assert.equal(result.body.success, false);
      }
      assert.equal((await adjust('subtract',0)).body.message,'Quota change amount cannot be zero');
      assert.equal((await adjust('add',undefined)).body.message,'Quota change amount cannot be zero');
      assert.equal((await adjust('add',null)).body.message,'Quota change amount cannot be zero');
      assert.equal((await adjust('override',Number.MAX_SAFE_INTEGER+1)).body.message,`wallet quota exceeds ${Number.MAX_SAFE_INTEGER}`);
      assert.deepEqual(await counts(), before); assert.deepEqual(await balance(), wallet);
    });

    await suite.test('AdminAuth hierarchy applies only to quota and no quota proof is demanded', async () => {
      assert.equal((await adjust('add', 1, adminToken)).body.success, true);
      const peer = Number(rows.find(row => row.username === 'manual-peer').id);
      assert.equal((await adjust('add', 1, adminToken, peer)).body.success, false);
      assert.equal((await adjust('add', 1, adminToken, actorId)).body.success, false);
      assert.equal((await adjust('add', 1, userToken)).status, 403);
      assert.equal((await post('/api/user/manage', { id: targetId, action: 'disable' }, adminToken)).status, 403, 'unmigrated management remains root-only');
      assert.equal((await adjust('override', -7, rootToken, actorId)).body.success, true);
      await db.query('UPDATE users SET status=2 WHERE id=$1', [targetId]);
      assert.equal((await adjust('add', 2)).body.success, true, 'disabled targets still receive administrator adjustments');
      await db.query('UPDATE users SET status=1 WHERE id=$1', [targetId]);
    });

    await suite.test('signed limits and concurrent subtractions preserve exact Go arithmetic', async () => {
      assert.equal((await adjust('override', -Number.MAX_SAFE_INTEGER)).body.success, true);
      assert.equal((await adjust('subtract', 1)).body.success, false);
      assert.equal((await adjust('override', Number.MAX_SAFE_INTEGER)).body.success, true);
      assert.equal((await adjust('add', 1)).body.success, false);
      assert.equal((await adjust('override', 10)).body.success, true);
      const result = await Promise.all([adjust('subtract', 8), adjust('subtract', 8)]);
      assert.ok(result.every(value => value.body.success)); assert.equal((await balance()).quota, '-6');
    });

    await suite.test('HTTP retries apply again while same internal operation UUID replays exact frozen receipt', async () => {
      await adjust('override', 0);
      await adjust('add', 3); await adjust('add', 3); assert.equal((await balance()).quota, '6');
      const input = { operationId: randomUUID(), userId: targetId, actorId, mode: 'add', value: 7 };
      const receipt = await billing.adjustUserWallet(input);
      const repeated = await Promise.all([billing.adjustUserWallet(input), billing.adjustUserWallet(input)]);
      assert.deepEqual(repeated, [receipt, receipt]); assert.equal((await balance()).quota, '13');
      await assert.rejects(billing.adjustUserWallet({ ...input, value: 8 }));
    });

    await suite.test('Go log and audit failures keep committed adjustment successful', async () => {
      for (const table of ['usage_logs', 'security_audit_events']) {
        const before = Number((await balance()).quota);
        await db.query("CREATE FUNCTION refuse_manual_projection() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic postcommit failure'; END $$");
        await db.query(`CREATE TRIGGER refuse_manual_projection BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION refuse_manual_projection()`);
        try { const result = await adjust('add', 11); assert.equal(result.body.success, true); assert.equal((await balance()).quota, String(before + 11)); }
        finally { await db.query(`DROP TRIGGER refuse_manual_projection ON ${table}`); await db.query('DROP FUNCTION refuse_manual_projection()'); }
      }
    });

    await suite.test('actual UPDATE suppression or rewriting fails journal atomically', async () => {
      for (const statement of ['RETURN NULL;', 'NEW.quota=OLD.quota; RETURN NEW;']) {
        const before = await balance(), originalCounts = await counts();
        await db.query(`CREATE FUNCTION refuse_manual_money() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ${statement} END $$`);
        await db.query('CREATE TRIGGER refuse_manual_money BEFORE UPDATE OF quota ON users FOR EACH ROW EXECUTE FUNCTION refuse_manual_money()');
        try { assert.equal((await adjust('add', 13)).body.success, false); }
        finally { await db.query('DROP TRIGGER refuse_manual_money ON users'); await db.query('DROP FUNCTION refuse_manual_money()'); }
        assert.deepEqual(await balance(), before); assert.deepEqual(await counts(), originalCounts);
      }
    });

    await suite.test('suppressed or rewritten financial journal cannot commit a balance without its exact receipt',async()=>{
      for(const statement of ['RETURN NULL;','NEW.requested_value=1;NEW.balance_before=NEW.balance_after-1;RETURN NEW;']){
        const before=await balance(),originalCounts=await counts();
        await db.query(`CREATE FUNCTION corrupt_manual_journal() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ${statement} END $$`);await db.query('CREATE TRIGGER corrupt_manual_journal BEFORE INSERT ON manual_quota_adjustments FOR EACH ROW EXECUTE FUNCTION corrupt_manual_journal()');
        try{assert.equal((await adjust('add',13)).body.success,false);}finally{await db.query('DROP TRIGGER corrupt_manual_journal ON manual_quota_adjustments');await db.query('DROP FUNCTION corrupt_manual_journal()');}
        assert.deepEqual(await balance(),before);assert.deepEqual(await counts(),originalCounts);
      }
    });

    await suite.test('stable actor/target locks avoid opposing root deadlocks and revoke queued admission',async()=>{
      const second=Number(rows.find(row=>row.username==='manual-admin').id);
      const opposing=await Promise.all([adjust('add',1,rootToken,second),adjust('add',1,adminToken,actorId)]);assert.deepEqual(opposing.map(value=>value.body.success),[true,false]);
      const temporary=(await post('/api/user/login',{username:'manual-admin',password})).body.data.access_token;
      let entered,release;const enteredPromise=new Promise(resolve=>{entered=resolve;}),releasePromise=new Promise(resolve=>{release=resolve;});
      const holder=db.transaction(async client=>{await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[targetId]);entered();await releasePromise;});await enteredPromise;
      const before=await balance(),pending=adjust('add',31,temporary);
      try{
        // 用真实PG锁等待作为屏障，避免用固定sleep猜测请求是否已经到资金行锁。
        for(let attempt=0;attempt<100;attempt++){
          const waiting=(await db.query("SELECT count(*) FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE 'SELECT * FROM users WHERE id=ANY%'" )).rows[0].count;
          if(Number(waiting)>0)break;
          await new Promise(resolve=>setTimeout(resolve,5));
          if(attempt===99)throw new Error('manual request did not reach row lock');
        }
        await db.query('UPDATE auth_sessions SET revoked=true WHERE access_hash=$1',[createHash('sha256').update(temporary).digest('hex')]);
      }finally{release();await holder;}
      assert.equal((await pending).status,401);assert.deepEqual(await balance(),before);
      const peer=Number(rows.find(row=>row.username==='manual-peer').id);await db.query('UPDATE users SET deleted_at=now() WHERE id=$1',[peer]);assert.equal((await adjust('add',1,rootToken,peer)).body.success,false);
    });

    await suite.test('business failures audit only safe reason fields and never claim balance changes',async()=>{
      const start=Number((await db.query('SELECT COALESCE(max(id),0) AS id FROM security_audit_events')).rows[0].id);
      assert.equal((await adjust('subtract',0)).body.success,false);
      assert.equal((await adjust('add',1,adminToken,actorId)).body.success,false);
      const failed=(await db.query('SELECT params_json FROM security_audit_events WHERE id>$1 ORDER BY id',[start])).rows;
      assert.equal(failed.length,2);assert.ok(failed.every(row=>row.params_json.success===false));
      assert.deepEqual(failed.map(row=>row.params_json.op.params.failure_reason),['invalid_parameters','permission_denied']);
      for(const row of failed){assert.equal(row.params_json.op.params.from,undefined);assert.equal(row.params_json.op.params.to,undefined);assert.equal(row.params_json.op.params.target_username,undefined);}
    });

    await suite.test('Go admin_info freezes real admission names while current locked role still authorizes money',async()=>{
      const original=auth.requireUser;
      const adminId=Number(rows.find(row=>row.username==='manual-admin').id);
      for(const mutation of ['rename','demote']){
        let admitted,release;const admission=new Promise(resolve=>{admitted=resolve;}),barrier=new Promise(resolve=>{release=resolve;});
        auth.requireUser=async function(req){const identity=await original.call(this,req);if(identity.user.id===adminId&&req.path==='/api/user/manage'){admitted();await barrier;}return identity;};
        const before=await balance(),pending=adjust('add',51,adminToken);
        await admission;
        try{if(mutation==='rename')await db.query("UPDATE users SET username='manual-admin-renamed' WHERE id=$1",[adminId]);else await db.query('UPDATE users SET role=1 WHERE id=$1',[adminId]);}
        finally{release();}
        try{
          const result=await pending;
          if(mutation==='rename'){
            assert.equal(result.body.success,true);
            const journal=(await db.query('SELECT actor_username,actor_role FROM manual_quota_adjustments WHERE request_id=$1',[result.trace])).rows[0];assert.deepEqual(journal,{actor_username:'manual-admin',actor_role:10});
            const log=(await db.query('SELECT other FROM usage_logs WHERE source_request_id=$1',[result.trace])).rows[0];assert.equal(JSON.parse(log.other).admin_info.admin_username,'manual-admin');
          }else{assert.equal(result.body.success,false);assert.deepEqual(await balance(),before);}
        }finally{auth.requireUser=original;await db.query("UPDATE users SET username='manual-admin',role=10 WHERE id=$1",[adminId]);}
      }
      for(const input of [null,undefined])await assert.rejects(billing.adjustUserWallet(input),error=>error.name==='Error'&&error.reason==='invalid_parameters');
    });

    await suite.test('recipient type1 and actor audit use Go descriptors and separate money from consumption', async () => {
      const result = await adjust('override', -21), row = (await db.query('SELECT * FROM usage_logs WHERE manual_adjustment_id IS NOT NULL ORDER BY id DESC LIMIT 1')).rows[0], other = JSON.parse(row.other);
      assert.equal(row.type, 1); assert.equal(row.quota, '0'); assert.equal(row.request_id, null); assert.equal(row.source_request_id, result.trace); assert.equal(row.ip, '');
      assert.equal(other.op.action, 'user.quota_override'); assert.equal(other.op.params.to, -21); assert.equal(other.admin_info.admin_id, actorId); assert.equal(other.admin_info.auth_method, 'session');
      const audit = (await db.query("SELECT * FROM security_audit_events WHERE event_key='user.quota_override' ORDER BY id DESC LIMIT 1")).rows[0];
      assert.equal(Number(audit.user_id), actorId); assert.equal(audit.params_json.success, true); assert.equal(audit.params_json.request_id, result.trace);
    });
  } finally { await app?.close(); process.env.DATABASE_URL = source; await admin.query(`DROP SCHEMA "${schema}" CASCADE`); await admin.end(); }
});
