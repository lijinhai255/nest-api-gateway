import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import test from 'node:test';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Pool } from 'pg';
import { setTimeout as delay } from 'node:timers/promises';
const root = process.env.AUTH_RECOVERY_TEST_DIST ?? '../../dist';
const load = (path) => import(`${root}/${path}.js`);
const { AuthModule } = await load('modules/auth/auth.module'); const { UsersModule } = await load('modules/users/users.module'); const { RecoveryModule } = await load('modules/recovery/recovery.module');
const { AuthService } = await load('modules/auth/auth.service'); const { DatabaseService } = await load('infrastructure/database/database.service'); const { SecretsService, keyHash } = await load('common/secrets.service'); const { AccountMailService } = await load('modules/notifications/account-mail.service'); const { ApiErrorFilter } = await load('common/api-error.filter'); const { GO_OPTIONS_LOCK, writeGoOptions } = await load('infrastructure/settings/go-options');
/** 独立RFC6238计算，绑定操作使用真实TOTP proof而不是固定成功码。 */
function totp(secret) { const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = ''; for (const char of secret) bits += alphabet.indexOf(char).toString(2).padStart(5, '0'); const key = Buffer.from(bits.match(/.{8}/gu).map((byte) => parseInt(byte, 2))); const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000))); const mac = createHmac('sha1', key).update(counter).digest(); return String((mac.readUInt32BE(mac[19] & 15) & 0x7fffffff) % 1000000).padStart(6, '0'); }
class FixtureModule {} Module({ imports: [AuthModule, UsersModule, RecoveryModule] })(FixtureModule);
/** 原Go绑定证明/旧新邮箱/身份版本/重发及所有权竞争的真实HTTP、真实PG样本。 */
test('email binding uses scoped proofs and actor-bound expiring dual-mailbox flows', async (suite) => {
 const source = process.env.DATABASE_URL; const schema = `email_binding_${randomUUID().replaceAll('-', '')}`; const admin = new Pool({ connectionString: source, max: 1, connectionTimeoutMillis: 5000 }); await admin.query(`CREATE SCHEMA "${schema}"`); const scoped = new URL(source); scoped.searchParams.set('options', `-c search_path=${schema}`); process.env.DATABASE_URL = scoped.href; process.env.PUBLIC_ORIGIN = 'http://localhost:5173'; process.env.CRITICAL_RATE_LIMIT_ENABLE = 'true'; let app;
 try {
  app = await NestFactory.create(FixtureModule, { logger: false }); app.useGlobalFilters(new ApiErrorFilter()); await app.listen(0, '127.0.0.1'); const db = app.get(DatabaseService); const auth = app.get(AuthService); const secrets = app.get(SecretsService); const base = await app.getUrl(); const captured = []; let failAt = 0; let deliveries = 0;
  app.get(AccountMailService).send = async (message) => { if (++deliveries === failAt) throw new Error('fixture transport rejected'); captured.push(message); };
  const password = 'Email binding fixture password!'; const users = (await db.query("INSERT INTO users(username,password_hash,email,role) VALUES('email-owner',$1,'old@example.test',1),('email-other',$1,'',1),('email-root',$1,'',100) RETURNING id,username", [await auth.hashPassword(password)])).rows; const owner = Number(users.find((row) => row.username === 'email-owner').id); const other = Number(users.find((row) => row.username === 'email-other').id);
  const request = async (path, { method = 'GET', body, token, proof } = {}) => { const response = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', Origin: process.env.PUBLIC_ORIGIN, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(proof ? { 'X-Security-Proof': proof } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }); return { status: response.status, json: await response.json() }; };
  const login = async (username) => (await request('/api/user/login', { method: 'POST', body: { username, password } })).json.data.access_token;
  const ownerToken = await login('email-owner'); const otherToken = await login('email-other'); const rootToken = await login('email-root');
  const proof = async (token, email, factor) => { const response = await request('/api/verify', { method: 'POST', token, body: { method: factor ? '2fa' : 'password', scope: 'account.binding.bind', context: { provider: 'email', email }, ...(factor ? { code: totp(factor) } : { password }) } }); assert.equal(response.json.success, true, JSON.stringify(response.json)); return response.json.data.proof_token; };
  const start = async (token, email, factor) => request('/api/oauth/email/bind/start', { method: 'POST', token, proof: await proof(token, email, factor), body: { email } });
  const codeFor = (email) => captured.findLast((mail) => mail.to === email && /\b\d{6}\b/u.test(mail.html))?.html.match(/\b\d{6}\b/u)?.[0];
  const finish = (token, flow, email) => request('/api/oauth/email/bind', { method: 'POST', token, body: { flow_token: flow, new_code: codeFor(email), old_code: codeFor('old@example.test') } });
  const mutateFlow = async (token, work) => { const row = (await db.query('SELECT * FROM auth_flows WHERE token_hash=$1', [keyHash(token)])).rows[0]; const state = JSON.parse(secrets.decrypt(row.payload_ciphertext)); work(state); await db.query('UPDATE auth_flows SET payload_ciphertext=$2 WHERE id=$1', [row.id, secrets.encrypt(JSON.stringify(state))]); };
  suite.beforeEach(async () => { await db.query('DELETE FROM auth_throttles'); captured.length = 0; failAt = 0; deliveries = 0; });
  await suite.test('proof context is normalized, exact, and wrong target cannot burn a usable proof', async () => {
   const value = await proof(ownerToken, ' Case@Example.Test '); const wrong = await request('/api/oauth/email/bind/start', { method: 'POST', token: ownerToken, proof: value, body: { email: 'different@example.test' } }); assert.equal(wrong.json.code, 'SECURITY_PROOF_CONTEXT_MISMATCH'); assert.equal((await db.query('SELECT consumed_at FROM auth_proofs WHERE proof_hash=$1', [keyHash(value)])).rows[0].consumed_at, null);
   const audit = (await db.query("SELECT params_json FROM security_audit_events WHERE user_id=$1 AND event_key='user.binding_start' ORDER BY id DESC LIMIT 1", [owner])).rows[0]; assert.equal(audit?.params_json.success, false, 'Go audits authenticated failed binding attempts too');
   const good = await request('/api/oauth/email/bind/start', { method: 'POST', token: ownerToken, proof: value, body: { email: 'case@example.test' } }); assert.equal(good.json.success, true); assert.equal(good.json.data.old_email_required, true); assert.equal(good.json.data.current_email, '***@example.test'); assert.match(codeFor('case@example.test'), /^\d{6}$/u); assert.match(codeFor('old@example.test'), /^\d{6}$/u); assert.notEqual(codeFor('case@example.test'), codeFor('old@example.test'));
  });
  await suite.test('existing mailbox requires both codes, wrong attempts persist and five failures lock the flow', async () => {
   const flow = (await start(ownerToken, 'locked@example.test')).json.data.flow_token;
   for (let attempt = 1; attempt <= 5; attempt++) { const result = await request('/api/oauth/email/bind', { method: 'POST', token: ownerToken, body: { flow_token: flow, new_code: codeFor('locked@example.test') } }); assert.equal(result.json.success, false); assert.equal(result.json.code, attempt === 5 ? 'EMAIL_BINDING_LOCKED' : 'EMAIL_BINDING_CODE_INVALID'); }
   await mutateFlow(flow, (state) => { state.resend_at = 0; }); const resent = await request('/api/oauth/email/bind/resend', { method: 'POST', token: ownerToken, body: { flow_token: flow } }); assert.equal(resent.json.code, 'EMAIL_BINDING_LOCKED'); assert.equal((await finish(ownerToken, flow, 'locked@example.test')).json.success, false);
  });
  await suite.test('resend keeps deadline and failure count and invalidates both old codes', async () => {
   const begun = await start(ownerToken, 'resend@example.test'); const flow = begun.json.data.flow_token; const deadline = begun.json.data.expires_at; const oldNew = codeFor('resend@example.test'); const oldOld = codeFor('old@example.test');
   assert.equal((await request('/api/oauth/email/bind/resend', { method: 'POST', token: ownerToken, body: { flow_token: flow } })).json.code, 'EMAIL_BINDING_RESEND_WAIT');
   await mutateFlow(flow, (state) => { state.resend_at = 0; state.failed_attempts = 2; }); await db.query('DELETE FROM auth_throttles'); const resent = await request('/api/oauth/email/bind/resend', { method: 'POST', token: ownerToken, body: { flow_token: flow } }); assert.equal(resent.json.success, true); assert.equal(resent.json.data.expires_at, deadline);
   assert.equal((await request('/api/oauth/email/bind', { method: 'POST', token: ownerToken, body: { flow_token: flow, new_code: oldNew, old_code: oldOld } })).json.code, 'EMAIL_BINDING_CODE_INVALID');
   const state = JSON.parse(secrets.decrypt((await db.query('SELECT payload_ciphertext FROM auth_flows WHERE token_hash=$1', [keyHash(flow)])).rows[0].payload_ciphertext)); assert.equal(state.failed_attempts, 3);
  });
  await suite.test('partial dual-mail delivery consumes the whole flow', async () => {
   failAt = 2; const result = await start(ownerToken, 'partial@example.test'); assert.equal(result.json.success, false); assert.equal(result.json.code, 'EMAIL_BINDING_DELIVERY'); assert.equal(captured.length, 1); assert.ok((await db.query("SELECT consumed_at FROM auth_flows WHERE user_id=$1 AND purpose='email_binding' ORDER BY id DESC LIMIT 1", [owner])).rows[0].consumed_at);
  });
  await suite.test('flow is bound to owner and browser actor, expired flow is unusable', async () => {
   const begun = await start(ownerToken, 'ownership@example.test'); const flow = begun.json.data.flow_token;
   assert.equal((await finish(otherToken, flow, 'ownership@example.test')).json.success, false); const otherSession = await login('email-owner'); assert.equal((await finish(otherSession, flow, 'ownership@example.test')).json.success, false);
   await db.query("UPDATE auth_flows SET expires_at=now()-interval '1 second' WHERE token_hash=$1", [keyHash(flow)]); assert.equal((await finish(ownerToken, flow, 'ownership@example.test')).json.success, false);
  });
  await suite.test('empty original mailbox needs only new code and success does not rotate a browser session', async () => {
   const begun = await start(otherToken, 'first@example.test'); const flow = begun.json.data.flow_token; assert.equal(begun.json.data.old_email_required, false); assert.equal(captured.length, 1);
   const result = await finish(otherToken, flow, 'first@example.test'); assert.equal(result.json.success, true); assert.equal(result.json.data.access_token, undefined); assert.equal((await request('/api/user/self', { token: otherToken })).json.data.email, 'first@example.test'); assert.equal((await finish(otherToken, flow, 'first@example.test')).json.success, false);
  });
  await suite.test('concurrent mailbox claims are serialized and Go admin profile writes cannot assign a reserved address', async () => {
   const first = await start(ownerToken, 'race@example.test'); const ownerCodes = { new_code: codeFor('race@example.test'), old_code: codeFor('old@example.test') }; await db.query('DELETE FROM auth_throttles'); const second = await start(otherToken, 'race@example.test'); const otherCodes = { new_code: codeFor('race@example.test'), old_code: codeFor('first@example.test') };
   const results = await Promise.all([{ token: ownerToken, flow: first.json.data.flow_token, codes: ownerCodes }, { token: otherToken, flow: second.json.data.flow_token, codes: otherCodes }].map(({ token, flow, codes }) => request('/api/oauth/email/bind', { method: 'POST', token, body: { flow_token: flow, ...codes } }))); assert.equal(results.filter((result) => result.json.success).length, 1); assert.equal((await db.query("SELECT count(*) FROM users WHERE email='race@example.test'")).rows[0].count, '1');
   // Go cleanUser丢弃email，成功无data；不能通过管理创建抢占专属绑定流程已占的邮箱。
   const create = await request('/api/user/', { method: 'POST', token: rootToken, body: { username: 'no-duplicate', password, email: 'RACE@EXAMPLE.TEST' } }); assert.equal(create.status, 200); assert.deepEqual(create.json, { success: true, message: '' }); assert.equal((await db.query("SELECT email FROM users WHERE username='no-duplicate'")).rows[0].email, ''); assert.equal((await db.query("SELECT count(*) FROM users WHERE lower(email)='race@example.test'")).rows[0].count, '1');
   // targetCreation是实际创建成功信封，target通过本轮唯一用户名读取，不用不存在的data.id。
   const targetCreation = await request('/api/user/', { method: 'POST', token: rootToken, body: { username: 'update-target', password } }); assert.deepEqual(targetCreation.json, { success: true, message: '' });
   const target = (await db.query("SELECT id,username,email FROM users WHERE username='update-target'")).rows[0]; assert.ok(target);
   const update = await request('/api/user/', { method: 'PUT', token: rootToken, body: { id: Number(target.id), username: target.username, email: 'RACE@EXAMPLE.TEST' } }); assert.equal(update.status, 200); assert.deepEqual(update.json, { success: true, message: '' }); assert.equal((await db.query('SELECT email FROM users WHERE id=$1', [target.id])).rows[0].email, ''); assert.equal((await db.query("SELECT count(*) FROM users WHERE lower(email)='race@example.test'")).rows[0].count, '1');
  });
  await suite.test('PAT binding remains PAT-bound and never mints a browser session', async () => {
   const pat = 'nap_' + 'A'.repeat(43); await db.query("INSERT INTO user_access_tokens(user_id,name,token_hash,token_hint,scopes,expires_at,created_at) VALUES($1,'binding fixture',$2,'AAAA',$3::jsonb,0,$4)", [other, keyHash(pat), JSON.stringify(['account_security:write']), Math.floor(Date.now() / 1000)]);
   const sessions = (await db.query('SELECT count(*) FROM auth_sessions')).rows[0].count; const previous = (await db.query('SELECT email FROM users WHERE id=$1', [other])).rows[0].email;
   const begun = await start(pat, 'pat@example.test'); assert.equal(begun.json.success, true); const flow = begun.json.data.flow_token;
   assert.equal((await request('/api/oauth/email/bind', { method: 'POST', token: otherToken, body: { flow_token: flow, new_code: codeFor('pat@example.test'), old_code: codeFor(previous) } })).json.success, false);
   const result = await request('/api/oauth/email/bind', { method: 'POST', token: pat, body: { flow_token: flow, new_code: codeFor('pat@example.test'), old_code: codeFor(previous) } }); assert.equal(result.json.success, true); assert.equal(result.json.data.access_token, undefined); assert.equal((await db.query('SELECT count(*) FROM auth_sessions')).rows[0].count, sessions);
  });
  await suite.test('revoked actor cannot create a flow after proof consumption while waiting for email ownership', async () => {
   const user = (await db.query("INSERT INTO users(username,password_hash) VALUES('revoked-binding',$1) RETURNING id", [await auth.hashPassword(password)])).rows[0]; const token = await login('revoked-binding'); const email = 'fenced@example.test'; const value = await proof(token, email); const blocker = await admin.connect(); let running;
   try {
    await blocker.query('BEGIN'); await blocker.query('SELECT pg_advisory_xact_lock(hashtextextended($1,739201020))', [email]);
    running = request('/api/oauth/email/bind/start', { method: 'POST', token, proof: value, body: { email } }); let consumed = false;
    for (let attempt = 0; attempt < 100; attempt++) { consumed = Boolean((await db.query('SELECT consumed_at FROM auth_proofs WHERE proof_hash=$1', [keyHash(value)])).rows[0].consumed_at); if (consumed) break; await delay(10); }
    assert.equal(consumed, true); await db.query('UPDATE auth_sessions SET revoked=true WHERE user_id=$1', [user.id]); await blocker.query('COMMIT'); assert.equal((await running).status, 401); assert.equal((await db.query("SELECT count(*) FROM auth_flows WHERE user_id=$1 AND purpose='email_binding'", [user.id])).rows[0].count, '0');
    const fresh = await login('revoked-binding'); assert.equal((await request('/api/oauth/email/bind/start', { method: 'POST', token: fresh, proof: value, body: { email } })).json.success, false);
   } finally { await blocker.query('ROLLBACK'); blocker.release(); if (running) await running; }
  });
  await suite.test('root revoked during real password hashing cannot create another account', async () => {
   const rootUser = users.find((row) => row.username === 'email-root'); const token = rootToken; const originalHash = auth.hashPassword.bind(auth); let enter; let release; const entered = new Promise((resolve) => { enter = resolve; }); const blocked = new Promise((resolve) => { release = resolve; }); let running;
   try {
    // 只阻塞真实Argon2计算结束与事务开始之间，不伪造认证或密码派生结果。
    auth.hashPassword = async (value) => { const result = await originalHash(value); enter(); await blocked; return result; };
    running = request('/api/user/', { method: 'POST', token, body: { username: 'fenced-child', password, email: 'fenced-child@example.test' } }); await entered; await db.query('UPDATE auth_sessions SET revoked=true WHERE user_id=$1', [rootUser.id]); release(); assert.equal((await running).status, 401); assert.equal((await db.query("SELECT count(*) FROM users WHERE username='fenced-child'")).rows[0].count, '0');
   } finally { release?.(); auth.hashPassword = originalHash; if (running) await running; }
  });
  await suite.test('two-factor proof skips old code, locked factor rejects pending flow, and notification errors are truthful', async () => {
   const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; await db.query('INSERT INTO two_fas(user_id,secret_ciphertext,is_enabled) VALUES($1,$2,true)', [owner, secrets.encrypt(secret)]);
   const begun = await start(ownerToken, 'factor@example.test', secret); assert.equal(begun.json.data.old_email_required, false); await db.query("UPDATE two_fas SET locked_until=now()+interval '5 minutes' WHERE user_id=$1", [owner]); assert.equal((await finish(ownerToken, begun.json.data.flow_token, 'factor@example.test')).json.success, false); await db.query('UPDATE two_fas SET locked_until=NULL WHERE user_id=$1', [owner]);
   failAt = deliveries + 1; const result = await finish(ownerToken, begun.json.data.flow_token, 'factor@example.test'); assert.equal(result.json.success, true); assert.equal(result.json.data.notification_warning, true); assert.equal((await request('/api/user/self', { token: ownerToken })).json.data.email, 'factor@example.test');
  });
 } finally { await app?.close(); process.env.DATABASE_URL = source; await admin.query(`DROP SCHEMA "${schema}" CASCADE`); await admin.end(); }
});
