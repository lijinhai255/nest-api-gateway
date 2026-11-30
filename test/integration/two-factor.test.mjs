import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import test from 'node:test';
// HTTP契约fixture使用Go默认关键请求配置；独立critical-rate-limit测试覆盖环境覆盖/禁用。
const criticalDefaults = { CRITICAL_RATE_LIMIT_ENABLE: 'true', CRITICAL_RATE_LIMIT: '20', CRITICAL_RATE_LIMIT_DURATION: '1200' };
const originalCritical = Object.fromEntries(Object.keys(criticalDefaults).map((name) => [name, process.env[name]]));
Object.assign(process.env, criticalDefaults);
test.after(() => { for (const name of Object.keys(criticalDefaults)) { if (originalCritical[name] === undefined) delete process.env[name]; else process.env[name] = originalCritical[name]; } });

import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Pool } from 'pg';
const compiledRoot = process.env.SECURITY_TEST_DIST ?? '../../dist';
const { AuthModule } = await import(`${compiledRoot}/modules/auth/auth.module.js`);
const { UsersModule } = await import(`${compiledRoot}/modules/users/users.module.js`);
const { ApiErrorFilter } = await import(`${compiledRoot}/common/api-error.filter.js`);
class TwoFactorTestModule {}
Module({ imports: [AuthModule, UsersModule] })(TwoFactorTestModule);

