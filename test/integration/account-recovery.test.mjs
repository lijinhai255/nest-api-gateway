import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Pool } from 'pg';
const root = process.env.AUTH_RECOVERY_TEST_DIST ?? '../../dist';
const { AuthModule } = await import(`${root}/modules/auth/auth.module.js`);
const { AuthService } = await import(`${root}/modules/auth/auth.service.js`);
const { DatabaseService } = await import(`${root}/infrastructure/database/database.service.js`);
const { SecretsService } = await import(`${root}/common/secrets.service.js`);
const { AccountMailService } = await import(`${root}/modules/notifications/account-mail.service.js`);
const { ApiErrorFilter } = await import(`${root}/common/api-error.filter.js`);
const { GO_OPTIONS_LOCK, writeGoOptions } = await import(`${root}/infrastructure/settings/go-options.js`);
let RecoveryModule;
try { ({ RecoveryModule } = await import(`${root}/modules/recovery/recovery.module.js`)); } catch (error) { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; }

/** 真实HTTP/事务/版本测试；只替换已经独立验证的投递边界，不发送外部邮件。 */
test('registration verification and password recovery preserve Go contracts and single-use security', async (suite) => {
 assert.equal(typeof RecoveryModule, 'function', 'real account recovery HTTP module must exist');
 const source = process.env.DATABASE_URL; assert.ok(source, 'isolated PostgreSQL test URL required');
 const schema = `recovery_${randomUUID().replaceAll('-', '')}`; const admin = new Pool({ connectionString: source, max: 1, connectionTimeoutMillis: 5000 }); await admin.query(`CREATE SCHEMA "${schema}"`);
 const scoped = new URL(source); scoped.searchParams.set('options', `-c search_path=${schema}`); process.env.DATABASE_URL = scoped.href;
 process.env.PUBLIC_ORIGIN = 'http://localhost:5173'; process.env.GENERATE_DEFAULT_TOKEN = 'false'; process.env.CRITICAL_RATE_LIMIT_ENABLE = 'true';
 class FixtureModule {} Module({ imports: [AuthModule, RecoveryModule] })(FixtureModule);
 let app; const captured = []; let deliveryFails = false;
 try {
  app = await NestFactory.create(FixtureModule, { logger: false }); app.useGlobalFilters(new ApiErrorFilter()); await app.listen(0, '127.0.0.1');
  const db = app.get(DatabaseService); const auth = app.get(AuthService); const secrets = app.get(SecretsService); const base = await app.getUrl();
  app.get(AccountMailService).send = async (message) => { if (deliveryFails) throw new Error('fixture delivery refused, do not disclose'); captured.push(message); };
  const set = (values) => db.transaction(async (client) => { await client.query('SELECT pg_advisory_xact_lock($1)', [GO_OPTIONS_LOCK]); await writeGoOptions(client, secrets, values); });
  const request = async (path, { method = 'GET', body, token } = {}) => { const response = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', Origin: process.env.PUBLIC_ORIGIN, ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }); return { status: response.status, json: await response.json() }; };
  const password = 'Recovery fixture old password!'; let owner; let oldSession; let freshPassword;
  const verificationCode = () => captured.at(-1).html.match(/\b[a-f\d]{6}\b/u)?.[0];
  const resetToken = () => new URL(captured.at(-1).html.match(/https?:[^\s"<>]+/u)[0].replaceAll('&amp;', '&')).searchParams.get('token');
  suite.beforeEach(async () => { await db.query('DELETE FROM auth_throttles'); captured.length = 0; deliveryFails = false; });
  await suite.test('missing provider fails real verification but reset remains non-enumerating', async () => {
   // 真实transport没有配置的独立边界已经单测，这里测试HTTP错误不得变成success。
   deliveryFails = true; const sent = await request('/api/verification?email=owner@example.test'); assert.equal(sent.json.success, false); assert.equal(sent.status, 200, 'Go common.ApiError returns an HTTP200 business error'); assert.ok(!JSON.stringify(sent).includes('do not disclose'));
   assert.deepEqual((await request('/api/reset_password?email=missing@example.test')).json, { success: true, message: '' }); assert.equal(captured.length, 0);
  });
  await suite.test('registration switches reject disabled entrypoints and Billing applies configured base credit', async () => {
   await set({ RegisterEnabled: 'false' }); assert.equal((await request('/api/user/register', { method: 'POST', body: { username: 'blocked', password } })).json.success, false);
   await set({ RegisterEnabled: 'true', PasswordRegisterEnabled: 'false' }); assert.equal((await request('/api/user/register', { method: 'POST', body: { username: 'blocked', password } })).json.success, false);
   await set({ PasswordRegisterEnabled: 'true', QuotaForNewUser: '500000' });
   // credit在同一创建事务真实入账；恢复模块不再把已装配的非零基额当未支持能力。
   const credited = await request('/api/user/register', { method: 'POST', body: { username: 'blocked', password } });
   assert.equal(credited.status, 200); assert.equal(credited.json.success, true);
   assert.equal((await db.query("SELECT quota FROM users WHERE username='blocked'")).rows[0].quota, '500000');
   await set({ QuotaForNewUser: '0' });
  });
  await suite.test('unverified registration ignores email and privilege input without issuing a session', async () => {
   const registered = await request('/api/user/register', { method: 'POST', body: { username: '  fixture-owner  ', password, email: 'owner@example.test', role: 100, status: 2, quota: 999999 } }); assert.equal(registered.json.success, true); assert.equal(registered.json.data, undefined);
   const user = (await db.query("SELECT * FROM users WHERE username='fixture-owner'")).rows[0]; owner = Number(user.id); assert.equal(user.email, ''); assert.equal(user.role, 1); assert.equal(user.status, 1); assert.equal(Number(user.quota), 0); assert.equal((await db.query('SELECT count(*) FROM auth_sessions')).rows[0].count, '0');
   await db.query('UPDATE users SET email=$2 WHERE id=$1', [owner, 'Owner@Example.Test']); oldSession = (await request('/api/user/login', { method: 'POST', body: { username: 'fixture-owner', password } })).json.data.access_token;
  });
  await suite.test('verification policy requires actual matching mail code and only accepts fresh available email', async () => {
   await set({ EmailVerificationEnabled: 'true' }); assert.equal((await request('/api/verification?email=Owner@Example.Test')).json.success, false);
   const sent = await request('/api/verification?email=new@example.test'); assert.equal(sent.json.success, true); const code = verificationCode(); assert.match(code, /^[a-f\d]{6}$/u);
   assert.equal((await request('/api/user/register', { method: 'POST', body: { username: 'verified', password, email: 'new@example.test', verification_code: 'bad000' } })).json.success, false);
   const registered = await request('/api/user/register', { method: 'POST', body: { username: 'verified', password, email: ' NEW@EXAMPLE.TEST ', verification_code: code } }); assert.equal(registered.json.success, true); assert.equal((await db.query("SELECT email FROM users WHERE username='verified'")).rows[0].email, 'new@example.test');
   assert.equal((await request('/api/user/register', { method: 'POST', body: { username: 'another', password, email: 'new@example.test', verification_code: code } })).json.success, false);
  });
  await suite.test('expired verification and deleted usernames cannot be reused', async () => {
   await request('/api/verification?email=expired@example.test'); const code = verificationCode(); await db.query("UPDATE account_verifications SET expires_at=now()-interval '1 second' WHERE email='expired@example.test'");
   assert.equal((await request('/api/user/register', { method: 'POST', body: { username: 'expired', password, email: 'expired@example.test', verification_code: code } })).json.success, false);
   await set({ EmailVerificationEnabled: 'false' }); await db.query("INSERT INTO users(username,password_hash,deleted_at) VALUES('deleted-user',$1,now())", [await auth.hashPassword(password)]); assert.equal((await request('/api/user/register', { method: 'POST', body: { username: 'deleted-user', password } })).json.success, false);
   await db.query("UPDATE users SET email='Deleted@Example.Test' WHERE username='deleted-user'"); assert.equal((await request('/api/verification?email=deleted@example.test')).json.success, false, 'Go reserves deleted account mailboxes as well as usernames');
  });
  await suite.test('reset does not enumerate existing mailbox on delivery refusal and invalidates undelivered token', async () => {
   deliveryFails = true; const known = await request('/api/reset_password?email=owner@example.test'); const unknown = await request('/api/reset_password?email=unknown@example.test'); assert.deepEqual(known.json, unknown.json); assert.equal(known.json.success, true);
   assert.equal((await db.query("SELECT count(*) FROM account_verifications WHERE email='owner@example.test' AND purpose='password_reset' AND consumed_at IS NULL")).rows[0].count, '0');
  });
  await suite.test('reset atomically consumes token generates a password and revokes prior authentication', async () => {
   assert.equal((await request('/api/reset_password?email=owner@example.test')).json.success, true); assert.equal(captured[0].to, 'Owner@Example.Test'); const token = resetToken(); assert.match(token, /^[a-f\d]{32}$/u);
   const results = await Promise.all([1, 2].map(() => request('/api/user/reset', { method: 'POST', body: { email: ' OWNER@EXAMPLE.TEST ', token, password: 'must-be-ignored' } }))); const good = results.filter((result) => result.json.success); assert.equal(good.length, 1); freshPassword = good[0].json.data; assert.match(freshPassword, /^[a-f\d]{12}$/u);
   assert.equal((await request('/api/user/self', { token: oldSession })).status, 401); assert.equal((await request('/api/user/login', { method: 'POST', body: { username: 'fixture-owner', password } })).status, 401);
   assert.equal((await request('/api/user/login', { method: 'POST', body: { username: 'fixture-owner', password: freshPassword } })).json.success, true); assert.equal((await request('/api/user/reset', { method: 'POST', body: { email: 'owner@example.test', token } })).json.success, false);
  });
  await suite.test('old reset link cannot change the password after email ownership changes', async () => {
   await request('/api/reset_password?email=owner@example.test'); const token = resetToken(); await db.query('UPDATE users SET email=$2 WHERE id=$1', [owner, 'changed@example.test']);
   assert.equal((await request('/api/user/reset', { method: 'POST', body: { email: 'owner@example.test', token } })).json.success, false); assert.equal((await request('/api/user/login', { method: 'POST', body: { username: 'fixture-owner', password: freshPassword } })).json.success, true);
  });
  await suite.test('ambiguous legacy email never selects an arbitrary account for reset', async () => {
   await db.query("INSERT INTO users(username,password_hash,email) VALUES('duplicate-one',$1,'Ambiguous@Example.Test'),('duplicate-two',$1,'ambiguous@example.test')", [await auth.hashPassword(password)]);
   assert.deepEqual((await request('/api/reset_password?email=ambiguous@example.test')).json, { success: true, message: '' }); assert.equal(captured.length, 0);
   assert.equal((await request('/api/user/reset', { method: 'POST', body: { email: 'ambiguous@example.test', token: 'a'.repeat(32) } })).json.success, false);
  });
  await suite.test('failed older mail delivery cannot invalidate a newer reset token', async () => {
   const transport = app.get(AccountMailService); const originalSend = transport.send; let enter; let release; const entered = new Promise((resolve) => { enter = resolve; }); const blocked = new Promise((resolve) => { release = resolve; }); let deliveries = 0;
   try {
    transport.send = async (message) => { captured.push(message); if (++deliveries === 1) { enter(); await blocked; throw new Error('old fixture delivery failed'); } };
    const first = request('/api/reset_password?email=changed@example.test'); await entered;
    await request('/api/reset_password?email=changed@example.test'); const token = resetToken(); release(); await first;
    const reset = await request('/api/user/reset', { method: 'POST', body: { email: 'changed@example.test', token } }); assert.equal(reset.json.success, true); freshPassword = reset.json.data;
   } finally { release?.(); transport.send = originalSend; }
  });
  await suite.test('password reset invalidates a pending second-factor login without disabling TOTP', async () => {
   await db.query('INSERT INTO two_fas(user_id,secret_ciphertext,is_enabled) VALUES($1,$2,true)', [owner, secrets.encrypt('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ')]);
   const login = await request('/api/user/login', { method: 'POST', body: { username: 'fixture-owner', password: freshPassword } }); assert.equal(login.json.data.require_verification, true);
   await request('/api/reset_password?email=changed@example.test'); const token = resetToken(); assert.equal((await request('/api/user/reset', { method: 'POST', body: { email: 'changed@example.test', token } })).json.success, true);
   const verification = await request('/api/user/login/verify', { method: 'POST', body: { flow_token: login.json.data.flow_token, code: '000000' } }); assert.equal(verification.json.success, false); assert.equal(verification.json.code, 'AUTH_FLOW_INVALID'); assert.equal((await db.query('SELECT is_enabled FROM two_fas WHERE user_id=$1', [owner])).rows[0].is_enabled, true);
  });
  await suite.test('email verification bucket allows two requests per thirty seconds', async () => {
   for (let index = 0; index < 2; index++) assert.notEqual((await request(`/api/verification?email=rate${index}@example.test`)).status, 429);
   assert.equal((await request('/api/verification?email=rate2@example.test')).status, 429);
  });
 } finally { await app?.close(); process.env.DATABASE_URL = source; await admin.query(`DROP SCHEMA "${schema}" CASCADE`); await admin.end(); }
});
