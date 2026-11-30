import 'reflect-metadata';
import assert from 'node:assert/strict';
import { argon2Sync, randomBytes, randomUUID, scryptSync } from 'node:crypto';
import test from 'node:test';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Pool } from 'pg';

// compiledRoot 保持本轮身份测试构建隔离，不覆盖并行观测任务的产物。
const compiledRoot = process.env.IDENTITY_TEST_DIST ?? '../../dist';
const { AuthModule } = await import(`${compiledRoot}/modules/auth/auth.module.js`);
const { UsersModule } = await import(`${compiledRoot}/modules/users/users.module.js`);
const { ApiKeysModule } = await import(`${compiledRoot}/modules/api-keys/api-keys.module.js`);
class IdentityTestModule {}
Module({ imports: [AuthModule, UsersModule, ApiKeysModule] })(IdentityTestModule);

/** 生成与 Go common/account_password.go 完全相同参数的合成 PHC，不使用源数据库口令。 */
function goPassword(password) {
  const salt = Buffer.from('0123456789abcdef');
  const tag = argon2Sync('argon2id', { message: Buffer.from(password), nonce: salt, memory: 19456, passes: 2, parallelism: 1, tagLength: 32 });
  return `$argon2id$v=19$m=19456,t=2,p=1$${salt.toString('base64').replaceAll('=', '')}$${tag.toString('base64').replaceAll('=', '')}`;
}

