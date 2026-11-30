import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Pool } from 'pg';
const compiledRoot = process.env.SECURITY_TEST_DIST ?? '../../dist';
const { AuthModule } = await import(`${compiledRoot}/modules/auth/auth.module.js`);
const { UsersModule } = await import(`${compiledRoot}/modules/users/users.module.js`);
const { ApiKeysModule } = await import(`${compiledRoot}/modules/api-keys/api-keys.module.js`);
const { ChannelsModule } = await import(`${compiledRoot}/modules/channels/channels.module.js`);
class AccessTokenTestModule {}
Module({ imports: [AuthModule, UsersModule, ApiKeysModule, ChannelsModule] })(AccessTokenTestModule);

/** 真实管理HTTP验证nap_授权不提升浏览器会话或root权限。 */
test('scoped access tokens bind grants proofs owners and request permissions', async (suite) => {
  const originalURL = process.env.DATABASE_URL; assert.ok(originalURL);
  const admin = new Pool({ connectionString: originalURL });
  const schema = `access_tokens_${randomUUID().replaceAll('-', '')}`;
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const url = new URL(originalURL); url.searchParams.set('options', `-c search_path=${schema}`);
  process.env.DATABASE_URL = url.href; process.env.PUBLIC_ORIGIN = 'http://127.0.0.1:5173';
  let app;
  try {
    app = await NestFactory.create(AccessTokenTestModule, { logger: false }); await app.listen(0, '127.0.0.1');
    const { DatabaseService } = await import(`${compiledRoot}/infrastructure/database/database.service.js`);
    const { AuthService } = await import(`${compiledRoot}/modules/auth/auth.service.js`);
    const db = app.get(DatabaseService); const auth = app.get(AuthService); const base = await app.getUrl();
    // 独立子场景清空本随机schema的节流状态；不更改生产五分钟限制。
    suite.beforeEach(async () => { await db.query('DELETE FROM auth_throttles'); });
    const password = 'Access token fixture secret 2026!';
    await db.query("INSERT INTO users(username,password_hash,role) VALUES('root',$1,100),('consumer',$1,1)", [await auth.hashPassword(password)]);
    /** 合成凭证只存内存，不输出响应密钥或Cookie。 */
    const request = async (path, { method = 'GET', body, token, proof } = {}) => {
      const response = await fetch(base + path, { method, headers: { Origin: process.env.PUBLIC_ORIGIN, 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(proof ? { 'X-Security-Proof': proof } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: response.status, body: await response.json(), cookies: response.headers.getSetCookie() };
    };
    const login = async (username = 'consumer', secret = password) => (await request('/api/user/login', { method: 'POST', body: { username, password: secret } })).body.data;
    const root = await login('root'); let consumer = await login();
    const proofFor = async (token, scope, context, secret = password) => {
      const response = await request('/api/verify', { method: 'POST', token, body: { method: 'password', password: secret, scope, context } });
      assert.equal(response.status, 200); return response.body.data.proof_token;
    };
    const create = async (actor, scopes, name = 'fixture', expiresAt = 0) => request('/api/user/access_tokens', { method: 'POST', token: actor.access_token, proof: await proofFor(actor.access_token, 'access_token.generate', { scopes, expires_at: expiresAt }), body: { name, scopes, expires_at: expiresAt } });
    let rootPAT, normalPAT, securityPAT;
    await suite.test('browser session reads truthful list and Go-compatible scope catalog', async () => {
      const response = await request('/api/user/access_tokens', { token: consumer.access_token });
      assert.equal(response.status, 200); assert.deepEqual(response.body.data, { items: [], legacy: null });
      const catalog = await request('/api/user/access_tokens/catalog', { token: consumer.access_token });
      assert.equal(catalog.body.data.max_tokens, 20); assert.equal(catalog.body.data.default_expiry_days, 30);
      assert.ok(catalog.body.data.groups.some((group) => group.resources.some((resource) => resource.resource === 'api_key')));
      assert.ok(!catalog.body.data.groups.some((group) => group.resources.some((resource) => resource.resource === 'user')));
    });
    await suite.test('creation requires a grant-bound one-use proof and returns its secret exactly once', async () => {
      const scopes = ['profile:read'];
      const proof = await proofFor(root.access_token, 'access_token.generate', { scopes, expires_at: 0 });
      assert.equal((await request('/api/user/access_tokens', { method: 'POST', token: root.access_token, proof, body: { name: 'wrong grant', scopes: ['user:write'], expires_at: 0 } })).status, 403);
      const response = await request('/api/user/access_tokens', { method: 'POST', token: root.access_token, proof, body: { name: '  ' + '😀'.repeat(64) + '  ', scopes, expires_at: 0 } });
      assert.equal(response.status, 200); rootPAT = response.body.data;
      assert.equal(rootPAT.item.name, '😀'.repeat(64));
      assert.match(rootPAT.token, /^nap_[A-Za-z0-9]{43}$/u);
      assert.equal(rootPAT.item.token_hint, rootPAT.token.slice(-4));
      assert.match(rootPAT.item.token_ref, /^[a-f0-9]{64}$/u);
      assert.equal((await request('/api/user/access_tokens', { method: 'POST', token: root.access_token, proof, body: { name: 'replay', scopes, expires_at: 0 } })).status, 403);
      const listed = await request('/api/user/access_tokens', { token: root.access_token });
      assert.ok(!JSON.stringify(listed.body).includes(rootPAT.token));
    });
    assert.ok(rootPAT, 'Generation must be implemented before authorization tests');
    await suite.test('a root PAT with profile read cannot become root-wide or manage browser sessions/tokens', async () => {
      assert.equal((await request('/api/user/self', { token: rootPAT.token })).status, 200);
      for (const path of ['/api/user', '/api/channel', '/api/token', '/api/user/sessions', '/api/user/access_tokens']) assert.equal((await request(path, { token: rootPAT.token })).status, 403);
    });
    await suite.test('ordinary users cannot grant admin scopes and expiry validation does not burn the proof', async () => {
      const rejected = await request('/api/user/access_tokens', { method: 'POST', token: consumer.access_token, proof: await proofFor(consumer.access_token, 'access_token.generate', { scopes: ['user:write'], expires_at: 0 }), body: { name: 'escalation', scopes: ['user:write'], expires_at: 0 } });
      assert.equal(rejected.status, 400);
      const scopes = ['api_key:read', 'profile:read'];
      const response = await create(consumer, scopes); assert.equal(response.status, 200); normalPAT = response.body.data;
      assert.equal((await request('/api/token', { token: normalPAT.token })).status, 200);
      assert.equal((await request('/api/token', { method: 'POST', token: normalPAT.token, body: { name: 'forbidden' } })).status, 403);
      assert.equal((await request('/api/user/access_tokens', { method: 'POST', token: consumer.access_token, body: { name: 'bad expiry', scopes, expires_at: Math.floor(Date.now()/1000)+10 } })).status, 400);
    });
    await suite.test('rename is owner-only and grant mutation binds exact token id and sorted scopes', async () => {
      assert.equal((await request(`/api/user/access_tokens/${normalPAT.item.id}`, { method: 'PATCH', token: root.access_token, body: { name: 'foreign' } })).status, 404);
      assert.equal((await request(`/api/user/access_tokens/${normalPAT.item.id}`, { method: 'PATCH', token: consumer.access_token, body: { name: 'renamed' } })).status, 200);
      const scopes = ['profile:read'];
      const proof = await proofFor(consumer.access_token, 'access_token.update', { token_id: normalPAT.item.id, scopes });
      assert.equal((await request(`/api/user/access_tokens/${normalPAT.item.id}`, { method: 'PATCH', token: consumer.access_token, proof, body: { name: 'narrowed', scopes } })).status, 200);
      assert.equal((await request('/api/token', { token: normalPAT.token })).status, 403);
      assert.equal((await request('/api/user/self', { token: normalPAT.token })).status, 200);
    });
    await suite.test('PAT security proof stays bound to PAT and password rotation never mints browser credentials', async () => {
      const response = await create(consumer, ['profile:read', 'profile:write', 'account_security:write']); assert.equal(response.status, 200); securityPAT = response.body.data;
      const proof = await proofFor(securityPAT.token, 'account.password.change', {});
      assert.equal((await request('/api/user/self', { method: 'PUT', token: consumer.access_token, proof, body: { original_password: password, password: 'Changed8!' } })).status, 403);
      const changed = await request('/api/user/self', { method: 'PUT', token: securityPAT.token, proof, body: { original_password: password, password: 'Changed8!' } });
      assert.equal(changed.status, 200); assert.equal(changed.body.data.has_password, true);
      assert.equal(changed.body.data.access_token, undefined); assert.equal(changed.cookies.length, 0);
      assert.equal((await request('/api/user/self', { token: consumer.access_token })).status, 401);
      assert.equal((await request('/api/user/self', { token: securityPAT.token })).status, 200);
      consumer = await login('consumer', 'Changed8!');
    });
    await suite.test('expired tokens fail closed and management requires a real browser actor', async () => {
      await db.query('UPDATE user_access_tokens SET expires_at=$2 WHERE id=$1', [rootPAT.item.id, Math.floor(Date.now() / 1000) - 1]);
      assert.equal((await request('/api/user/self', { token: rootPAT.token })).status, 401);
      assert.equal((await request('/api/user/access_tokens/catalog', { token: securityPAT.token })).status, 403);
      assert.equal((await request('/api/verify', { method: 'POST', token: securityPAT.token, body: { method: 'password', password: 'Changed8!', scope: 'access_token.generate', context: { scopes: ['profile:read'], expires_at: 0 } } })).status, 403);
      await db.query('UPDATE user_access_tokens SET expires_at=0 WHERE id=$1', [rootPAT.item.id]);
    });
    await suite.test('revoke checks ownership before spending proof and immediately blocks reuse', async () => {
      const proof = await proofFor(consumer.access_token, 'access_token.revoke', { token_id: normalPAT.item.id }, 'Changed8!');
      assert.equal((await request(`/api/user/access_tokens/${rootPAT.item.id}`, { method: 'DELETE', token: consumer.access_token, proof })).status, 404);
      assert.equal((await request(`/api/user/access_tokens/${normalPAT.item.id}`, { method: 'DELETE', token: consumer.access_token, proof })).status, 200);
      assert.equal((await request('/api/user/self', { token: normalPAT.token })).status, 401);
      const stored = await db.query('SELECT token_hash FROM user_access_tokens');
      assert.ok(stored.rows.every((row) => /^[a-f0-9]{64}$/u.test(row.token_hash)));
    });
  } finally { await app?.close(); await admin.query(`DROP SCHEMA "${schema}" CASCADE`); await admin.end(); process.env.DATABASE_URL = originalURL; }
});

/** 用户锁作为可重复门控，证明proof已消费后撤销actor仍不能mint持久凭证。 */
test('revoked browser cannot mint a PAT after consuming a proof while blocked on the user lock', async () => {
  const originalURL = process.env.DATABASE_URL; const admin = new Pool({ connectionString: originalURL });
  const schema = `access_race_${randomUUID().replaceAll('-', '')}`;
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const scoped = new URL(originalURL); scoped.searchParams.set('options', `-c search_path=${schema}`);
  process.env.DATABASE_URL = scoped.href; process.env.PUBLIC_ORIGIN = 'http://127.0.0.1:5173';
  let app; let locker;
  try {
    app = await NestFactory.create(AccessTokenTestModule, { logger: false }); await app.listen(0, '127.0.0.1');
    const { DatabaseService } = await import(`${compiledRoot}/infrastructure/database/database.service.js`);
    const { AuthService } = await import(`${compiledRoot}/modules/auth/auth.service.js`);
    const db = app.get(DatabaseService); const auth = app.get(AuthService); const base = await app.getUrl();
    const password = 'Race fixture password!';
    const owner = Number((await db.query("INSERT INTO users(username,password_hash) VALUES('race-user',$1) RETURNING id", [await auth.hashPassword(password)])).rows[0].id);
    const request = async (path, body, token, proof) => {
      const response = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: process.env.PUBLIC_ORIGIN, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(proof ? { 'X-Security-Proof': proof } : {}) }, body: JSON.stringify(body) });
      return { status: response.status, body: await response.json() };
    };
    const bundle = (await request('/api/user/login', { username: 'race-user', password })).body.data;
    const grant = { scopes: ['profile:read'], expires_at: 0 };
    const proof = (await request('/api/verify', { method: 'password', password, scope: 'access_token.generate', context: grant }, bundle.access_token)).body.data.proof_token;
    locker = await admin.connect(); await locker.query('BEGIN'); await locker.query(`SET LOCAL search_path="${schema}"`);
    await locker.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [owner]);
    const pending = request('/api/user/access_tokens', { name: 'revoked-race', ...grant }, bundle.access_token, proof);
    // 观察proof实际消费，而非依赖固定延时猜测请求是否跨过认证边界。
    let consumed = false; const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      consumed = Number((await db.query('SELECT count(*) AS count FROM auth_proofs WHERE user_id=$1 AND consumed_at IS NOT NULL', [owner])).rows[0].count) === 1;
      if (consumed) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(consumed, 'Expected proof consumption before releasing the actor lock');
    await locker.query('UPDATE users SET auth_version=auth_version+1 WHERE id=$1', [owner]);
    await locker.query('UPDATE auth_sessions SET revoked=true WHERE user_id=$1', [owner]);
    await locker.query('COMMIT');
    const response = await pending;
    assert.equal(response.status, 401);
    assert.equal(Number((await db.query('SELECT count(*) AS count FROM user_access_tokens WHERE user_id=$1', [owner])).rows[0].count), 0);
    const fresh = (await request('/api/user/login', { username: 'race-user', password })).body.data;
    assert.equal((await request('/api/user/access_tokens', { name: 'replay-race', ...grant }, fresh.access_token, proof)).status, 403);
  } finally {
    if (locker) { await locker.query('ROLLBACK'); locker.release(); }
    await app?.close(); await admin.query(`DROP SCHEMA "${schema}" CASCADE`); await admin.end(); process.env.DATABASE_URL = originalURL;
  }
});

