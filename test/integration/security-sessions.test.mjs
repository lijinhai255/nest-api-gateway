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
class SecuritySessionTestModule {}
Module({ imports: [AuthModule, UsersModule] })(SecuritySessionTestModule);

/** 以真实 HTTP/PG 验证本人会话管理和 proof 绑定的敏感变更，不触碰 public。 */
test('session management password rotation and deletion preserve security bindings', async (suite) => {
  const originalURL = process.env.DATABASE_URL; assert.ok(originalURL);
  const admin = new Pool({ connectionString: originalURL });
  const schema = `security_session_${randomUUID().replaceAll('-', '')}`;
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const url = new URL(originalURL); url.searchParams.set('options', `-c search_path=${schema}`);
  process.env.DATABASE_URL = url.href; process.env.PUBLIC_ORIGIN = 'http://127.0.0.1:5173';
  let app;
  try {
    app = await NestFactory.create(SecuritySessionTestModule, { logger: false }); await app.listen(0, '127.0.0.1');
    const { DatabaseService } = await import(`${compiledRoot}/infrastructure/database/database.service.js`);
    const { AuthService } = await import(`${compiledRoot}/modules/auth/auth.service.js`);
    const db = app.get(DatabaseService); const auth = app.get(AuthService); const base = await app.getUrl();
    const password = 'Initial session fixture password 2026!';
    await db.query("INSERT INTO users(username,password_hash,role) VALUES('root',$1,100),('consumer',$1,1)", [await auth.hashPassword(password)]);
    /** 只发送合成凭证；敏感 Cookie/Key 不写入文件或日志。 */
    const request = async (path, { method = 'GET', body, token, proof, cookie } = {}) => {
      const response = await fetch(base + path, { method, headers: { Origin: process.env.PUBLIC_ORIGIN, 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(proof ? { 'X-Security-Proof': proof } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: response.status, body: await response.json(), cookies: response.headers.getSetCookie() };
    };
    const login = (username = 'consumer', secret = password) => request('/api/user/login', { method: 'POST', body: { username, password: secret } });
    const first = (await login()).body.data; let current = (await login()).body.data;
    const root = (await login('root')).body.data;
    const proofFor = async (scope, actor = current, secret = password) => {
      const response = await request('/api/verify', { method: 'POST', token: actor.access_token, body: { method: 'password', password: secret, scope, context: {} } });
      assert.equal(response.status, 200); return response.body.data.proof_token;
    };
    await suite.test('sessions list returns real owner rows and no credential fields', async () => {
      const response = await request('/api/user/sessions', { token: current.access_token });
      assert.equal(response.status, 200);
      assert.equal(response.body.data.length, 2);
      assert.equal(response.body.data.filter((row) => row.current).length, 1);
      for (const row of response.body.data) {
        assert.equal(typeof row.sid, 'string'); assert.equal(typeof row.created_at, 'number');
        assert.equal(typeof row.last_active_at, 'number'); assert.equal(typeof row.expires_at, 'number');
      }
      assert.ok(!JSON.stringify(response.body).includes('access_hash'));
      assert.equal((await request(`/api/user/sessions/${first.session.sid}`, { method: 'DELETE', token: root.access_token })).status, 404);
    });
    await suite.test('revoke others preserves current session and invalidates other Bearers', async () => {
      const response = await request('/api/user/sessions/revoke-others', { method: 'POST', token: current.access_token });
      assert.equal(response.status, 200); assert.equal(response.body.data.revoked_count, 1);
      assert.equal((await request('/api/user/self', { token: first.access_token })).status, 401);
      assert.equal((await request('/api/user/self', { token: current.access_token })).status, 200);
    });
    await suite.test('ordinary user can obtain only own sensitive scopes and proof binds current session', async () => {
      assert.equal((await request('/api/verify/methods?scope=account.password.change', { token: current.access_token })).status, 200);
      assert.equal((await request('/api/verify/methods?scope=admin.user.update', { token: current.access_token })).status, 403);
      const proof = await proofFor('account.password.change');
      const other = (await login()).body.data;
      const rejected = await request('/api/user/self', { method: 'PUT', token: other.access_token, proof, body: { original_password: password, password: 'Newpass8!' } });
      assert.equal(rejected.status, 403);
    });
    await suite.test('password update verifies original bytes rotates current session and revokes all prior sessions', async () => {
      const proof = await proofFor('account.password.change');
      const response = await request('/api/user/self', { method: 'PUT', token: current.access_token, proof, body: { original_password: password, password: 'Newpass8!' } });
      assert.equal(response.status, 200);
      const rotated = response.body.data;
      assert.equal(rotated.has_password, true); assert.equal(rotated.token_type, 'Bearer');
      assert.notEqual(rotated.session.sid, current.session.sid);
      assert.equal(rotated.session.expires_at, current.session.expires_at);
      assert.ok(response.cookies.some((value) => value.startsWith('new_api_refresh=') && value.includes('HttpOnly')));
      assert.equal((await request('/api/user/self', { token: current.access_token })).status, 401);
      assert.equal((await request('/api/user/self', { token: rotated.access_token })).status, 200);
      assert.equal((await login('consumer')).status, 401);
      assert.equal((await login('consumer', 'Newpass8!')).status, 200);
      const row = (await db.query('SELECT password_hash,auth_version FROM users WHERE id=$1', [rotated.user.id])).rows[0];
      assert.ok(row.password_hash.startsWith('$argon2id$')); assert.equal(Number(row.auth_version), 2);
      current = rotated;
    });
    await suite.test('auth_version changes immediately fence previously issued sessions', async () => {
      await db.query('UPDATE users SET auth_version=auth_version+1 WHERE id=$1', [root.user.id]);
      assert.equal((await request('/api/user/self', { token: root.access_token })).status, 401);
    });
    await suite.test('account deletion requires proof and never deletes root', async () => {
      const rootNow = (await login('root')).body.data;
      assert.equal((await request('/api/verify', { method: 'POST', token: rootNow.access_token, body: { method: 'password', password, scope: 'account.delete', context: {} } })).status, 403);
      // Go先执行account.delete方法授权，Root稳定403而不是旧预览400。
      const forbiddenRoot=await request('/api/user/self', { method: 'DELETE', token: rootNow.access_token });assert.equal(forbiddenRoot.status,403);assert.equal(forbiddenRoot.body.code,'SECURITY_ACTION_FORBIDDEN');assert.deepEqual(forbiddenRoot.cookies,[]);
      assert.equal((await request('/api/user/self', { method: 'DELETE', token: current.access_token })).status, 403);
      const proof = await proofFor('account.delete', current, 'Newpass8!');
      const response = await request('/api/user/self', { method: 'DELETE', token: current.access_token, proof });
      assert.equal(response.status, 200);
      assert.ok((await db.query('SELECT deleted_at FROM users WHERE id=$1', [current.user.id])).rows[0].deleted_at);
      assert.equal((await request('/api/user/self', { token: current.access_token })).status, 401);
      assert.equal((await login('consumer', 'Newpass8!')).status, 401);
    });
  } finally { await app?.close(); await admin.query(`DROP SCHEMA "${schema}" CASCADE`); await admin.end(); process.env.DATABASE_URL = originalURL; }
});