/** 独立 schema 验证 Go 身份导入兼容，不复制源用户的会话/实际凭证。 */
test('Go identity parity preserves passwords keys settings and soft deletion', async (suite) => {
  const sourceURL = process.env.DATABASE_URL;
  assert.ok(sourceURL);
  const admin = new Pool({ connectionString: sourceURL });
  const schema = `identity_test_${randomUUID().replaceAll('-', '')}`;
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const scoped = new URL(sourceURL); scoped.searchParams.set('options', `-c search_path=${schema}`);
  process.env.DATABASE_URL = scoped.href;
  process.env.PUBLIC_ORIGIN = 'http://127.0.0.1:5173';
  let app;
  try {
    app = await NestFactory.create(IdentityTestModule, { logger: false });
    await app.listen(0, '127.0.0.1');
    const { DatabaseService } = await import(`${compiledRoot}/infrastructure/database/database.service.js`);
    const { AuthService } = await import(`${compiledRoot}/modules/auth/auth.service.js`);
    const { ApiKeysService } = await import(`${compiledRoot}/modules/api-keys/api-keys.service.js`);
    const { SecretsService, keyHash } = await import(`${compiledRoot}/common/secrets.service.js`);
    const { UserEntity, ApiKeyEntity } = await import(`${compiledRoot}/infrastructure/database/entities/index.js`);
    const db = app.get(DatabaseService); const auth = app.get(AuthService); const keys = app.get(ApiKeysService); const secrets = app.get(SecretsService);
    // 完整来源fixture也必须带实际组倍率；拥有组名本身不绕过Go组策略。
    const { writeGoOptions } = await import(`${compiledRoot}/infrastructure/settings/go-options.js`);
    await db.transaction((client) => writeGoOptions(client, secrets, { GroupRatio: JSON.stringify({ default: 1, vip: 1, 'aiflow-seed-lite-test': 1 }) }));
    const base = await app.getUrl();
    const password = 'source fixture 口令 with whitespace ';
    const hash = goPassword(password);
    const root = (await db.query("INSERT INTO users(username,password_hash,role) VALUES('imported-root',$1,100) RETURNING id", [hash])).rows[0];
    const consumer = (await db.query("INSERT INTO users(username,password_hash,group_name) VALUES('imported-consumer',$1,'aiflow-seed-lite-test') RETURNING id", ['scrypt$131072$8$1$00112233445566778899aabbccddeeff$' + scryptSync('Existing scrypt fixture 2026!', '00112233445566778899aabbccddeeff', 64, { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 }).toString('hex')])).rows[0];
    /** 只发送内存 fixture 凭证并返回响应，不打印密码、Cookie 或 Key。 */
    const request = async (path, { method = 'GET', body, token } = {}) => {
      const response = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', Origin: process.env.PUBLIC_ORIGIN, ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: response.status, body: await response.json() };
    };
    let rootBundle, consumerBundle, keyId, raw;
    await suite.test('Argon2id source account logs in without resetting the hash', async () => {
      const response = await request('/api/user/login', { method: 'POST', body: { username: 'imported-root', password } });
      assert.equal(response.status, 200);
      rootBundle = response.body.data;
      assert.equal((await db.query('SELECT password_hash FROM users WHERE id=$1', [root.id])).rows[0].password_hash, hash);
      assert.equal((await request('/api/user/login', { method: 'POST', body: { username: 'imported-root', password: password.trim() } })).status, 401);
      consumerBundle = (await request('/api/user/login', { method: 'POST', body: { username: 'imported-consumer', password: 'Existing scrypt fixture 2026!' } })).body.data;
      assert.ok(consumerBundle.access_token);
    });
    assert.ok(rootBundle, 'Source hash login must work before identity lifecycle checks');
    await suite.test('preferences persist and merge without replacing imported settings or accepting privilege fields', async () => {
      await db.query('UPDATE users SET setting=$1 WHERE id=$2', [JSON.stringify({ language: 'en', billing_preference: 'wallet_only', webhook_secret: 'private fixture transport secret' }), consumer.id]);
      const response = await request('/api/user/self', { method: 'PUT', token: consumerBundle.access_token, body: { language: 'zhCN' } });
      assert.equal(response.status, 200);
      assert.equal((await request('/api/user/self', { method: 'PUT', token: consumerBundle.access_token, body: { sidebar_modules: '{"personal":{"security":false}}' } })).status, 200);
      const self = await request('/api/user/self', { token: consumerBundle.access_token });
      assert.equal(JSON.parse(self.body.data.setting).language, 'zhCN');
      assert.equal(self.body.data.sidebar_modules, '{"personal":{"security":false}}');
      assert.equal(self.body.data.permissions.sidebar_settings, true);
      assert.ok(!JSON.stringify(self.body).includes('private fixture transport secret'));
      const persisted = JSON.parse((await db.query('SELECT setting FROM users WHERE id=$1', [consumer.id])).rows[0].setting);
      assert.equal(persisted.billing_preference, 'wallet_only');
      assert.equal(persisted.webhook_secret, 'private fixture transport secret');
      assert.equal((await request('/api/user/self', { method: 'PUT', token: consumerBundle.access_token, body: { language: 'ja', role: 100, quota: 999 } })).status, 400);
      assert.equal((await request('/api/user/self', { method: 'PUT', token: consumerBundle.access_token, body: { language: 12 } })).status, 400);
    });
    await suite.test('root profile edits retain an imported explicit user group', async () => {
      // Go更新表单需username且成功无data；显式原group不应推进版本或丢失导入分组。
      const beforeVersion = (await db.query('SELECT auth_version FROM users WHERE id=$1', [consumer.id])).rows[0].auth_version;
      const response = await request('/api/user', { method: 'PUT', token: rootBundle.access_token, body: { id: Number(consumer.id), username: 'imported-consumer', group: 'aiflow-seed-lite-test', display_name: 'Source profile edit' } });
      assert.equal(response.status, 200); assert.deepEqual(response.body, { success: true, message: '' });
      const persisted = (await db.query('SELECT group_name,display_name,auth_version FROM users WHERE id=$1', [consumer.id])).rows[0];
      assert.equal(persisted.group_name, 'aiflow-seed-lite-test'); assert.equal(persisted.display_name, 'Source profile edit'); assert.equal(persisted.auth_version, beforeVersion);
    });
    await suite.test('48-character source key works for its explicit group and keeps source metadata masked', async () => {
      raw = randomBytes(24).toString('hex'); assert.equal(raw.length, 48);
      keyId = Number((await db.query("INSERT INTO api_keys(user_id,name,key_hash,key_ciphertext,created_time,group_name,default_model,allow_user_quota_query,remain_quota) VALUES($1,'imported key',$2,$3,123,'aiflow-seed-lite-test','source-default-model',true,500000) RETURNING id", [consumer.id, keyHash(`sk-${raw}`), secrets.encrypt(raw)])).rows[0].id);
      const identity = await keys.authenticate({ headers: { authorization: `Bearer sk-${raw}` } }, 'source-default-model');
      await assert.rejects(() => keys.authenticate({ headers: { authorization: `Bearer sk-${raw}` } }, 'explicit-model'), error => error.getStatus() === 403);
      assert.equal(identity.group, 'aiflow-seed-lite-test');
      assert.equal(identity.user.id, Number(consumer.id));
      const listed = await request(`/api/token/${keyId}`, { token: consumerBundle.access_token });
      assert.equal(listed.body.data.key, `${raw.slice(0,4)}**********${raw.slice(-4)}`);
      assert.equal(listed.body.data.default_model, 'source-default-model');
      assert.equal(listed.body.data.allow_user_quota_query, true);
      assert.ok(!JSON.stringify(listed.body).includes(raw));
      const revealed = await request(`/api/token/${keyId}/key`, { method: 'POST', token: consumerBundle.access_token });
      assert.equal(revealed.body.data.key, raw);
      // 显式重填pin按Go重新校验；本导入fixture没有该模型启用渠道/价格，应业务失败而非放宽。
      const revalidated = await request('/api/token', { method: 'PUT', token: consumerBundle.access_token, body: { id: keyId, name: 'renamed import', group: 'aiflow-seed-lite-test', default_model: 'source-default-model', allow_user_quota_query: true } });
      assert.equal(revalidated.status, 200);
      assert.equal(revalidated.body.success, false);
      // 纯改名遗漏pin时保留导入值，不要求重建来源渠道。
      const renamed = await request('/api/token', { method: 'PUT', token: consumerBundle.access_token, body: { id: keyId, name: 'renamed import', group: 'aiflow-seed-lite-test', allow_user_quota_query: true } });
      assert.equal(renamed.status, 200);
      assert.equal(renamed.body.data.default_model, 'source-default-model');
      assert.equal(renamed.body.data.allow_user_quota_query, true);
      assert.equal((await request('/api/user/self', { token: `sk-${raw}` })).status, 401);
    });
    await suite.test('Repository and raw authentication exclude soft-deleted users and keys', async () => {
      await db.query('UPDATE api_keys SET deleted_at=now() WHERE id=$1', [keyId]);
      assert.equal(await db.repository(ApiKeyEntity).findOneBy({ id: keyId }), null);
      assert.equal((await request(`/api/token/${keyId}/key`, { method: 'POST', token: consumerBundle.access_token })).status, 404);
      await assert.rejects(() => keys.authenticate({ headers: { authorization: `Bearer sk-${raw}` } }, 'explicit-model'), (error) => error.getStatus() === 401);
      await db.query('UPDATE api_keys SET deleted_at=NULL WHERE id=$1', [keyId]);
      await db.query('UPDATE users SET deleted_at=now() WHERE id=$1', [consumer.id]);
      assert.equal(await db.repository(UserEntity).findOneBy({ id: Number(consumer.id) }), null);
      assert.equal((await request('/api/user/self', { token: consumerBundle.access_token })).status, 401);
      await assert.rejects(() => keys.authenticate({ headers: { authorization: `Bearer sk-${raw}` } }, 'explicit-model'), (error) => error.getStatus() === 401);
      assert.equal((await request('/api/user/login', { method: 'POST', body: { username: 'imported-consumer', password: 'Existing scrypt fixture 2026!' } })).status, 401);
    });
  } finally {
    await app?.close(); await admin.query(`DROP SCHEMA "${schema}" CASCADE`); await admin.end(); process.env.DATABASE_URL = sourceURL;
  }
});
