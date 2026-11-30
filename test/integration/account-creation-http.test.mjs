import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Pool } from 'pg';
import { setTimeout as delay } from 'node:timers/promises';

// compiled使用独立源码输出，避免共享dist和Root发行候选。
const compiled = process.env.CREATION_CREDITS_TEST_DIST ?? '../../dist';
const { RecoveryModule } = await import(`${compiled}/modules/recovery/recovery.module.js`);
const { UsersModule } = await import(`${compiled}/modules/users/users.module.js`);
const { DatabaseService } = await import(`${compiled}/infrastructure/database/database.service.js`);
const { AuthService } = await import(`${compiled}/modules/auth/auth.service.js`);
const { SecretsService } = await import(`${compiled}/common/secrets.service.js`);
const { ApiErrorFilter } = await import(`${compiled}/common/api-error.filter.js`);
const { AccountMailService } = await import(`${compiled}/modules/notifications/account-mail.service.js`);
const { GO_OPTIONS_LOCK, writeGoOptions } = await import(`${compiled}/infrastructure/settings/go-options.js`);

/** @param suite 独立真实HTTP/PG套件。 @returns 验证两创建入口同Tx资金及失败回滚，不触邮件/支付/默认Key。 */
test('password registration and administrator creation atomically use account creation Billing', async (suite) => {
  const original = process.env.DATABASE_URL;
  assert.ok(original);
  const admin = new Pool({ connectionString: original, max: 1 }), schema = `creation_http_${randomUUID().replaceAll('-', '')}`;
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const scoped = new URL(original);
  scoped.searchParams.set('options', `-c search_path=${schema}`);
  scoped.searchParams.set('application_name', schema);
  process.env.DATABASE_URL = scoped.href;
  process.env.PUBLIC_ORIGIN = 'http://localhost:5173';
  process.env.GENERATE_DEFAULT_TOKEN = 'false';
  process.env.CRITICAL_RATE_LIMIT_ENABLE = 'false';
  class FixtureModule {}
  Module({ imports: [RecoveryModule, UsersModule] })(FixtureModule);
  let app;
  try {
    app = await NestFactory.create(FixtureModule, { logger: false });
    app.useGlobalFilters(new ApiErrorFilter());
    await app.listen(0, '127.0.0.1');
    const db = app.get(DatabaseService), secrets = app.get(SecretsService), auth = app.get(AuthService), base = await app.getUrl();
    const password = 'Synthetic creation HTTP password!';
    // captured只替换外部邮件投递边界；验证码生成/HMAC/数据库消费仍走真实宿主。
    const captured = [];
    app.get(AccountMailService).send = async message => { captured.push(message); };
    /** @param path 本机HTTP路径。 @param body 测试表单。 @param token 真实root会话或省略。 @returns 真HTTP状态与JSON。 */
    const post = async (path, body, token) => { const response = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: process.env.PUBLIC_ORIGIN, ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }); return { status: response.status, body: await response.json() }; };
    /** @param options 加密Go设置，仅合成库。 @returns 串行设置事务完成。 */
    const configure = options => db.transaction(async client => { await client.query('SELECT pg_advisory_xact_lock($1)', [GO_OPTIONS_LOCK]); await writeGoOptions(client, secrets, { RegisterEnabled: 'true', PasswordRegisterEnabled: 'true', EmailVerificationEnabled: 'false', QuotaForNewUser: '11', QuotaForInvitee: '13', QuotaForInviter: '17', 'payment_setting.compliance_confirmed': 'true', 'payment_setting.compliance_terms_version': 'v1', ...options }); });
    await db.query("INSERT INTO users(username,password_hash,role,aff_code) VALUES('creation-root',$1,100,'root-ref')", [await auth.hashPassword(password)]);
    const login = await post('/api/user/login', { username: 'creation-root', password });
    assert.equal(login.body.success, true);
    const token = login.body.data.access_token;
    /** @param predicate 合成应用被锁等待的PG条件。 @returns 已确认等待；有界轮询失败直接断言，不能靠固定sleep推断时序。 */
    const waitForLock = async predicate => {
      for (let attempt = 0; attempt < 150; attempt++) {
        if ((await db.query(`SELECT 1 FROM pg_stat_activity a WHERE a.application_name=$1 AND a.wait_event_type='Lock' AND (${predicate})`, [schema])).rowCount) return;
        await delay(5);
      }
      assert.fail('synthetic HTTP request did not reach the intended database lock');
    };

    await suite.test('password register grants base and independent invitation amounts and replay cannot mint again', async () => {
      await configure({});
      const result = await post('/api/user/register', { username: 'credited-signup', password, aff_code: 'root-ref', quota: 999999, role: 100 });
      assert.equal(result.status, 200, JSON.stringify(result));
      assert.equal(result.body.success, true, JSON.stringify(result));
      const user = (await db.query("SELECT * FROM users WHERE username='credited-signup'")).rows[0];
      assert.equal(user.quota, '24');
      assert.equal(user.role, 1);
      const inviter = (await db.query("SELECT quota,aff_count,aff_quota,aff_history_quota FROM users WHERE username='creation-root'")).rows[0];
      assert.deepEqual(inviter, { quota: '0', aff_count: '1', aff_quota: '17', aff_history_quota: '17' });
      assert.equal((await db.query('SELECT count(*) FROM wallet_transactions')).rows[0].count, '3');
      assert.equal((await post('/api/user/register', { username: 'credited-signup', password, aff_code: 'root-ref' })).body.success, false);
      assert.equal((await db.query('SELECT count(*) FROM wallet_transactions')).rows[0].count, '3');
    });

    await suite.test('root creation gets only base credit and presents post-credit balance', async () => {
      const result = await post('/api/user/', { username: 'credited-admin', password, role: 1 }, token);
      assert.equal(result.status, 200, JSON.stringify(result));
      assert.equal(result.body.success, true);
      assert.deepEqual(result.body, { success: true, message: '' });
      const created = (await db.query("SELECT id,quota FROM users WHERE username='credited-admin'")).rows[0];
      assert.equal(created.quota, '11');
      const receipt = (await db.query("SELECT r.* FROM account_creation_receipts r JOIN users u ON u.id=r.new_user_id WHERE u.username='credited-admin'")).rows[0];
      assert.equal(receipt.entrypoint, 'admin_create');
      assert.equal(Number(receipt.new_user_id), Number(created.id));
      assert.equal(receipt.inviter_id, null);
      assert.notEqual(receipt.actor_id, null);
      assert.equal((await db.query('SELECT count(*) FROM wallet_transactions WHERE creation_id=$1', [receipt.id])).rows[0].count, '1');
    });

    await suite.test('invalid and deleted codes remain nonfatal; unsupported automatic default token remains 501', async () => {
      await configure({ 'payment_setting.compliance_confirmed': 'false' });
      const result = await post('/api/user/register', { username: 'unknown-ref', password, aff_code: 'bad-code' });
      assert.equal(result.body.success, true);
      const user = (await db.query("SELECT inviter_id,quota FROM users WHERE username='unknown-ref'")).rows[0];
      assert.deepEqual(user, { inviter_id: '0', quota: '11' });
      await configure({ DefaultUseAutoGroup: 'true' });
      process.env.GENERATE_DEFAULT_TOKEN = 'true';
      try { assert.equal((await post('/api/user/register', { username: 'default-key-blocked', password })).status, 501); }
      finally { process.env.GENERATE_DEFAULT_TOKEN = 'false'; await configure({ DefaultUseAutoGroup: 'false' }); }
      assert.equal((await db.query("SELECT count(*) FROM users WHERE username='default-key-blocked'")).rows[0].count, '0');
      assert.equal((await db.query('SELECT count(*) FROM api_keys')).rows[0].count, '0');
    });

    await suite.test('late financial log failure preserves the real verification code for a clean retry', async () => {
      await configure({ EmailVerificationEnabled: 'true' });
      const sent = await fetch(`${base}/api/verification?email=creation@example.test`, { headers: { Origin: process.env.PUBLIC_ORIGIN } });
      assert.equal((await sent.json()).success, true);
      const code = captured.at(-1).html.match(/\b[a-f\d]{6}\b/u)[0];
      const body = { username: 'verified-credit', password, email: 'creation@example.test', verification_code: code, aff_code: 'root-ref' };
      const before = (await db.query("SELECT aff_quota,aff_history_quota,aff_count FROM users WHERE username='creation-root'")).rows[0];
      await db.query("CREATE FUNCTION refuse_http_creation_log() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.content LIKE 'Bonus for inviting%' THEN RAISE EXCEPTION 'synthetic late financial failure'; END IF; RETURN NEW; END $$");
      await db.query('CREATE TRIGGER refuse_http_creation_log BEFORE INSERT ON usage_logs FOR EACH ROW EXECUTE FUNCTION refuse_http_creation_log()');
      try { assert.equal((await post('/api/user/register', body)).body.success, false); }
      finally { await db.query('DROP TRIGGER refuse_http_creation_log ON usage_logs'); await db.query('DROP FUNCTION refuse_http_creation_log()'); }
      assert.equal((await db.query("SELECT count(*) FROM users WHERE username='verified-credit'")).rows[0].count, '0');
      assert.equal((await db.query("SELECT consumed_at FROM account_verifications WHERE purpose='email_verification' AND email='creation@example.test'")).rows[0].consumed_at, null);
      assert.deepEqual((await db.query("SELECT aff_quota,aff_history_quota,aff_count FROM users WHERE username='creation-root'")).rows[0], before);
      assert.equal((await post('/api/user/register', body)).body.success, true);
      assert.notEqual((await db.query("SELECT consumed_at FROM account_verifications WHERE purpose='email_verification' AND email='creation@example.test'")).rows[0].consumed_at, null);
      await configure({});
    });

    await suite.test('inviter deletion committed during row-lock wait becomes no invitation without partial rewards', async () => {
      await configure({});
      const inviter = (await db.query("INSERT INTO users(username,password_hash,aff_code) VALUES('delete-race-inviter','fixture-not-a-password','delete-race') RETURNING id")).rows[0];
      let release, held;
      const ready = new Promise(resolve => { held = resolve; }), unlocked = new Promise(resolve => { release = resolve; });
      const deleter = db.transaction(async client => { await client.query('UPDATE users SET deleted_at=now() WHERE id=$1', [inviter.id]); held(); await unlocked; });
      await ready;
      let running;
      try {
        running = post('/api/user/register', { username: 'deleted-ref-waiter', password, aff_code: 'delete-race' });
        await waitForLock("a.query LIKE '%aff_code=$1%' AND a.query LIKE '%FOR UPDATE%'");
        release();
        await deleter;
        assert.equal((await running).body.success, true);
        const user = (await db.query("SELECT inviter_id,quota FROM users WHERE username='deleted-ref-waiter'")).rows[0];
        assert.deepEqual(user, { inviter_id: '0', quota: '11' });
        assert.equal((await db.query('SELECT aff_count FROM users WHERE id=$1', [inviter.id])).rows[0].aff_count, '0');
      } finally { release(); await deleter; if (running) await running; }
    });

    await suite.test('settings writer may downgrade admin while creation waits and admission cannot bypass current role', async () => {
      await configure({});
      let release, held;
      const ready = new Promise(resolve => { held = resolve; }), unlocked = new Promise(resolve => { release = resolve; });
      const writer = db.transaction(async client => { await client.query('SELECT pg_advisory_xact_lock($1)', [GO_OPTIONS_LOCK]); held(); await unlocked; await client.query("UPDATE users SET role=1 WHERE username='creation-root'"); });
      await ready;
      let running;
      try {
        running = post('/api/user/', { username: 'downgraded-child', password }, token);
        await waitForLock("a.query LIKE '%pg_advisory_xact_lock_shared%'");
        release();
        await writer;
        assert.equal((await running).status, 403);
        assert.equal((await db.query("SELECT count(*) FROM users WHERE username='downgraded-child'")).rows[0].count, '0');
      } finally { release(); await writer; if (running) await running; await db.query("UPDATE users SET role=100 WHERE username='creation-root'"); }
    });

    await suite.test('overflow rolls back real HTTP new user and inviter fields without a partial success', async () => {
      await configure({});
      await db.query("UPDATE users SET aff_count=9007199254740991 WHERE username='creation-root'");
      const before = (await db.query("SELECT quota,aff_quota,aff_history_quota,aff_count FROM users WHERE username='creation-root'")).rows[0];
      const result = await post('/api/user/register', { username: 'overflow-ref', password, aff_code: 'root-ref' });
      assert.equal(result.body.success, false);
      assert.equal((await db.query("SELECT count(*) FROM users WHERE username='overflow-ref'")).rows[0].count, '0');
      assert.deepEqual((await db.query("SELECT quota,aff_quota,aff_history_quota,aff_count FROM users WHERE username='creation-root'")).rows[0], before);
    });
  } finally {
    await app?.close();
    process.env.DATABASE_URL = original;
    await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
    await admin.end();
  }
});
