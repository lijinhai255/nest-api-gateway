import assert from 'node:assert/strict';
import test from 'node:test';
const compiledRoot = process.env.SECURITY_TEST_DIST ?? '../../dist';
const { totpAt, newTotpSecret, normalizeBackupCode, newBackupCodes } = await import(`${compiledRoot}/modules/security/totp.js`);

/** RFC6238 Appendix B SHA1向量按Go六位显示截取，独立于系统当前时钟。 */
test('SHA1 TOTP agrees with RFC6238 vectors including leading zeros and large counters', () => {
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  for (const [seconds, expected] of [[59, '287082'], [1111111109, '081804'], [1111111111, '050471'], [1234567890, '005924'], [2000000000, '279037'], [20000000000, '353130']]) assert.equal(totpAt(secret, seconds), expected);
  assert.equal(totpAt('invalid secret', 59), ''); assert.equal(totpAt(secret, -1), '');
});

/** 生成物满足Go前端仪式而不是常量fixture；格式标准化不默默丢失非法字符。 */
test('TOTP and backup credentials use real randomness and Go normalization', () => {
  const one = newTotpSecret(); const two = newTotpSecret(); assert.notEqual(one, two); assert.match(one, /^[A-Z2-7]{32}$/u);
  const codes = newBackupCodes(); assert.equal(codes.length, 4); assert.equal(new Set(codes).size, 4);
  assert.ok(codes.every((code) => /^[A-Z0-9]{4}-[A-Z0-9]{4}$/u.test(code)));
  assert.equal(normalizeBackupCode('abcd1234'), 'ABCD-1234'); assert.equal(normalizeBackupCode('ab-cd-1234'), 'ABCD-1234');
  assert.equal(normalizeBackupCode(' AB-C1234'), undefined); assert.equal(normalizeBackupCode('123'), undefined);
});
