import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
// HTTP契约fixture使用Go默认关键请求配置；独立critical-rate-limit测试覆盖环境覆盖/禁用。
const criticalDefaults = { CRITICAL_RATE_LIMIT_ENABLE: 'true', CRITICAL_RATE_LIMIT: '20', CRITICAL_RATE_LIMIT_DURATION: '1200' };
const originalCritical = Object.fromEntries(Object.keys(criticalDefaults).map((name) => [name, process.env[name]]));
Object.assign(process.env, criticalDefaults);
test.after(() => { for (const name of Object.keys(criticalDefaults)) { if (originalCritical[name] === undefined) delete process.env[name]; else process.env[name] = originalCritical[name]; } });

import { Pool } from 'pg';
import { NestFactory } from '@nestjs/core';
// compiledRoot 允许隔离构建，避免并行任务争用 dist。
const compiledRoot = process.env.AUTH_TEST_DIST ?? '../../dist';
const { AuthModule } = await import(`${compiledRoot}/modules/auth/auth.module.js`);

/** 在专用随机 schema 验证认证生命周期，测试结束仅删除本次 schema。 */
test('frontend authentication contracts and security boundaries', async (suite) => {
  // sourceURL 指向操作者明确配置的测试 PostgreSQL，不读取其他连接配置。
  const sourceURL = process.env.DATABASE_URL;
  assert.ok(sourceURL, 'DATABASE_URL must name the explicitly authorized test database');
  // schema 隔离本次测试；admin 仅负责创建/删除该 schema。
  const schema = `auth_test_${randomUUID().replaceAll('-', '')}`;
  const admin = new Pool({ connectionString: sourceURL });
  await admin.query(`CREATE SCHEMA "${schema}"`);
  // scopedURL 把所有迁移与业务查询限定在新建 schema。
  const scopedURL = new URL(sourceURL);
  scopedURL.searchParams.set('options', `-c search_path=${schema}`);
  process.env.DATABASE_URL = scopedURL.href;
  process.env.PUBLIC_ORIGIN = 'http://127.0.0.1:5173';
  const app = await NestFactory.create(AuthModule, { logger: false });
  let database;
  let auth;
  let bundle;
  let refreshCookie;
  const password = 'auth integration secret 2026!';
  try {
    await app.listen(0, '127.0.0.1');
    const { DatabaseService } = await import(`${compiledRoot}/infrastructure/database/database.service.js`);
    const { AuthService } = await import(`${compiledRoot}/modules/auth/auth.service.js`);
    database = app.get(DatabaseService);
    auth = app.get(AuthService);
    const address = app.getHttpServer().address();
    const base = `http://127.0.0.1:${address.port}`;
    /** 发送真实 HTTP 请求，body 为 JSON；默认 Origin 模拟同源代理后的前端。 */
    const request = async (path, { body, token, cookie, origin, method = 'GET', sid } = {}) => {
      const headers = { 'Content-Type': 'application/json', Origin: origin ?? process.env.PUBLIC_ORIGIN };
      if (token) headers.Authorization = `Bearer ${token}`;
      if (cookie) headers.Cookie = cookie;
      if (sid) headers['X-Auth-Session'] = sid;
      const response = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: response.status, body: await response.json(), cookies: response.headers.getSetCookie(), retryAfter: response.headers.get('Retry-After') };
    };
    /** 提取服务端颁发的刷新凭证，只存内存，不打印或写文件。 */
    const cookieFrom = (response) => response.cookies.find((item) => item.startsWith('new_api_refresh='))?.split(';')[0];
    /** 为服务方法提供真实已签发 Bearer，模拟 HTTP 边界而不替换业务或数据库。 */
    const authenticatedRequest = (token, proof) => ({ headers: { authorization: `Bearer ${token}`, ...(proof ? { 'x-security-proof': proof } : {}) } });

    await suite.test('setup exposes frontend-compatible initialization state', async () => {
      const response = await request('/api/setup');
      assert.equal(response.status, 200);
      assert.deepEqual(response.body.data, { status: false, root_init: false, database_type: 'postgres' });
    });
    await suite.test('setup rejects short passwords and atomically creates exactly one root', async () => {
      assert.equal((await request('/api/setup', { method: 'POST', body: { username: 'root', password: 'short', confirmPassword: 'short' } })).status, 400);
      const results = await Promise.all([1, 2].map(() => request('/api/setup', { method: 'POST', body: { username: 'root', password, confirmPassword: password } })));
      assert.deepEqual(results.map((item) => item.status).sort(), [200, 409]);
      assert.equal(results.find(item => item.status === 200).body.data, null);
      assert.deepEqual((await request('/api/setup')).body.data, { status: true, root_init: false, database_type: '' });
      const initialRoot = (await database.query('SELECT quota,display_name FROM users WHERE role=100')).rows[0];
      assert.equal(initialRoot.quota, '100000000'); assert.equal(initialRoot.display_name, 'Root User');
      assert.equal((await database.query('SELECT count(*)::int AS count FROM users')).rows[0].count, 1);
      assert.equal((await request('/api/setup')).body.data.status, true);
    });
    await suite.test('login rejects unknown and wrong credentials with the same response', async () => {
      const wrong = await request('/api/user/login', { method: 'POST', body: { username: 'root', password: 'wrong password' } });
      const absent = await request('/api/user/login', { method: 'POST', body: { username: 'missing', password: 'wrong password' } });
      assert.equal(wrong.status, 401);
      assert.equal(absent.status, 401);
      assert.deepEqual(wrong.body, absent.body);
    });
    await suite.test('login returns a complete frontend bundle and safe cookies', async () => {
      const response = await request('/api/user/login', { method: 'POST', body: { username: 'root', password } });
      assert.equal(response.status, 200);
      bundle = response.body.data;
      refreshCookie = cookieFrom(response);
      assert.ok(refreshCookie);
      assert.ok(response.cookies.some((value) => value.includes('HttpOnly') && value.includes('SameSite=Strict') && value.includes('Path=/api/user/auth')));
      assert.ok(response.cookies.some((value) => value.startsWith('new_api_has_session=1;')));
      assert.equal(bundle.token_type, 'Bearer');
      assert.equal(bundle.user.role, 100);
      assert.equal(bundle.user.quota, 100000000);
      assert.equal(bundle.session.current, true);
      for (const key of ['sid', 'login_method', 'ip', 'user_agent']) assert.equal(typeof bundle.session[key], 'string');
      for (const key of ['created_at', 'last_active_at', 'expires_at']) assert.equal(typeof bundle.session[key], 'number');
      assert.ok(bundle.access_expires_at > Date.now() / 1000);
      assert.ok(!JSON.stringify(response.body).includes('password_hash'));
      const self = await request('/api/user/self', { token: bundle.access_token });
      assert.equal(self.status, 200);
      assert.equal(self.body.data.id, bundle.user.id);
    });
    await suite.test('protected routes reject missing expired and disabled credentials', async () => {
      assert.equal((await request('/api/user/self')).status, 401);
      await database.query('UPDATE auth_sessions SET access_expires_at=now()-interval \'1 second\' WHERE id=$1', [bundle.session.sid]);
      assert.equal((await request('/api/user/self', { token: bundle.access_token })).status, 401);
      await database.query('UPDATE auth_sessions SET access_expires_at=now()+interval \'10 minutes\' WHERE id=$1', [bundle.session.sid]);
      await database.query('UPDATE users SET status=2 WHERE id=$1', [bundle.user.id]);
      assert.equal((await request('/api/user/self', { token: bundle.access_token })).status, 401);
      await database.query('UPDATE users SET status=1 WHERE id=$1', [bundle.user.id]);
    });
    await suite.test('refresh enforces Origin and session binding then rotates sid and rejects replay', async () => {
      assert.equal((await request('/api/user/auth/refresh', { method: 'POST', cookie: refreshCookie, origin: 'https://evil.example' })).status, 403);
      assert.equal((await request('/api/user/auth/refresh', { method: 'POST', cookie: refreshCookie, sid: 'wrong' })).status, 409);
      const rotated = await request('/api/user/auth/refresh', { method: 'POST', cookie: refreshCookie, sid: bundle.session.sid });
      assert.equal(rotated.status, 200);
      assert.notEqual(rotated.body.data.session.sid, bundle.session.sid);
      assert.notEqual(rotated.body.data.access_token, bundle.access_token);
      assert.equal((await request('/api/user/self', { token: bundle.access_token })).status, 401);
      assert.equal((await request('/api/user/auth/refresh', { method: 'POST', cookie: refreshCookie })).status, 401);
      bundle = rotated.body.data;
      refreshCookie = cookieFrom(rotated);
    });
    await suite.test('proof requires password and binds scope/context and is single-use and expiring', async () => {
      const scope = 'admin.user.create';
      const context = { role: 10 };
      const methods = await request(`/api/verify/methods?scope=${scope}`, { token: bundle.access_token });
      assert.equal(methods.status, 200);
      assert.ok(methods.body.data.methods.some((method) => method.method === 'password' && method.available));
      assert.equal((await request('/api/verify/methods?scope=unknown.scope', { token: bundle.access_token })).status, 400);
      assert.equal((await request('/api/verify', { method: 'POST', token: bundle.access_token, body: { method: 'session', scope, context } })).status, 400);
      assert.equal((await request('/api/verify', { method: 'POST', token: bundle.access_token, body: { method: 'password', scope, context, password: 'wrong' } })).status, 401);
      const issue = async () => {
        const result = await request('/api/verify', { method: 'POST', token: bundle.access_token, body: { method: 'password', scope, context, password } });
        assert.equal(result.status, 200);
        return result.body.data.proof_token;
      };
      const proof = await issue();
      const proofRequest = authenticatedRequest(bundle.access_token, proof);
      await assert.rejects(auth.consumeProof(proofRequest, 'admin.user.update', context));
      await assert.rejects(auth.consumeProof(proofRequest, scope, { role: 100 }));
      assert.equal((await auth.consumeProof(proofRequest, scope, context)).user.id, bundle.user.id);
      await assert.rejects(auth.consumeProof(proofRequest, scope, context));
      const expired = await issue();
      await database.query('UPDATE auth_proofs SET expires_at=now()-interval \'1 second\'');
      await assert.rejects(auth.consumeProof(authenticatedRequest(bundle.access_token, expired), scope, context));
    });
    await suite.test('Go default permits six legitimate proofs without the old five-attempt preview cap', async () => {
      await database.query('DELETE FROM auth_throttles');
      for (let index = 0; index < 6; index++) {
        const response = await request('/api/verify', { method: 'POST', token: bundle.access_token, body: { method: 'password', password, scope: 'account.password.change', context: {} } });
        assert.equal(response.status, 200); assert.ok(response.body.data.proof_token);
        assert.ok(response.body.data.expires_at <= Math.floor(Date.now() / 1000) + 60);
      }
    });
    await suite.test('ordinary user cannot requireRoot or obtain admin proofs', async () => {
      const passwordHash = await auth.hashPassword(password);
      await database.query('INSERT INTO users(username,display_name,password_hash) VALUES($1,$2,$3)', ['normal', 'normal', passwordHash]);
      const normal = await request('/api/user/login', { method: 'POST', body: { username: 'normal', password } });
      assert.equal(normal.status, 200);
      await assert.rejects(auth.requireRoot(authenticatedRequest(normal.body.data.access_token)));
      assert.equal((await request('/api/verify/methods?scope=admin.user.create', { token: normal.body.data.access_token })).status, 403);
    });
    await suite.test('logout enforces Origin, invalidates access and refresh and clears cookies', async () => {
      assert.equal((await request('/api/user/auth/logout', { method: 'POST', cookie: refreshCookie, origin: 'null' })).status, 403);
      const response = await request('/api/user/auth/logout', { method: 'POST', cookie: refreshCookie, sid: bundle.session.sid });
      assert.equal(response.status, 200);
      assert.ok(response.cookies.some((value) => value.includes('Expires=Thu, 01 Jan 1970')));
      assert.equal((await request('/api/user/self', { token: bundle.access_token })).status, 401);
      assert.equal((await request('/api/user/auth/refresh', { method: 'POST', cookie: refreshCookie })).status, 401);
    });
    await suite.test('login follows Go critical twenty-request bucket and retains only credential digests', async () => {
      await database.query('DELETE FROM auth_throttles');
      const outcomes = [];
      for (let index = 0; index < 21; index += 1) outcomes.push(await request('/api/user/login', { method: 'POST', body: { username: 'locked-test', password: 'incorrect' } }));
      assert.deepEqual(outcomes.slice(0, 20).map((response) => response.status), Array(20).fill(401));
      assert.equal(outcomes[20].status, 429);
      assert.ok(Number(outcomes[20].retryAfter) > 0 && Number(outcomes[20].retryAfter) <= 1200);
      const rows = (await database.query('SELECT password_hash FROM users')).rows;
      assert.ok(rows.every((row) => row.password_hash.startsWith('$argon2id$') && !row.password_hash.includes(password)));
      const sessions = (await database.query('SELECT access_hash,refresh_hash FROM auth_sessions')).rows;
      assert.ok(sessions.every((row) => /^[a-f0-9]{64}$/.test(row.access_hash) && /^[a-f0-9]{64}$/.test(row.refresh_hash)));
    });
  } finally {
    await app.close();
    process.env.DATABASE_URL = sourceURL;
    await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
    await admin.end();
  }
});
