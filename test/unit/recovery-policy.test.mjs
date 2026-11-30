import assert from 'node:assert/strict';
import test from 'node:test';
const root = process.env.AUTH_RECOVERY_TEST_DIST ?? '../../dist';
let validateAccountEmail; let registrationPolicy;
try { ({ validateAccountEmail, registrationPolicy } = await import(`${root}/modules/recovery/recovery-policy.js`)); } catch (error) { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; }
/** 邮箱规范化和域/别名规则必须与Go共享，不让绑定绕过注册策略。 */
test('email normalization shares domain and alias policy with Go defaults', () => {
 assert.equal(typeof validateAccountEmail, 'function');
 assert.equal(validateAccountEmail('  Mixed.Case+tag@GMAIL.COM  ', {}), 'mixed.case+tag@gmail.com');
 assert.equal(validateAccountEmail('user@gmail.com', { EmailDomainRestrictionEnabled: 'true' }), 'user@gmail.com');
 assert.equal(validateAccountEmail('user@custom.test', { EmailDomainRestrictionEnabled: 'true', EmailDomainWhitelist: 'custom.test' }), 'user@custom.test');
 for (const email of ['user@custom.test', 'user@mail.gmail.com']) assert.throws(() => validateAccountEmail(email, { EmailDomainRestrictionEnabled: 'true' }));
 for (const email of ['user+tag@gmail.com', 'user.name@gmail.com']) assert.throws(() => validateAccountEmail(email, { EmailAliasRestrictionEnabled: 'true' }));
 for (const email of ['', 'bad', 'Name <user@gmail.com>', 'a@b', 'a\n@gmail.com', 'x'.repeat(45) + '@gmail.com']) assert.throws(() => validateAccountEmail(email, {}));
});
/** 非零奖励/默认Token不能在未装配负责模块时静默丢弃。 */
test('registration policy honors real switches and rejects unsupported side effects', () => {
 assert.equal(typeof registrationPolicy, 'function');
 assert.deepEqual(registrationPolicy({}, false), { verifyEmail: false });
 assert.deepEqual(registrationPolicy({ EmailVerificationEnabled: 'true' }, false), { verifyEmail: true });
 for (const key of ['RegisterEnabled', 'PasswordRegisterEnabled']) assert.throws(() => registrationPolicy({ [key]: 'false' }, false), (error) => error.getStatus?.() === 200);
 for (const key of ['RegisterEnabled', 'PasswordRegisterEnabled']) for (const value of ['', '0', '1', 'FALSE']) assert.throws(() => registrationPolicy({ [key]: value }, false), (error) => error.getStatus?.() === 200);
 for (const key of ['QuotaForNewUser', 'QuotaForInviter', 'QuotaForInvitee']) assert.throws(() => registrationPolicy({ [key]: '500000' }, false), (error) => error.getStatus?.() === 501);
 assert.throws(() => registrationPolicy({}, true), (error) => error.getStatus?.() === 501);
 assert.throws(() => registrationPolicy({ TurnstileCheckEnabled: 'true' }, false), (error) => error.getStatus?.() === 501);
});
