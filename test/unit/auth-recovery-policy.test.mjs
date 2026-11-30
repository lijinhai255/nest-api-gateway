import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
const root = process.env.AUTH_RECOVERY_TEST_DIST ?? '../../dist';
const { AuthService } = await import(`${root}/modules/auth/auth.service.js`);
// 合成行仅包含白名单测试需要的字段；秘密哨兵不对应实际账号。
const row = { id: '7', username: 'fixture', display_name: 'fixture', role: 1, status: 1, quota: '100', used_quota: '3', request_count: '1', group_name: 'default', aff_count: '2', aff_quota: '123', aff_history_quota: '456', password_hash: 'must-not-leak', access_token: 'must-not-leak', setting: '{}' };
// 显式固定来源，使单测不读取本地.env或连接数据库。
process.env.PUBLIC_ORIGIN = 'http://localhost:5173';
/** 白名单必须包含真实邀请统计，但不能顺带暴露数据库凭证。 */
test('profile serializes safe affiliate balances without exposing credentials', () => {
 const auth = new AuthService({}, {}, {});
 const user = auth.serializeUser(row);
 assert.deepEqual([user.aff_count, user.aff_quota, user.aff_history_quota], [2, 123, 456]);
 assert.equal(user.password_hash, undefined); assert.equal(user.access_token, undefined);
 for (const field of ['aff_count', 'aff_quota', 'aff_history_quota']) assert.throws(() => auth.serializeUser({ ...row, [field]: '9007199254740992' }), /Unsafe database integer/u);
});
/** 登录开关来自当前加密设置，关闭时不得读取用户密码或创建会话。 */
test('password login disabled setting rejects before credential lookup', async () => {
 let credentialQueries = 0;
 const db = { query: async (sql) => { if (sql.includes('gateway_settings')) return { rows: [{ key: 'go.option.PasswordLoginEnabled', value: { ciphertext: 'false-fixture' } }] }; credentialQueries++; return { rows: [] }; } };
 const auth = new AuthService(db, {}, { check: async () => undefined }, { decrypt: () => 'false' });
 await assert.rejects(auth.login({ headers: { origin: process.env.PUBLIC_ORIGIN } }, {}, { username: 'fixture', password: 'fixture-password' }), (error) => error.getStatus?.() === 200 && error.getResponse()?.message === 'Password login has been disabled by administrator');
 assert.equal(credentialQueries, 0);
});
/** 同一进程必须观察设置变更；未保存开关按Go默认true继续身份校验。 */
test('login setting is read on every attempt and missing setting remains enabled', async () => {
 let setting = 'false'; let credentialQueries = 0;
 const db = { query: async (sql) => { if (sql.includes('gateway_settings')) return { rows: setting === undefined ? [] : [{ key: 'go.option.PasswordLoginEnabled', value: { ciphertext: setting } }] }; credentialQueries++; return { rows: [] }; } };
 const auth = new AuthService(db, {}, { check: async () => undefined }, { decrypt: (value) => value });
 const req = { headers: { origin: process.env.PUBLIC_ORIGIN } };
 await assert.rejects(auth.login(req, {}, { username: 'fixture', password: 'fixture-password' }), (error) => error.getStatus?.() === 200);
 for (setting of ['true', undefined]) await assert.rejects(auth.login(req, {}, { username: 'fixture', password: 'fixture-password' }), (error) => error.getStatus?.() === 401);
 assert.equal(credentialQueries, 2);
});
/** Go持久选项只把字面true视为开启，导入的空值/旧非规范值不能使认证开关失效。 */
test('persisted non-true Go login flags fail closed instead of enabling password login', async () => {
 for (const value of ['', '0', '1', 'FALSE', 'yes']) {
  let credentials = 0; const db = { query: async (sql) => { if (sql.includes('gateway_settings')) return { rows: [{ key: 'go.option.PasswordLoginEnabled', value: { ciphertext: value } }] }; credentials++; return { rows: [] }; } };
  const auth = new AuthService(db, {}, { check: async () => undefined }, { decrypt: (text) => text });
  await assert.rejects(auth.login({ headers: { origin: process.env.PUBLIC_ORIGIN } }, {}, { username: 'fixture', password: 'fixture-password' }), (error) => error.getStatus?.() === 200); assert.equal(credentials, 0);
 }
});
