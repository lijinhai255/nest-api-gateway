import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Pool } from 'pg';
import { NestFactory } from '@nestjs/core';
import { Module } from '@nestjs/common';
// compiledRoot 指向独立编译目录，避免与其它代理争用 dist。
const compiledRoot = process.env.USERS_TEST_DIST ?? '../../dist';
const { UsersModule } = await import(`${compiledRoot}/modules/users/users.module.js`);
const { AuthModule } = await import(`${compiledRoot}/modules/auth/auth.module.js`);
/** 按生产 AppModule 顺序先注册认证静态路径，再注册用户动态 ID。 */
class UserIntegrationModule {}
Module({ imports: [AuthModule, UsersModule] })(UserIntegrationModule);
const { ApiErrorFilter } = await import(`${compiledRoot}/common/api-error.filter.js`);

/** 随机 schema 中运行真实用户路由、认证与事务，不删除现有业务记录。 */
test('root user management, quota atomicity, and account security', async (suite) => {
  // sourceURL 必须由操作者明确指定；schema 只属于本次测试。
  const sourceURL = process.env.DATABASE_URL;
  assert.ok(sourceURL, 'DATABASE_URL must explicitly identify the authorized test database');
  const schema = `users_test_${randomUUID().replaceAll('-', '')}`;
  const admin = new Pool({ connectionString: sourceURL });
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const scopedURL = new URL(sourceURL);
  scopedURL.searchParams.set('options', `-c search_path=${schema}`);
  process.env.DATABASE_URL = scopedURL.href;
  process.env.PUBLIC_ORIGIN = 'http://127.0.0.1:5173';
  const app = await NestFactory.create(UserIntegrationModule, { logger: false });
  app.useGlobalFilters(new ApiErrorFilter());
  let database;
  let root;
  let normal;
  let userId;
  const password = 'users integration passphrase 2026!';
  const changedPassword = 'updated users passphrase 2026!';
  try {
    await app.listen(0, '127.0.0.1');
    const { DatabaseService } = await import(`${compiledRoot}/infrastructure/database/database.service.js`);
    database = app.get(DatabaseService);
    const address = app.getHttpServer().address();
    const base = `http://127.0.0.1:${address.port}`;
    /** 发送 JSON 请求，默认模拟同源前端；token/proof 只保存在内存。 */
    const request = async (path, { body, token, proof, method = 'GET' } = {}) => {
      const headers = { 'Content-Type': 'application/json', Origin: process.env.PUBLIC_ORIGIN };
      if (token) headers.Authorization = `Bearer ${token}`;
      if (proof) headers['X-Security-Proof'] = proof;
      const response = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: response.status, body: await response.json(), cookies: response.headers.getSetCookie() };
    };
    /** 以 root 当前口令获取真实单次 proof，随后交给实际用户操作消费。 */
    const proof = async (scope, context) => {
      const response = await request('/api/verify', { method: 'POST', token: root.access_token, body: { method: 'password', password, scope, context } });
      assert.equal(response.status, 200);
      return response.body.data.proof_token;
    };
    /** 默认普通用户创建表单，允许每个测试覆盖指定字段。 */
    const userPayload = (overrides = {}) => ({ username: 'normal', display_name: 'Normal user', password, role: 1, group: 'default', email: 'normal@example.test', remark: 'Integration only', ...overrides });
    await suite.test('setup root and enforce authentication on list and create', async () => {
      assert.equal((await request('/api/setup', { method: 'POST', body: { username: 'root', password, confirmPassword: password } })).status, 200);
      const login = await request('/api/user/login', { method: 'POST', body: { username: 'root', password } });
      root = login.body.data;
      assert.equal((await request('/api/user/')).status, 401);
      assert.equal((await request('/api/user/', { method: 'POST', body: userPayload() })).status, 401);
    });
    await suite.test('root creates a login-capable ordinary user without exposing credential fields', async () => {
      const created = await request('/api/user/', { method: 'POST', token: root.access_token, body: userPayload() });
      assert.equal(created.status, 200);
      assert.deepEqual(created.body, { success: true, message: '' });
      const row = (await database.query("SELECT id,role,quota,group_name,email,remark FROM users WHERE username='normal'")).rows[0];
      userId = Number(row.id);
      assert.equal(row.role, 1);
      assert.equal(row.quota, '0');
      assert.equal(row.group_name, 'default');
      assert.equal(row.email, '');
      assert.equal(row.remark, '');
      assert.ok(!JSON.stringify(created.body).includes('password'));
      normal = (await request('/api/user/login', { method: 'POST', body: { username: 'normal', password } })).body.data;
      assert.ok(normal.access_token);
      assert.equal((await request('/api/user/', { token: normal.access_token })).status, 403);
      assert.equal((await request('/api/user/', { method: 'POST', token: normal.access_token, body: userPayload({ username: 'intruder' }) })).status, 403);
    });
    await suite.test('Go business failures and create ignored-group contract remain explicit', async () => {
      assert.equal((await request('/api/user/', { method: 'POST', token: root.access_token, body: userPayload() })).body.success, false);
      for (const password of ['', 'short']) { const result = await request('/api/user/', { method: 'POST', token: root.access_token, body: userPayload({ username: 'shortpass', password }) }); assert.equal(result.status, 200); assert.equal(result.body.success, false); }
      assert.equal((await request('/api/user/', { method: 'POST', token: root.access_token, body: userPayload({ username: 'admin', role: 10 }) })).status, 403);
      assert.equal((await request('/api/user/', { method: 'POST', token: root.access_token, body: userPayload({ username: 'root2', role: 100 }) })).body.success, false);
      assert.deepEqual((await request('/api/user/', { method: 'POST', token: root.access_token, body: userPayload({ username: 'grouped', group: 'premium' }) })).body, { success: true, message: '' });
      assert.equal((await database.query("SELECT group_name FROM users WHERE username='grouped'")).rows[0].group_name, 'default');
      assert.deepEqual((await request('/api/user/', { method: 'POST', token: root.access_token, body: userPayload({ username: 'matrix', admin_permissions: { channel: { write: true } } }) })).body, { success: true, message: '' });
      const ordinary = (await database.query("SELECT id,role FROM users WHERE username='matrix'")).rows[0]; assert.equal(ordinary.role, 1); assert.equal((await database.query('SELECT count(*) AS count FROM authorization_policy_rules WHERE subject=$1', ['user:' + ordinary.id])).rows[0].count, '0');
    });
    await suite.test('list/search/detail return consistent pages with safe integers and no secret fields', async () => {
      const list = await request('/api/user/?p=1&page_size=1&sort_by=id&sort_order=asc', { token: root.access_token });
      assert.equal(list.status, 200);
      assert.equal(list.body.data.total, 4);
      assert.equal(list.body.data.page_size, 1);
      assert.equal(list.body.data.items.length, 1);
      const searched = await request('/api/user/search?keyword=normal&group=default&role=1&status=1', { token: root.access_token });
      assert.equal(searched.status, 200);
      assert.equal(searched.body.data.total, 1);
      assert.equal(searched.body.data.items[0].id, userId);
      assert.ok(!JSON.stringify(searched.body).includes('password_hash'));
      assert.ok(!JSON.stringify(searched.body).includes('access_hash'));
      const details = await request(`/api/user/${userId}`, { token: root.access_token });
      assert.equal(details.body.data.quota, 0);
      const absent = await request('/api/user/99999999', { token: root.access_token }); assert.equal(absent.status, 200); assert.equal(absent.body.success, false);
      assert.equal((await request('/api/user/?sort_by=id;DROP%20TABLE%20users', { token: root.access_token })).body.data.total, 4);
      assert.equal((await request('/api/user/?p=0', { token: root.access_token })).body.data.page, 1);
      assert.deepEqual((await request('/api/group/', { token: root.access_token })).body.data, ['default', 'svip', 'vip']);
      assert.ok(Array.isArray((await request('/api/authz/catalog', { token: root.access_token })).body.data.roles));
    });
    await suite.test('profile update rejects escalation and requires proof for password changes', async () => {
      const update = { id: userId, username: 'normal', display_name: 'Updated name', email: 'changed@example.test', remark: 'Changed' };
      assert.equal((await request('/api/user/', { method: 'PUT', token: root.access_token, body: update })).status, 200);
      assert.equal((await request('/api/user/', { method: 'PUT', token: root.access_token, body: { ...update, role: 100 } })).body.success, false);
      assert.equal((await request('/api/user/', { method: 'PUT', token: root.access_token, body: { ...update, password: changedPassword } })).status, 403);
      const updateProof = await proof('admin.user.update', { user_id: userId });
      assert.equal((await request('/api/user/', { method: 'PUT', token: root.access_token, proof: updateProof, body: { ...update, password: changedPassword } })).status, 200);
      assert.equal((await request('/api/user/self', { token: normal.access_token })).status, 401);
      assert.equal((await request('/api/user/', { method: 'PUT', token: root.access_token, proof: updateProof, body: { ...update, password } })).status, 403);
      const oldLogin = await request('/api/user/login', { method: 'POST', body: { username: 'normal', password } });
      assert.equal(oldLogin.status, 401);
      normal = (await request('/api/user/login', { method: 'POST', body: { username: 'normal', password: changedPassword } })).body.data;
      assert.ok(normal.access_token);
    });
    await suite.test('quota adjustment atomically permits Go wallet debt and rejects unsafe overflow', async () => {
      const adjust = (mode, value, token = root.access_token) => request('/api/user/manage', { method: 'POST', token, body: { id: userId, action: 'add_quota', mode, value } });
      assert.equal((await adjust('add', 1, normal.access_token)).status, 403);
      assert.equal((await adjust('override', 10)).status, 200);
      const outcomes = await Promise.all([adjust('subtract', 8), adjust('subtract', 8)]);
      assert.ok(outcomes.every(item=>item.status===200&&item.body.success));
      assert.equal((await request(`/api/user/${userId}`, { token: root.access_token })).body.data.quota, -6);
      assert.equal((await adjust('override', Number.MAX_SAFE_INTEGER)).status, 200);
      assert.equal((await adjust('add', 1)).body.success, false);
      assert.equal((await adjust('override', -1)).body.success, true);
      assert.equal((await adjust('override', '10')).body.success, false);
      assert.equal((await adjust('override', 0)).status, 200);
    });
    await suite.test('disable requires bound proof and permanently revokes sessions across re-enable', async () => {
      const manage = { id: userId, action: 'disable' };
      assert.equal((await request('/api/user/manage', { method: 'POST', token: root.access_token, body: manage })).status, 403);
      const disableProof = await proof('admin.user.manage', { user_id: userId, action: 'disable' });
      assert.equal((await request('/api/user/manage', { method: 'POST', token: root.access_token, proof: disableProof, body: manage })).status, 200);
      assert.equal((await request('/api/user/self', { token: normal.access_token })).status, 401);
      const enableProof = await proof('admin.user.manage', { user_id: userId, action: 'enable' });
      assert.equal((await request('/api/user/manage', { method: 'POST', token: root.access_token, proof: enableProof, body: { id: userId, action: 'enable' } })).status, 200);
      assert.equal((await request('/api/user/self', { token: normal.access_token })).status, 401);
      // rootBlocked证明来源Root保护先于proof，状态/翻译键不能继续沿旧403断言。
      const rootBlocked=await request('/api/user/manage', { method: 'POST', token: root.access_token, body: { id: root.user.id, action: 'disable' } });
      assert.equal(rootBlocked.status,200);assert.deepEqual(rootBlocked.body,{success:false,message:'Cannot disable super administrator user',message_key:'Cannot disable super administrator user'});
      assert.equal((await request('/api/user/manage', { method: 'POST', token: root.access_token, body: { id: userId, action: 'promote' } })).status, 403);
      assert.equal((await request(`/api/user/${userId}/`, { method: 'DELETE', token: root.access_token })).status, 403);
      assert.equal((await database.query('SELECT count(*)::int AS count FROM users')).rows[0].count, 4);
    });
  } finally {
    await app.close();
    process.env.DATABASE_URL = sourceURL;
    await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
    await admin.end();
  }
});
