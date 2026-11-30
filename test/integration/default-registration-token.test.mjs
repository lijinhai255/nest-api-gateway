import 'reflect-metadata';
import assert from 'node:assert/strict';
import crypto, { randomUUID } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import test from 'node:test';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Pool } from 'pg';

// compiled只选择专属输出；helper尚缺失时用明确断言观察RED。
const compiled = process.env.DEFAULT_TOKEN_TEST_DIST ?? '../../dist';
let tokenHelpers;
try { tokenHelpers = await import(`${compiled}/modules/recovery/default-registration-token.js`); }
catch (error) { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; }

/** @returns 仅默认auto=false的密码注册可签发；名称复用Go首个语言和英文fallback语义。 */
test('default registration token support and names match the fixed Go contract', () => {
  assert.equal(typeof tokenHelpers?.defaultRegistrationTokenSupported, 'function');
  assert.equal(tokenHelpers.defaultRegistrationTokenSupported({}, true), true);
  assert.equal(tokenHelpers.defaultRegistrationTokenSupported({ DefaultUseAutoGroup: 'true' }, false), true);
  assert.equal(tokenHelpers.defaultRegistrationTokenSupported({ DefaultUseAutoGroup: 'true' }, true), false);
  assert.equal(tokenHelpers.defaultRegistrationTokenSupported({ DefaultUseAutoGroup: 'invalid' }, true), false);
  for (const language of ['zh-CN', 'zhTW', 'zh-HK;q=0.2,en;q=1', 'zh_Hant']) assert.equal(tokenHelpers.defaultRegistrationTokenName('fixture', language, 'en'), 'fixture的初始令牌');
  assert.equal(tokenHelpers.defaultRegistrationTokenName('fixture', 'en,zh-CN;q=1', 'zh-CN'), "fixture's initial token");
  assert.equal(tokenHelpers.defaultRegistrationTokenName('fixture', 'fr', 'zh-CN'), "fixture's initial token");
  assert.equal(tokenHelpers.defaultRegistrationTokenName('fixture', '*', 'zh-TW'), 'fixture的初始令牌');
  assert.equal(tokenHelpers.defaultRegistrationTokenName('fixture', '', ''), "fixture's initial token");
});