/** 独立RFC6238计算器；固定向量防止测试和实现共享错误算法。 */
function codeFor(secret, unix = Math.floor(Date.now() / 1000)) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = '';
  for (const char of secret) bits += alphabet.indexOf(char).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g).map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(Math.floor(unix / 30)));
  const hash = createHmac('sha1', key).update(counter).digest(); const offset = hash[19] & 15;
  return String((hash.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
assert.equal(codeFor('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 59), '287082');

/** 真实HTTP/PG执行setup→登录挑战→恢复码→禁用，不使用固定成功OTP或伪造空状态。 */
test('Go TOTP enrollment recovery login challenge and factor policy', async (suite) => {
  const originalURL = process.env.DATABASE_URL; const admin = new Pool({ connectionString: originalURL });
  const schema = `twofa_${randomUUID().replaceAll('-', '')}`; await admin.query(`CREATE SCHEMA "${schema}"`);
  const scoped = new URL(originalURL); scoped.searchParams.set('options', `-c search_path=${schema}`);
  process.env.DATABASE_URL = scoped.href; process.env.PUBLIC_ORIGIN = 'http://127.0.0.1:5173';
  let app;
  try {
    app = await NestFactory.create(TwoFactorTestModule, { logger: false }); app.useGlobalFilters(new ApiErrorFilter()); await app.listen(0, '127.0.0.1');
    const { DatabaseService } = await import(`${compiledRoot}/infrastructure/database/database.service.js`);
    const { AuthService } = await import(`${compiledRoot}/modules/auth/auth.service.js`);
    const db = app.get(DatabaseService); const auth = app.get(AuthService); const base = await app.getUrl();
    const password = 'Two factor fixture 2026!';
    const rows = await db.query("INSERT INTO users(username,password_hash,role) VALUES('root',$1,100),('factor-user',$1,1) RETURNING id,username", [await auth.hashPassword(password)]);
    const owner = Number(rows.rows.find((row) => row.username === 'factor-user').id);
    suite.beforeEach(async () => { await db.query('DELETE FROM auth_throttles'); });
    const request = async (path, { method = 'GET', body, token, proof } = {}) => {
      const response = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', Origin: process.env.PUBLIC_ORIGIN, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(proof ? { 'X-Security-Proof': proof } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: response.status, body: await response.json(), cookies: response.headers.getSetCookie() };
    };
    const login = async (username = 'factor-user') => request('/api/user/login', { method: 'POST', body: { username, password } });
    let current = (await login()).body.data; const other = (await login()).body.data; const root = (await login('root')).body.data;
    const verify = async (scope, context = {}, method = 'password', code) => request('/api/verify', { method: 'POST', token: current.access_token, body: { scope, context, method, ...(method === 'password' ? { password } : { code }) } });
    const proofFor = async (scope, method = 'password', code) => { const response = await verify(scope, {}, method, code); assert.equal(response.body.success, true); return response.body.data.proof_token; };
    let setup;
    await suite.test('status is truthful and channel secrets never fall back to password without a factor', async () => {
      assert.deepEqual((await request('/api/user/2fa/status', { token: current.access_token })).body.data, { enabled: false, locked: false });
      const methods = await request('/api/verify/methods?scope=channel.key.read', { token: root.access_token });
      assert.deepEqual(methods.body.data.methods, []);
      const forbidden = await request('/api/verify', { method: 'POST', token: root.access_token, body: { scope: 'channel.key.read', context: { channel_id: 1 }, method: 'password', password } });
      assert.equal(forbidden.body.success, false); assert.equal(forbidden.body.code, 'SECURITY_PROOF_METHOD_MISMATCH');
    });
    await suite.test('setup requires owned proof and returns real encrypted enrollment state exactly once', async () => {
      assert.equal((await request('/api/user/2fa/setup', { method: 'POST', token: current.access_token })).status, 403);
      const result = await request('/api/user/2fa/setup', { method: 'POST', token: current.access_token, proof: await proofFor('2fa.setup') });
      assert.equal(result.body.success, true); setup = result.body.data;
      assert.match(setup.secret, /^[A-Z2-7]{32}$/u); assert.ok(setup.qr_code_data.startsWith('otpauth://totp/'));
      assert.equal(setup.backup_codes.length, 4); assert.ok(setup.backup_codes.every((code) => /^[A-Z0-9]{4}-[A-Z0-9]{4}$/u.test(code)));
      assert.ok(setup.expires_at > Date.now()/1000 && setup.expires_at <= Date.now()/1000 + 301);
      const persisted = (await db.query('SELECT secret_ciphertext FROM two_fas WHERE user_id=$1', [owner])).rows[0];
      assert.ok(!JSON.stringify(persisted).includes(setup.secret));
      const hashes = (await db.query('SELECT code_hash FROM two_fa_backup_codes WHERE user_id=$1', [owner])).rows;
      assert.equal(hashes.length, 4); assert.ok(hashes.every((row) => /^\$2[aby]\$10\$/u.test(row.code_hash)));
      assert.ok(!JSON.stringify(hashes).includes(setup.backup_codes[0]));
    });
    assert.ok(setup, 'Enrollment must exist before completing concrete factor ceremonies');
    await suite.test('restarting or expiring setup invalidates the previous actor flow', async () => {
      const previous = setup;
      setup = (await request('/api/user/2fa/setup', { method: 'POST', token: current.access_token, proof: await proofFor('2fa.setup') })).body.data;
      assert.notEqual(setup.secret, previous.secret);
      assert.equal((await request('/api/user/2fa/enable', { method: 'POST', token: current.access_token, body: { flow_token: previous.flow_token, code: codeFor(previous.secret) } })).status, 409);
      await db.query("UPDATE auth_flows SET expires_at=now()-interval '1 second' WHERE user_id=$1 AND purpose='2fa_setup' AND consumed_at IS NULL", [owner]);
      assert.equal((await request('/api/user/2fa/enable', { method: 'POST', token: current.access_token, body: { flow_token: setup.flow_token, code: codeFor(setup.secret) } })).status, 409);
      setup = (await request('/api/user/2fa/setup', { method: 'POST', token: current.access_token, proof: await proofFor('2fa.setup') })).body.data;
    });
    await suite.test('enrollment binds the actor flow and rejects backup codes as activation proof', async () => {
      const foreign = await request('/api/user/2fa/enable', { method: 'POST', token: other.access_token, body: { flow_token: setup.flow_token, code: codeFor(setup.secret) } });
      assert.equal(foreign.status, 409); assert.equal(foreign.body.code, 'TWOFA_SETUP_INVALID');
      const backup = await request('/api/user/2fa/enable', { method: 'POST', token: current.access_token, body: { flow_token: setup.flow_token, code: setup.backup_codes[0] } });
      assert.equal(backup.body.success, false); assert.equal(backup.body.code, 'TWOFA_CODE_INVALID');
      const result = await request('/api/user/2fa/enable', { method: 'POST', token: current.access_token, body: { flow_token: setup.flow_token, code: codeFor(setup.secret) } });
      assert.equal(result.body.success, true); const previous = current; current = result.body.data;
      assert.ok(current.access_token); assert.ok(result.cookies.some((cookie) => cookie.startsWith('new_api_refresh=')));
      assert.equal((await request('/api/user/self', { token: previous.access_token })).status, 401);
      assert.equal((await request('/api/user/self', { token: other.access_token })).status, 401);
      assert.deepEqual((await request('/api/user/2fa/status', { token: current.access_token })).body.data, { enabled: true, locked: false, backup_codes_remaining: 4 });
    });
    await suite.test('an enrolled factor prevents password fallback and locks after five failures', async () => {
      const methods = await request('/api/verify/methods?scope=account.password.change', { token: current.access_token });
      assert.deepEqual(methods.body.data.methods, [{ method: '2fa', available: true }]);
      assert.equal((await verify('account.password.change')).body.code, 'SECURITY_PROOF_METHOD_MISMATCH');
      await db.query('DELETE FROM auth_throttles');
      for (let index = 0; index < 5; index++) assert.equal((await verify('account.password.change', {}, '2fa', 'invalid-code')).body.code, 'SECURITY_VERIFICATION_FAILED');
      const status = (await request('/api/user/2fa/status', { token: current.access_token })).body.data;
      assert.equal(status.locked, true);
      assert.equal((await verify('account.password.change', {}, '2fa', codeFor(setup.secret))).body.code, 'SECURITY_VERIFICATION_LOCKED');
      await db.query("UPDATE two_fas SET locked_until=now()-interval '1 second' WHERE user_id=$1", [owner]);
      await db.query('DELETE FROM auth_throttles');
      assert.equal((await verify('account.password.change', {}, '2fa', codeFor(setup.secret))).body.success, true);
      assert.equal(Number((await db.query('SELECT failed_attempts FROM two_fas WHERE user_id=$1', [owner])).rows[0].failed_attempts), 0);
    });
    await suite.test('password login returns a version-bound challenge and backup codes are atomic one-use credentials', async () => {
      const challenge = await login(); assert.equal(challenge.body.data.require_verification, true); assert.equal(challenge.cookies.length, 0); assert.equal(challenge.body.data.access_token, undefined);
      const flow = challenge.body.data.flow_token;
      const outcomes = await Promise.all([1, 2].map(() => request('/api/user/login/2fa', { method: 'POST', body: { flow_token: flow, code: setup.backup_codes[0].toLowerCase().replace('-', '') } })));
      assert.equal(outcomes.filter((response) => response.body.success).length, 1);
      const signed = outcomes.find((response) => response.body.success); current = signed.body.data;
      const replay = await request('/api/user/login/verify', { method: 'POST', body: { flow_token: flow, code: codeFor(setup.secret) } });
      assert.equal(replay.body.success, false); assert.equal(replay.body.code, 'AUTH_FLOW_INVALID');
      assert.equal((await request('/api/user/2fa/status', { token: current.access_token })).body.data.backup_codes_remaining, 3);
      assert.equal((await verify('account.password.change', {}, '2fa', setup.backup_codes[0])).body.code, 'SECURITY_VERIFICATION_FAILED');
    });
    await suite.test('PAT recovery rotation requires numeric TOTP and never mints browser credentials', async () => {
      const stale = (await login()).body.data;
      assert.equal((await verify('2fa.backup_codes.regenerate', {}, '2fa', setup.backup_codes[1])).body.code, 'SECURITY_VERIFICATION_FAILED');
      const grant = { scopes: ['account_security:read', 'account_security:write', 'profile:read'], expires_at: 0 };
      const issuance = await verify('access_token.generate', grant, '2fa', codeFor(setup.secret)); assert.equal(issuance.body.success, true);
      const personal = (await request('/api/user/access_tokens', { method: 'POST', token: current.access_token, proof: issuance.body.data.proof_token, body: { name: 'TOTP security fixture', ...grant } })).body.data;
      const verified = await request('/api/verify', { method: 'POST', token: personal.token, body: { method: '2fa', code: codeFor(setup.secret), scope: '2fa.backup_codes.regenerate', context: {} } });
      assert.equal(verified.body.success, true);
      const result = await request('/api/user/2fa/backup_codes', { method: 'POST', token: personal.token, proof: verified.body.data.proof_token });
      assert.equal(result.body.success, true); assert.equal(result.body.data.backup_codes.length, 4); assert.equal(result.body.data.access_token, undefined); assert.equal(result.cookies.length, 0);
      assert.equal((await request('/api/user/self', { token: current.access_token })).status, 401);
      assert.equal((await request('/api/user/self', { token: personal.token })).status, 200);
      const rejected = await request('/api/user/login/verify', { method: 'POST', body: { flow_token: stale.flow_token, code: codeFor(setup.secret) } });
      assert.equal(rejected.body.success, false); assert.equal(rejected.body.code, 'AUTH_FLOW_INVALID');
      const fresh = (await login()).body.data;
      current = (await request('/api/user/login/verify', { method: 'POST', body: { flow_token: fresh.flow_token, code: codeFor(setup.secret) } })).body.data;
      assert.equal((await request('/api/user/2fa/status', { token: current.access_token })).body.data.backup_codes_remaining, 4);
      setup.backup_codes = result.body.data.backup_codes;
    });
    await suite.test('disabling uses factor proof rotates the session and removes stored credentials', async () => {
      const proof = await proofFor('2fa.disable', '2fa', setup.backup_codes[0]);
      const result = await request('/api/user/2fa/disable', { method: 'POST', token: current.access_token, proof });
      assert.equal(result.body.success, true); current = result.body.data;
      assert.deepEqual((await request('/api/user/2fa/status', { token: current.access_token })).body.data, { enabled: false, locked: false });
      assert.equal(Number((await db.query('SELECT count(*) AS count FROM two_fa_backup_codes WHERE user_id=$1', [owner])).rows[0].count), 0);
      assert.ok((await login()).body.data.access_token);
    });
    await suite.test('administrator reset uses target-bound proof and reports real enrollment statistics', async () => {
      assert.deepEqual((await request('/api/user/2fa/stats', { token: root.access_token })).body.data, { total_users: 2, enabled_users: 0, enabled_rate: '0.0%' });
      assert.equal((await request('/api/user/2fa/stats', { token: current.access_token })).status, 403);
      const pending = (await request('/api/user/2fa/setup', { method: 'POST', token: current.access_token, proof: await proofFor('2fa.setup') })).body.data;
      current = (await request('/api/user/2fa/enable', { method: 'POST', token: current.access_token, body: { flow_token: pending.flow_token, code: codeFor(pending.secret) } })).body.data;
      assert.equal((await request('/api/user/2fa/stats', { token: root.access_token })).body.data.enabled_rate, '50.0%');
      const authorization = await request('/api/verify', { method: 'POST', token: root.access_token, body: { method: 'password', password, scope: 'admin.user.2fa.disable', context: { user_id: owner } } });
      assert.equal(authorization.body.success, true);
      const reset = await request(`/api/user/${owner}/2fa`, { method: 'DELETE', token: root.access_token, proof: authorization.body.data.proof_token });
      assert.equal(reset.body.success, true); assert.equal((await request('/api/user/self', { token: current.access_token })).status, 401);
      assert.equal((await request('/api/user/2fa/stats', { token: root.access_token })).body.data.enabled_users, 0);
      assert.ok((await login()).body.data.access_token);
    });
  } finally { await app?.close(); await admin.query(`DROP SCHEMA "${schema}" CASCADE`); await admin.end(); process.env.DATABASE_URL = originalURL; }
});

/** 方法可用性在签发后也会变化；锁定factor不能消费签发时有效的旧proof。 */
test('a locked factor cannot authorize an earlier unconsumed proof', async () => {
  const originalURL = process.env.DATABASE_URL; const admin = new Pool({ connectionString: originalURL });
  const schema = `twofa_proof_${randomUUID().replaceAll('-', '')}`; await admin.query(`CREATE SCHEMA "${schema}"`);
  const scoped = new URL(originalURL); scoped.searchParams.set('options', `-c search_path=${schema}`);
  process.env.DATABASE_URL = scoped.href; process.env.PUBLIC_ORIGIN = 'http://127.0.0.1:5173'; let app;
  try {
    app = await NestFactory.create(TwoFactorTestModule, { logger: false }); app.useGlobalFilters(new ApiErrorFilter()); await app.listen(0, '127.0.0.1');
    const { DatabaseService } = await import(`${compiledRoot}/infrastructure/database/database.service.js`);
    const { AuthService } = await import(`${compiledRoot}/modules/auth/auth.service.js`);
    const { SecretsService } = await import(`${compiledRoot}/common/secrets.service.js`);
    const { verifyAccountPassword } = await import(`${compiledRoot}/modules/auth/account-password.js`);
    const db = app.get(DatabaseService); const auth = app.get(AuthService); const secrets = app.get(SecretsService); const base = await app.getUrl(); const password = 'Locked factor fixture!';
    const owner = Number((await db.query("INSERT INTO users(username,password_hash) VALUES('locked-user',$1) RETURNING id", [await auth.hashPassword(password)])).rows[0].id);
    const request = async (path, body, token, proof, method = 'POST') => {
      const response = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', Origin: process.env.PUBLIC_ORIGIN, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(proof ? { 'X-Security-Proof': proof } : {}) }, body: JSON.stringify(body) }); return { status: response.status, body: await response.json() };
    };
    const native = (await request('/api/user/login', { username: 'locked-user', password })).body.data;
    const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
    await db.query('INSERT INTO two_fas(user_id,secret_ciphertext,is_enabled) VALUES($1,$2,true)', [owner, secrets.encrypt(secret)]);
    const verification = await request('/api/verify', { method: '2fa', scope: 'account.password.change', context: {}, code: codeFor(secret) }, native.access_token);
    assert.equal(verification.body.success, true); const proof = verification.body.data.proof_token;
    await db.query("UPDATE two_fas SET failed_attempts=5,locked_until=now()+interval '5 minutes' WHERE user_id=$1", [owner]);
    const changed = await request('/api/user/self', { original_password: password, password: 'Changed while locked!' }, native.access_token, proof, 'PUT');
    assert.equal(changed.body.success, false); assert.equal(changed.status, 403); assert.equal(changed.body.code, 'SECURITY_METHOD_UNAVAILABLE');
    const stored = (await db.query('SELECT password_hash FROM users WHERE id=$1', [owner])).rows[0].password_hash;
    assert.equal(await verifyAccountPassword(password, stored), true);
    assert.equal((await db.query('SELECT consumed_at IS NULL AS untouched FROM auth_proofs WHERE user_id=$1', [owner])).rows[0].untouched, true);
    // Go security-verification用户桶限制20次/20分钟；setup/enable不能有无限OTP尝试。
    await db.query('DELETE FROM auth_throttles');
    for (let index = 0; index < 20; index++) assert.equal((await request('/api/user/2fa/enable', {}, native.access_token)).status, 409);
    assert.equal((await request('/api/user/2fa/enable', {}, native.access_token)).status, 429);

  } finally { await app?.close(); await admin.query(`DROP SCHEMA "${schema}" CASCADE`); await admin.end(); process.env.DATABASE_URL = originalURL; }
});

/** 管理员重置密码必须推进认证版本，不让旧密码已经取得的第二因子flow继续生效。 */
test('administrator password reset fences pending second-factor login flows', async () => {
  const originalURL = process.env.DATABASE_URL; const admin = new Pool({ connectionString: originalURL });
  const schema = `twofa_reset_${randomUUID().replaceAll('-', '')}`; await admin.query(`CREATE SCHEMA "${schema}"`);
  const scoped = new URL(originalURL); scoped.searchParams.set('options', `-c search_path=${schema}`);
  process.env.DATABASE_URL = scoped.href; process.env.PUBLIC_ORIGIN = 'http://127.0.0.1:5173'; let app;
  try {
    app = await NestFactory.create(TwoFactorTestModule, { logger: false }); app.useGlobalFilters(new ApiErrorFilter()); await app.listen(0, '127.0.0.1');
    const { DatabaseService } = await import(`${compiledRoot}/infrastructure/database/database.service.js`);
    const { AuthService } = await import(`${compiledRoot}/modules/auth/auth.service.js`);
    const { SecretsService } = await import(`${compiledRoot}/common/secrets.service.js`);
    const db = app.get(DatabaseService); const auth = app.get(AuthService); const secrets = app.get(SecretsService); const base = await app.getUrl(); const password = 'Reset flow fixture!';
    const users = (await db.query("INSERT INTO users(username,password_hash,role) VALUES('root',$1,100),('reset-user',$1,1) RETURNING id,username", [await auth.hashPassword(password)])).rows;
    const owner = Number(users.find((row) => row.username === 'reset-user').id);
    const request = async (path, body, token, proof, method = 'POST') => {
      const response = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', Origin: process.env.PUBLIC_ORIGIN, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(proof ? { 'X-Security-Proof': proof } : {}) }, body: JSON.stringify(body) }); return { status: response.status, body: await response.json() };
    };
    const root = (await request('/api/user/login', { username: 'root', password })).body.data;
    const native = (await request('/api/user/login', { username: 'reset-user', password })).body.data;
    const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
    await db.query('INSERT INTO two_fas(user_id,secret_ciphertext,is_enabled) VALUES($1,$2,true)', [owner, secrets.encrypt(secret)]);
    const challenge = (await request('/api/user/login', { username: 'reset-user', password })).body.data;
    const proof = (await request('/api/verify', { method: 'password', password, scope: 'admin.user.update', context: { user_id: owner } }, root.access_token)).body.data.proof_token;
    // Go管理更新需显式username；保留原group，仅密码变化推进版本，成功信封不含data。
    const reset = await request('/api/user', { id: owner, username: 'reset-user', group: 'default', password: 'Reset8!!' }, root.access_token, proof, 'PUT');
    assert.equal(reset.status, 200); assert.deepEqual(reset.body, { success: true, message: '' });
    const stale = await request('/api/user/login/verify', { flow_token: challenge.flow_token, code: codeFor(secret) });
    assert.equal(stale.body.success, false); assert.equal(stale.body.code, 'AUTH_FLOW_INVALID');
    assert.equal((await fetch(base + '/api/user/self', { headers: { Authorization: `Bearer ${native.access_token}` } })).status, 401);
    const fresh = (await request('/api/user/login', { username: 'reset-user', password: 'Reset8!!' })).body.data;
    assert.equal(fresh.require_verification, true);
    assert.equal((await request('/api/user/login/verify', { flow_token: fresh.flow_token, code: codeFor(secret) })).body.success, true);
    // 禁用再启用也必须永久废弃旧密码已取得的第二因子flow，不能只撤销现有session。
    const beforeStatus = (await request('/api/user/login', { username:'reset-user',password:'Reset8!!' })).body.data;
    for (const action of ['disable','enable']) {
      const statusProof=(await request('/api/verify',{method:'password',password,scope:'admin.user.manage',context:{user_id:owner,action}},root.access_token)).body.data.proof_token;
      assert.equal((await request('/api/user/manage',{id:owner,action},root.access_token,statusProof)).body.success,true);
    }
    const staleStatus=await request('/api/user/login/verify',{flow_token:beforeStatus.flow_token,code:codeFor(secret)});
    assert.equal(staleStatus.body.success,false); assert.equal(staleStatus.body.code,'AUTH_FLOW_INVALID');
  } finally { await app?.close(); await admin.query(`DROP SCHEMA "${schema}" CASCADE`); await admin.end(); process.env.DATABASE_URL = originalURL; }
});
