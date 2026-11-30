import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Pool } from 'pg';

// compiledRoot 使用独立编译目录，不影响其他 agent 的 dist 或测试 schema。
const compiledRoot = process.env.KEYS_TEST_DIST ?? '../../dist';
const { ApiKeysModule } = await import(`${compiledRoot}/modules/api-keys/api-keys.module.js`);
const { AuthModule } = await import(`${compiledRoot}/modules/auth/auth.module.js`);
const { CommonModule } = await import(`${compiledRoot}/common/common.module.js`);
class KeysTestModule {}
Module({ imports: [AuthModule, CommonModule, ApiKeysModule] })(KeysTestModule);

/** 普通前端 PUT 不携带 status 时，解析层不得隐式重新启用令牌。 */
test('policy parser keeps omitted update status unspecified', async () => {
  const { keyPolicy } = await import(`${compiledRoot}/modules/api-keys/api-keys.input.js`);
  assert.equal(keyPolicy({ name: 'disabled key update' }, true).status, undefined);
  assert.equal(keyPolicy({ name: 'new key' }).status, 1);
});

/** 用真实 PostgreSQL 和 HTTP 验证令牌管理、所有权和模型鉴权。 */
test('API key management and relay authentication are isolated by owner and credential type', async (suite) => {
  assert.ok(process.env.DATABASE_URL, 'Explicit test DATABASE_URL is required');
  const sourceURL = process.env.DATABASE_URL;
  const admin = new Pool({ connectionString: sourceURL });
  const schema = `keys_test_${randomUUID().replaceAll('-', '')}`;
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const scopedURL = new URL(sourceURL);
  scopedURL.searchParams.set('options', `-c search_path=${schema}`);
  process.env.DATABASE_URL = scopedURL.href;
  process.env.PUBLIC_ORIGIN = 'http://127.0.0.1:5173';
  let app;
  try {
    app = await NestFactory.create(KeysTestModule, { logger: false });
    await app.listen(0, '127.0.0.1');
    const { DatabaseService } = await import(`${compiledRoot}/infrastructure/database/database.service.js`);
    const { AuthService } = await import(`${compiledRoot}/modules/auth/auth.service.js`);
    const database = app.get(DatabaseService);
    const auth = app.get(AuthService);
    const address = app.getHttpServer().address();
    const base = `http://127.0.0.1:${address.port}`;
    const password = 'API key integration passphrase 2026!';
    /** 真实发出 JSON HTTP 请求；密钥仅保存在测试内存中。 */
    const request = async (path, { method = 'GET', body, token } = {}) => {
      const response = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', Origin: process.env.PUBLIC_ORIGIN, ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: response.status, body: await response.json() };
    };
    assert.equal((await request('/api/setup', { method: 'POST', body: { username: 'root', password, confirmPassword: password } })).status, 200);
    const root = (await request('/api/user/login', { method: 'POST', body: { username: 'root', password } })).body.data;
    const second = (await database.query('INSERT INTO users(username,password_hash) VALUES($1,$2) RETURNING id', ['consumer', await auth.hashPassword(password)])).rows[0];
    const consumer = (await request('/api/user/login', { method: 'POST', body: { username: 'consumer', password } })).body.data;
    const form = { name: 'fixture owner key', remain_quota: 5000, expired_time: -1, unlimited_quota: false, group: 'default', auto_groups: [], cross_group_retry: false, default_model: '', model_limits_enabled: true, model_limits: 'model-alpha,model-beta', allow_ips: '', allow_user_quota_query: false };
    let keyId, rawKey, secondKey, keys;
    await suite.test('OpenAPI documents session auth strict forms masked reads and bare reveals', () => {
      const document = SwaggerModule.createDocument(app, new DocumentBuilder().addBearerAuth({ type: 'http', scheme: 'bearer' }, 'session').build());
      assert.deepEqual(document.paths['/api/token'].post.security, [{ session: [] }]);
      assert.equal(document.paths['/api/token'].post.requestBody.content['application/json'].schema.additionalProperties, false);
      assert.equal(document.paths['/api/token/{id}/key'].post.responses['200'].content['application/json'].schema.properties.data.properties.key.pattern, '^(?:[A-Za-z0-9_-]{43}|[A-Za-z0-9]{48})$');
    });
    await suite.test('full frontend form creates a masked key and preserves owner quota', async () => {
      // ownerQuota来自创建前真实钱包，初始Root额度不属于Key创建的业务断言。
      const ownerQuota = (await database.query('SELECT quota FROM users WHERE id=$1', [root.user.id])).rows[0].quota;
      const result = await request('/api/token/', { method: 'POST', token: root.access_token, body: form });
      assert.equal(result.status, 200);
      assert.equal(result.body.success, true);
      keyId = result.body.data.id;
      assert.equal(typeof keyId, 'number');
      assert.ok(result.body.data.key.includes('*'));
      assert.equal(result.body.data.auto_groups, null);
      assert.equal(result.body.data.cross_group_retry, false);
      assert.equal(result.body.data.default_model, '');
      assert.equal(result.body.data.allow_user_quota_query, false);
      assert.equal(result.body.data.used_quota, 0);
      assert.equal((await database.query('SELECT quota FROM users WHERE id=$1', [root.user.id])).rows[0].quota, ownerQuota);
    });
    assert.ok(keyId, 'Creation must succeed before lifecycle checks');
    const { ApiKeysService } = await import(`${compiledRoot}/modules/api-keys/api-keys.service.js`);
    keys = app.get(ApiKeysService);
    /** 将已签发密钥传入真实鉴权服务，不替换数据库或用户验证。 */
    const authenticate = (credential, model = 'model-alpha') => keys.authenticate({ headers: { authorization: `Bearer ${credential}` } }, model);
    await suite.test('GET stays masked and explicit owner reveal returns a bare high entropy key', async () => {
      const result = await request(`/api/token/${keyId}/key`, { method: 'POST', token: root.access_token });
      assert.equal(result.status, 200);
      rawKey = result.body.data.key;
      assert.match(rawKey, /^[A-Za-z0-9_-]{43}$/u);
      const listed = await request('/api/token/?p=1&size=10', { token: root.access_token });
      assert.equal(listed.body.data.total, 1);
      assert.equal(listed.body.data.page_size, 10);
      assert.ok(!JSON.stringify(listed.body).includes(rawKey));
      const stored = (await database.query('SELECT * FROM api_keys WHERE id=$1', [keyId])).rows[0];
      assert.match(stored.key_hash, /^[a-f0-9]{64}$/u);
      assert.ok(!stored.key_ciphertext.includes(rawKey));
    });
    await suite.test('relay accepts only sk-prefixed API keys and returns a safe user whitelist', async () => {
      const identity = await authenticate(`sk-${rawKey}`);
      assert.equal(identity.user.id, root.user.id);
      assert.equal(identity.keyId, keyId);
      assert.equal(identity.group, 'default');
      assert.ok(!JSON.stringify(identity).includes('password_hash'));
      for (const credential of [rawKey, root.access_token, 'sk-bad']) await assert.rejects(() => authenticate(credential), (error) => error.getStatus() === 401);
      assert.equal((await request('/api/token/', { token: `sk-${rawKey}` })).status, 401);
      await assert.rejects(() => authenticate(`sk-${rawKey}`, 'unlisted-model'), (error) => error.getStatus() === 403);
    });
    await suite.test('internal model listing exposes restrictions and enabled channel models only', async () => {
      const identity = await authenticate(`sk-${rawKey}`, '');
      assert.deepEqual(identity.allowedModels, ['model-alpha', 'model-beta']);
      // 显式Go价格使fixture符合项目选择器合同，不把无价格渠道模型冒充可计费模型。
      const { GO_OPTIONS_LOCK, writeGoOptions } = await import(`${compiledRoot}/infrastructure/settings/go-options.js`);
      const { SecretsService } = await import(`${compiledRoot}/common/secrets.service.js`);
      await database.transaction(async client => {
        await client.query('SELECT pg_advisory_xact_lock($1)', [GO_OPTIONS_LOCK]);
        await writeGoOptions(client, app.get(SecretsService), { ModelPrice: JSON.stringify({ 'model-alpha': 0.1, 'model-beta': 0.2 }) });
      });
      await database.query("INSERT INTO channels(name,key_ciphertext,base_url,models,status) VALUES($1,$2,$3,$4,1),($5,$2,$3,$6,0)", ['enabled fixture', 'encrypted test fixture', 'http://127.0.0.1:1/v1', ['model-beta', 'model-alpha'], 'disabled fixture', ['hidden-model']]);
      const response = await request('/api/token/policy-models?group=default', { token: root.access_token });
      assert.equal(response.status, 200);
      assert.deepEqual(response.body.data, ['model-alpha', 'model-beta']);
    });
    await suite.test('all read mutation reveal and batch routes enforce ownership even for root', async () => {
      secondKey = (await request('/api/token', { method: 'POST', token: consumer.access_token, body: { ...form, name: 'consumer key' } })).body.data.id;
      for (const [method, path, body] of [ ['GET', `/api/token/${secondKey}`], ['POST', `/api/token/${secondKey}/key`], ['DELETE', `/api/token/${secondKey}`], ['PUT', '/api/token?status_only=true', { id: secondKey, status: 2 }], ['POST', '/api/token/batch/keys', { ids: [keyId, secondKey] }], ['POST', '/api/token/batch', { ids: [keyId, secondKey] }] ]) assert.equal((await request(path, { method, body, token: root.access_token })).status, 404);
      assert.equal((await request(`/api/token/${keyId}`, { token: consumer.access_token })).status, 404);
      assert.equal((await request(`/api/token/${keyId}`, { token: root.access_token })).status, 200);
    });
    await suite.test('status expiry user disable and exact model limits are enforced immediately', async () => {
      assert.equal((await request('/api/token?status_only=true', { method: 'PUT', token: root.access_token, body: { id: keyId, status: 2 } })).status, 200);
      await assert.rejects(() => authenticate(`sk-${rawKey}`), (error) => error.getStatus() === 401);
      const updatedDisabled = await request('/api/token', { method: 'PUT', token: root.access_token, body: { ...form, id: keyId } });
      assert.equal(updatedDisabled.body.data.status, 2);
      await assert.rejects(() => authenticate(`sk-${rawKey}`), (error) => error.getStatus() === 401);
      await request('/api/token?status_only=true', { method: 'PUT', token: root.access_token, body: { id: keyId, status: 1 } });
      await database.query('UPDATE api_keys SET expired_time=$1 WHERE id=$2', [Math.floor(Date.now() / 1000) - 1, keyId]);
      await assert.rejects(() => authenticate(`sk-${rawKey}`), (error) => error.getStatus() === 401);
      await database.query('UPDATE api_keys SET expired_time=-1,status=1 WHERE id=$1', [keyId]);
      await database.query('UPDATE users SET status=2 WHERE id=$1', [root.user.id]);
      await assert.rejects(() => authenticate(`sk-${rawKey}`), (error) => error.getStatus() === 403);
      await database.query('UPDATE users SET status=1 WHERE id=$1', [root.user.id]);
      await assert.rejects(() => authenticate(`sk-${rawKey}`, 'model-alpha-extra'), (error) => error.getStatus() === 403);
    });
    await suite.test('strict inputs reject mass assignment unsafe values and unsupported security policies', async () => {
      for (const field of [{ used_quota: 2 }, { user_id: Number(second.id) }, { key_hash: 'override' }, { remain_quota: Number.MAX_SAFE_INTEGER + 1 }, { remain_quota: -1 }, { unlimited_quota: 'false' }, { name: 'x'.repeat(257) }, { model_limits_enabled: 'true' }]) assert.equal((await request('/api/token', { method: 'POST', token: root.access_token, body: { ...form, ...field } })).status, 400);
      for (const field of [{ group: 'auto' }, { auto_groups: ['default'] }, { cross_group_retry: true }, { allow_user_quota_query: true }]) assert.equal((await request('/api/token', { method: 'POST', token: root.access_token, body: { ...form, ...field } })).status, 501);
      assert.equal((await request('/api/token?status_only=true', { method: 'PUT', token: root.access_token, body: { id: keyId, status: 3 } })).status, 400);
      assert.equal((await request('/api/token?status_only=true', { method: 'PUT', token: root.access_token, body: { id: keyId, status: 2, used_quota: 999 } })).status, 400);
    });
    await suite.test('update keeps accounting immutable while search pagination and batches match the UI', async () => {
      await database.query('UPDATE api_keys SET used_quota=123,accessed_time=123456 WHERE id=$1', [keyId]);
      const updated = await request('/api/token', { method: 'PUT', token: root.access_token, body: { ...form, id: keyId, name: 'renamed', remain_quota: 2500 } });
      assert.equal(updated.status, 200);
      assert.equal(updated.body.data.used_quota, 123);
      assert.equal(updated.body.data.accessed_time, 123456);
      const searched = await request(`/api/token/search?keyword=renamed&token=${rawKey.slice(-10)}&p=1&size=1`, { token: root.access_token });
      assert.equal(searched.body.data.total, 1);
      assert.equal(searched.body.data.items[0].id, keyId);
      const revealed = await request('/api/token/batch/keys', { method: 'POST', token: root.access_token, body: { ids: [keyId] } });
      assert.equal(revealed.body.data.keys[keyId], rawKey);
      assert.deepEqual((await request('/api/token/auto-groups', { token: root.access_token })).body.data, { groups: ['default'], max_count: 1 });
    });
    await suite.test('concurrent creation cannot exceed the per-user key limit', async () => {
      await database.query("INSERT INTO api_keys(user_id,name,key_hash,key_ciphertext,created_time) SELECT $1,'limit-fixture',lpad(n::text,64,'0'),'test-only-not-a-secret',0 FROM generate_series(1,998) n", [root.user.id]);
      // 当前本人原有 1 项，加 998 项后只剩 1 个名额；并发创建必须串行计数。
      const results = await Promise.all([1, 2].map(() => request('/api/token', { method: 'POST', token: root.access_token, body: { ...form, name: 'limit contender' } })));
      assert.deepEqual(results.map((result) => result.status).sort(), [200, 409]);
      await database.query("DELETE FROM api_keys WHERE user_id=$1 AND name IN ('limit-fixture','limit contender')", [root.user.id]);
    });
    await suite.test('delete revokes the key immediately and batch delete returns a number', async () => {
      const removed = await request('/api/token/batch', { method: 'POST', token: root.access_token, body: { ids: [keyId] } });
      assert.equal(removed.status, 200);
      assert.equal(removed.body.data, 1);
      await assert.rejects(() => authenticate(`sk-${rawKey}`), (error) => error.getStatus() === 401);
      assert.equal((await request(`/api/token/${secondKey}`, { method: 'DELETE', token: consumer.access_token })).status, 200);
    });
  } finally {
    await app?.close();
    await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
    await admin.end();
    process.env.DATABASE_URL = sourceURL;
  }
});
