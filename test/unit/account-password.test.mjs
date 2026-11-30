import assert from 'node:assert/strict';
import { argon2Sync } from 'node:crypto';
import test from 'node:test';
const compiledRoot = process.env.IDENTITY_TEST_DIST ?? '../../dist';
const { verifyAccountPassword, hashGoAccountPassword } = await import(`${compiledRoot}/modules/auth/account-password.js`);
// fixture 是合成 Go PHC；盐和口令不来自用户或线上数据库。
const password = 'Go fixture 原样口令 ';
const salt = Buffer.from('0123456789abcdef');
const tag = argon2Sync('argon2id', { message: Buffer.from(password), nonce: salt, memory: 19456, passes: 2, parallelism: 1, tagLength: 32 });
const phc = `$argon2id$v=19$m=19456,t=2,p=1$${salt.toString('base64').replaceAll('=', '')}$${tag.toString('base64').replaceAll('=', '')}`;
test('Go PHC verifies original UTF8 and rejects altered whitespace without rewriting', async () => {
  assert.equal(await verifyAccountPassword(password, phc), true);
  assert.equal(await verifyAccountPassword(password.trim(), phc), false);
});
test('PHC reader rejects unsupported costs versions malformed encodings and oversized inputs', async () => {
  for (const stored of [phc.replace('m=19456', 'm=999999999'), phc.replace('v=19', 'v=16'), phc + '=', phc.replace('argon2id', 'argon2i'), '$argon2id$v=19$m=19456,t=2,p=1$bad$bad']) assert.equal(await verifyAccountPassword(password, stored), false);
  assert.equal(await verifyAccountPassword('x'.repeat(513), phc), false);
});

test('new self-service passwords use Go 8–128 policy and a fresh Argon2id salt', async () => {
  await assert.rejects(() => hashGoAccountPassword('1234567'));
  const first = await hashGoAccountPassword('12345678');
  const second = await hashGoAccountPassword('12345678');
  assert.notEqual(first, second);
  assert.equal(await verifyAccountPassword('12345678', first), true);
});

/** Go早期账号/备用码是bcrypt；读历史值不得改写成新算法或吞掉超长尾部。 */
test('bounded legacy bcrypt reader verifies Go hashes without accepting truncation or hostile costs', async () => {
  const { hash } = await import('bcryptjs');
  const stored = await hash('Historical bcrypt fixture!', 10);
  assert.equal(await verifyAccountPassword('Historical bcrypt fixture!', stored.replace('$2b$', '$2a$')), true);
  assert.equal(await verifyAccountPassword('incorrect fixture', stored), false);
  assert.equal(await verifyAccountPassword('Historical bcrypt fixture!', stored.replace('$10$', '$31$')), false);
  const prefix = 'p'.repeat(72); const truncated = await hash(prefix, 10);
  assert.equal(await verifyAccountPassword(prefix, truncated), true);
  assert.equal(await verifyAccountPassword(prefix + 'tail', truncated), false);
});