/** @param suite 真实HTTP/PG父套件。 @returns 验证默认Key、一次性、资金与验证码原子性后删除合成schema，不发邮件/付费请求。 */
test('only password registration issues one encrypted default token in the account transaction', async suite => {
  assert.equal(typeof tokenHelpers?.issueDefaultRegistrationToken, 'function');
  // original/admin/schema用于合成PG隔离；不读取业务环境或原Go库。
  const original = process.env.DATABASE_URL;
  assert.ok(original, 'isolated PostgreSQL required');
  const admin = new Pool({ connectionString: original, max: 1 }), schema = `default_token_${randomUUID().replaceAll('-', '')}`;
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const scoped = new URL(original);
  scoped.searchParams.set('options', `-c search_path=${schema}`);
  process.env.DATABASE_URL = scoped.href;
  process.env.PUBLIC_ORIGIN = 'http://localhost:5173';
  process.env.GENERATE_DEFAULT_TOKEN = 'true';
  process.env.DEFAULT_LANGUAGE = 'en';
  process.env.CRITICAL_RATE_LIMIT_ENABLE = 'false';
  const { RecoveryModule } = await import(`${compiled}/modules/recovery/recovery.module.js`), { UsersModule } = await import(`${compiled}/modules/users/users.module.js`), { ApiKeysModule } = await import(`${compiled}/modules/api-keys/api-keys.module.js`);
  const { DatabaseService } = await import(`${compiled}/infrastructure/database/database.service.js`), { SecretsService, keyHash } = await import(`${compiled}/common/secrets.service.js`), { AuthService } = await import(`${compiled}/modules/auth/auth.service.js`), { BillingService } = await import(`${compiled}/modules/billing/billing.service.js`), { ApiKeysService } = await import(`${compiled}/modules/api-keys/api-keys.service.js`), { AccountMailService } = await import(`${compiled}/modules/notifications/account-mail.service.js`), { ApiErrorFilter } = await import(`${compiled}/common/api-error.filter.js`), { GO_OPTIONS_LOCK, writeGoOptions } = await import(`${compiled}/infrastructure/settings/go-options.js`);
  class FixtureModule {}
  Module({ imports: [RecoveryModule, UsersModule, ApiKeysModule] })(FixtureModule);
  let app;
  try {
    app = await NestFactory.create(FixtureModule, { logger: false });
    app.useGlobalFilters(new ApiErrorFilter());
    await app.listen(0, '127.0.0.1');
    const db = app.get(DatabaseService), secrets = app.get(SecretsService), auth = app.get(AuthService), billing = app.get(BillingService), base = await app.getUrl(), captured = [];
    app.get(AccountMailService).send = async message => { captured.push(message); };
    const password = 'Synthetic default token password!';
    /** @param values 合成策略。 @returns 设置真实加密保存；不触Root通用设置或公开能力代码。 */
    const configure = values => db.transaction(async client => { await client.query('SELECT pg_advisory_xact_lock($1)', [GO_OPTIONS_LOCK]); await writeGoOptions(client, secrets, { RegisterEnabled: 'true', PasswordRegisterEnabled: 'true', EmailVerificationEnabled: 'false', DefaultUseAutoGroup: 'false', QuotaForNewUser: '2', QuotaForInvitee: '3', QuotaForInviter: '5', 'payment_setting.compliance_confirmed': 'true', 'payment_setting.compliance_terms_version': 'v1', ...values }); });
    /** @param path 本机路由。 @param body 可省略JSON。 @param token 真实浏览器会话。 @param language 原始Accept-Language。 @returns HTTP状态、头与信封。 */
    const request = async (path, body, token, language) => { const response = await fetch(base + path, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', Origin: process.env.PUBLIC_ORIGIN, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(language ? { 'Accept-Language': language } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }); return { status: response.status, body: await response.json() }; };
    /** @param name 合成账号。 @returns 当前用户及其默认Key和创建收据，不输出凭证。 */
    const stored = async name => {
      const user = (await db.query('SELECT * FROM users WHERE username=$1', [name])).rows[0];
      if (!user) return undefined;
      return { user, keys: (await db.query('SELECT * FROM api_keys WHERE user_id=$1', [user.id])).rows, receipt: (await db.query('SELECT * FROM account_creation_receipts WHERE new_user_id=$1', [user.id])).rows[0] };
    };
    await configure({});
    await db.query("INSERT INTO users(username,password_hash,role,aff_code) VALUES('default-root',$1,100,'default-join')", [await auth.hashPassword(password)]);
    const rootToken = (await request('/api/user/login', { username: 'default-root', password })).body.data.access_token;

    await suite.test('strict Go fields and 48-character credentials are encrypted, masked and accepted by real authentication', async () => {
      const before = Math.floor(Date.now() / 1000), response = await request('/api/user/register', { username: 'default-owner', password, aff_code: 'default-join', group: 'auto', allow_user_quota_query: false }, undefined, 'zh-HK');
      assert.equal(response.status, 200, JSON.stringify(response.body));
      assert.deepEqual(response.body, { success: true, message: '' });
      const row = await stored('default-owner'), key = row.keys[0], bare = secrets.decrypt(key.key_ciphertext);
      assert.equal(row.keys.length, 1);
      assert.match(bare, /^[A-Za-z0-9]{48}$/u);
      assert.equal(key.key_hash, keyHash(`sk-${bare}`));
      assert.ok(!key.key_ciphertext.includes(bare));
      assert.equal(key.name, 'default-owner的初始令牌');
      assert.equal(key.status, 1);
      assert.equal(key.remain_quota, '500000');
      assert.equal(key.used_quota, '0');
      assert.equal(key.unlimited_quota, true);
      assert.equal(key.expired_time, '-1');
      assert.equal(key.created_time, key.accessed_time);
      assert.ok(Number(key.created_time) >= before && Number(key.created_time) <= Math.floor(Date.now() / 1000));
      assert.equal(key.group_name, '');
      assert.equal(key.auto_groups, '');
      assert.equal(key.default_model, '');
      assert.equal(key.allow_ips, '');
      assert.equal(key.cross_group_retry, false);
      assert.equal(key.allow_user_quota_query, true);
      assert.equal(key.model_limits_enabled, false);
      assert.equal(key.model_limits, '');
      assert.equal(row.user.quota, '5', '500000 token balance is not wallet funding');
      assert.equal(Number(row.receipt.default_key_id), Number(key.id));
      // 使用真实根gatewayEntities注册，而非fixture另补Entity，核对Repository与023物理约束。
      const metadata = db.dataSource.getMetadata('AccountCreationReceipt'), column = metadata.findColumnWithDatabaseName('default_key_id'), relation = metadata.findRelationWithPropertyPath('defaultKey');
      assert.equal(column.isNullable, true);
      assert.equal(column.type, 'bigint');
      assert.equal(relation.inverseEntityMetadata.tableName, 'api_keys');
      assert.equal(relation.isNullable, true);
      assert.equal(relation.onDelete, 'NO ACTION');
      const mapped = await db.dataSource.getRepository('AccountCreationReceipt').findOneBy({ id: row.receipt.id });
      assert.equal(mapped.default_key_id, Number(key.id));
      const physical = (await db.query("SELECT is_nullable,data_type FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='account_creation_receipts' AND column_name='default_key_id'")).rows[0];
      assert.deepEqual(physical, { is_nullable: 'YES', data_type: 'bigint' });
      const constraints = (await db.query("SELECT contype,pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid='account_creation_receipts'::regclass AND (contype='f' OR contype='u')")).rows;
      assert.ok(constraints.some(constraint => constraint.contype === 'u' && constraint.definition === 'UNIQUE (default_key_id)'));
      assert.ok(constraints.some(constraint => constraint.contype === 'f' && constraint.definition.includes('FOREIGN KEY (default_key_id) REFERENCES api_keys(id)')));
      assert.ok(!JSON.stringify(row.receipt).includes(bare));
      assert.equal((await db.query('SELECT count(*) FROM auth_sessions WHERE user_id=$1', [row.user.id])).rows[0].count, '0');
      const identity = await app.get(ApiKeysService).authenticate({ headers: { authorization: `Bearer sk-${bare}` }, ip: '127.0.0.1', socket: { remoteAddress: '127.0.0.1' } }, 'fixture-model');
      assert.equal(identity.user.id, Number(row.user.id));
      assert.equal(identity.group, 'default');
      const login = await request('/api/user/login', { username: 'default-owner', password }), session = login.body.data.access_token;
      const list = await request('/api/token/', undefined, session);
      assert.ok(!JSON.stringify(list.body).includes(bare));
      assert.ok(list.body.data.items[0].key.includes('*'));
      assert.equal((await request(`/api/token/${key.id}/key`, {}, session)).body.data.key, bare);
    });

    await suite.test('HTTP retry never creates a second key and repeated internal issuer preserves a deleted linked key', async () => {
      const row = await stored('default-owner'), input = { creationId: row.receipt.id, userId: Number(row.user.id), enabled: true, acceptLanguage: 'en' };
      assert.equal((await request('/api/user/register', { username: 'default-owner', password })).body.success, false);
      const ids = await Promise.all([1, 2].map(() => db.transaction(async client => { await billing.readAccountCreationPolicy(client, secrets); return tokenHelpers.issueDefaultRegistrationToken(db, client, secrets, input); })));
      assert.deepEqual(ids, [Number(row.keys[0].id), Number(row.keys[0].id)]);
      await db.query('UPDATE api_keys SET deleted_at=now() WHERE id=$1', [row.keys[0].id]);
      await assert.rejects(db.query('DELETE FROM api_keys WHERE id=$1', [row.keys[0].id]));
      assert.equal(await db.transaction(async client => { await billing.readAccountCreationPolicy(client, secrets); return tokenHelpers.issueDefaultRegistrationToken(db, client, secrets, input); }), Number(row.keys[0].id));
      assert.equal((await stored('default-owner')).keys.length, 1);
    });

    await suite.test('env off ignores auto preference; env on with unsupported auto fails before account creation', async () => {
      await configure({ DefaultUseAutoGroup: 'true' });
      process.env.GENERATE_DEFAULT_TOKEN = 'false';
      try { assert.equal((await request('/api/user/register', { username: 'token-off', password })).body.success, true); }
      finally { process.env.GENERATE_DEFAULT_TOKEN = 'true'; }
      assert.equal((await stored('token-off')).keys.length, 0);
      assert.equal((await stored('token-off')).receipt.default_key_id, null);
      assert.equal((await request('/api/user/register', { username: 'auto-blocked', password })).status, 501);
      assert.equal(await stored('auto-blocked'), undefined);
      await configure({});
    });

    await suite.test('administrator creation and non-password receipts never issue default credentials', async () => {
      assert.equal((await request('/api/user/', { username: 'admin-created', password }, rootToken)).body.success, true);
      const row = await stored('admin-created');
      assert.equal(row.keys.length, 0);
      assert.equal(row.receipt.default_key_id, null);
      await assert.rejects(db.transaction(async client => { await billing.readAccountCreationPolicy(client, secrets); return tokenHelpers.issueDefaultRegistrationToken(db, client, secrets, { creationId: row.receipt.id, userId: Number(row.user.id), enabled: true }); }));
    });

    await suite.test('CSPRNG, encryption, key storage and receipt-link failures roll back account and inviter money', async () => {
      for (const failure of ['rng', 'encrypt', 'insert', 'link']) {
        const before = (await db.query("SELECT aff_count,aff_quota,aff_history_quota FROM users WHERE username='default-root'")).rows[0];
        const originalEncrypt = secrets.encrypt;
        let rng;
        if (failure === 'rng') { rng = suite.mock.method(crypto, 'randomInt', () => { throw new Error('synthetic random failure'); }); syncBuiltinESMExports(); }
        if (failure === 'encrypt') secrets.encrypt = () => { throw new Error('synthetic encryption failure'); };
        if (failure === 'insert') { await db.query("CREATE FUNCTION refuse_default_key() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic secret-storage failure'; END $$"); await db.query('CREATE TRIGGER refuse_default_key BEFORE INSERT ON api_keys FOR EACH ROW EXECUTE FUNCTION refuse_default_key()'); }
        if (failure === 'link') { await db.query('CREATE FUNCTION refuse_default_link() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$'); await db.query('CREATE TRIGGER refuse_default_link BEFORE UPDATE OF default_key_id ON account_creation_receipts FOR EACH ROW EXECUTE FUNCTION refuse_default_link()'); }
        try {
          const response = await request('/api/user/register', { username: `fail-${failure}`, password, aff_code: 'default-join' });
          assert.equal(response.body.success, false);
          assert.ok(!JSON.stringify(response).includes('synthetic'));
        } finally {
          rng?.mock.restore(); syncBuiltinESMExports(); secrets.encrypt = originalEncrypt;
          if (failure === 'insert') { await db.query('DROP TRIGGER refuse_default_key ON api_keys'); await db.query('DROP FUNCTION refuse_default_key()'); }
          if (failure === 'link') { await db.query('DROP TRIGGER refuse_default_link ON account_creation_receipts'); await db.query('DROP FUNCTION refuse_default_link()'); }
        }
        assert.equal(await stored(`fail-${failure}`), undefined);
        assert.deepEqual((await db.query("SELECT aff_count,aff_quota,aff_history_quota FROM users WHERE username='default-root'")).rows[0], before);
      }
    });

    await suite.test('hash collisions retry without an aborted transaction and stop after a bounded number of candidates', async () => {
      // 仅合成测试固定随机数；实际生产仍使用不可注入的crypto.randomInt。
      const collision = '0'.repeat(48), root = (await db.query("SELECT id FROM users WHERE username='default-root'")).rows[0];
      await db.query('INSERT INTO api_keys(user_id,name,key_hash,key_ciphertext,created_time) VALUES($1,$2,$3,$4,0)', [root.id, 'synthetic collision', keyHash(`sk-${collision}`), secrets.encrypt(collision)]);
      let calls = 0;
      const partial = suite.mock.method(crypto, 'randomInt', () => ++calls <= 48 ? 0 : 1);
      syncBuiltinESMExports();
      try { assert.equal((await request('/api/user/register', { username: 'collision-retry', password })).body.success, true); }
      finally { partial.mock.restore(); syncBuiltinESMExports(); }
      assert.equal(calls, 96);
      assert.equal((await stored('collision-retry')).keys.length, 1);
      calls = 0;
      const repeated = suite.mock.method(crypto, 'randomInt', () => { calls++; return 0; });
      syncBuiltinESMExports();
      try { assert.equal((await request('/api/user/register', { username: 'collision-exhaust', password })).status, 409); }
      finally { repeated.mock.restore(); syncBuiltinESMExports(); }
      assert.equal(calls, 192);
      assert.equal(await stored('collision-exhaust'), undefined);
    });

    await suite.test('failure after key insert preserves verification code and retry issues exactly once', async () => {
      await configure({ EmailVerificationEnabled: 'true' });
      assert.equal((await request('/api/verification?email=default@example.test')).body.success, true);
      const code = captured.at(-1).html.match(/\b[a-f\d]{6}\b/u)[0], body = { username: 'late-default', password, email: 'default@example.test', verification_code: code, aff_code: 'default-join' };
      await db.query("CREATE FUNCTION refuse_default_verify() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.consumed_at IS NOT NULL THEN RAISE EXCEPTION 'synthetic post-key failure'; END IF; RETURN NEW; END $$");
      await db.query('CREATE TRIGGER refuse_default_verify BEFORE UPDATE ON account_verifications FOR EACH ROW EXECUTE FUNCTION refuse_default_verify()');
      try { assert.equal((await request('/api/user/register', body)).body.success, false); }
      finally { await db.query('DROP TRIGGER refuse_default_verify ON account_verifications'); await db.query('DROP FUNCTION refuse_default_verify()'); }
      assert.equal(await stored('late-default'), undefined);
      assert.equal((await db.query("SELECT consumed_at FROM account_verifications WHERE email='default@example.test'")).rows[0].consumed_at, null);
      assert.equal((await request('/api/user/register', body)).body.success, true);
      const row = await stored('late-default');
      assert.equal(row.keys.length, 1);
      assert.equal(Number(row.receipt.default_key_id), Number(row.keys[0].id));
      await configure({});
    });

    await suite.test('issuer requires a real active gateway transaction and a matching receipt owner', async () => {
      const row = await stored('late-default'), input = { creationId: row.receipt.id, userId: Number(row.user.id), enabled: true };
      await assert.rejects(tokenHelpers.issueDefaultRegistrationToken(db, { manager: db.dataSource.manager, query: db.query.bind(db) }, secrets, input));
      const other = await stored('admin-created');
      await assert.rejects(db.transaction(async client => { await billing.readAccountCreationPolicy(client, secrets); return tokenHelpers.issueDefaultRegistrationToken(db, client, secrets, { ...input, userId: Number(other.user.id) }); }));
    });
  } finally {
    await app?.close();
    process.env.DATABASE_URL = original;
    await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
    await admin.end();
  }
});