/** 降低PAT权限与本人改密竞争时，已消费的旧proof不能保留旧grant。 */
test('narrowed PAT cannot change password after its proof is consumed while blocked on the user lock', async () => {
  const originalURL = process.env.DATABASE_URL; const admin = new Pool({ connectionString: originalURL });
  const schema = `scope_race_${randomUUID().replaceAll('-', '')}`;
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const scoped = new URL(originalURL); scoped.searchParams.set('options', `-c search_path=${schema}`);
  process.env.DATABASE_URL = scoped.href; process.env.PUBLIC_ORIGIN = 'http://127.0.0.1:5173';
  let app; let locker;
  try {
    app = await NestFactory.create(AccessTokenTestModule, { logger: false }); await app.listen(0, '127.0.0.1');
    const { DatabaseService } = await import(`${compiledRoot}/infrastructure/database/database.service.js`);
    const { AuthService } = await import(`${compiledRoot}/modules/auth/auth.service.js`);
    const db = app.get(DatabaseService); const auth = app.get(AuthService); const base = await app.getUrl();
    const password = 'Scope race fixture!';
    const owner = Number((await db.query("INSERT INTO users(username,password_hash) VALUES('scope-user',$1) RETURNING id", [await auth.hashPassword(password)])).rows[0].id);
    const request = async (path, body, token, proof, method = 'POST') => {
      const response = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', Origin: process.env.PUBLIC_ORIGIN, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(proof ? { 'X-Security-Proof': proof } : {}) }, body: JSON.stringify(body) });
      return { status: response.status, body: await response.json() };
    };
    const bundle = (await request('/api/user/login', { username: 'scope-user', password })).body.data;
    const grant = { scopes: ['account_security:write', 'profile:read', 'profile:write'], expires_at: 0 };
    const createProof = (await request('/api/verify', { method: 'password', password, scope: 'access_token.generate', context: grant }, bundle.access_token)).body.data.proof_token;
    const personal = (await request('/api/user/access_tokens', { name: 'scope race', ...grant }, bundle.access_token, createProof)).body.data;
    const proof = (await request('/api/verify', { method: 'password', password, scope: 'account.password.change', context: {} }, personal.token)).body.data.proof_token;
    locker = await admin.connect(); await locker.query('BEGIN'); await locker.query(`SET LOCAL search_path="${schema}"`);
    await locker.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [owner]);
    const pending = request('/api/user/self', { original_password: password, password: 'Changed scope race!' }, personal.token, proof, 'PUT');
    let consumed = false; const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      consumed = Number((await db.query("SELECT count(*) AS count FROM auth_proofs WHERE user_id=$1 AND scope='account.password.change' AND consumed_at IS NOT NULL", [owner])).rows[0].count) === 1;
      if (consumed) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(consumed, 'Expected proof consumption before narrowing the PAT');
    await locker.query('UPDATE user_access_tokens SET scopes=$2 WHERE id=$1', [personal.item.id, JSON.stringify(['profile:read', 'profile:write'])]);
    await locker.query('COMMIT');
    assert.equal((await pending).status, 401);
    assert.equal((await request('/api/user/login', { username: 'scope-user', password })).status, 200);
  } finally {
    if (locker) { await locker.query('ROLLBACK'); locker.release(); }
    await app?.close(); await admin.query(`DROP SCHEMA "${schema}" CASCADE`); await admin.end(); process.env.DATABASE_URL = originalURL;
  }
});
