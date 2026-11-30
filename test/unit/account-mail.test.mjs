import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { createServer as createTlsServer } from 'node:tls';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
const root = process.env.AUTH_RECOVERY_TEST_DIST ?? '../../dist';
let AccountMailService;
try { ({ AccountMailService } = await import(`${root}/modules/notifications/account-mail.service.js`)); } catch (error) { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; }
// 所有SMTP命令与正文留在本地内存，样本不用真实邮箱或任何外部连接。
const message = { to: 'recipient@example.test', subject: 'Fixture 验证', html: '<p>code=abc123</p>' };
/** @param options 合成Go选项；@returns 走真实readGoOptions的服务，不读取.env。 */
function mailer(options) { assert.equal(typeof AccountMailService, 'function', 'account mail transport must exist'); return new AccountMailService({ query: async () => ({ rows: Object.entries(options).map(([key, value]) => ({ key: `go.option.${key}`, value: { ciphertext: value } })) }) }, { decrypt: (value) => value }); }
/** @param settings 本地服务器行为；@returns 捕获命令/正文的真实TCP SMTP样本。 */
async function smtpFixture({ reject = false, advertiseTLS = false, auth = false, tlsOptions } = {}) {
 const commands = []; const messages = []; const sockets = new Set();
 const connection = (socket) => {
  sockets.add(socket); socket.on('close', () => sockets.delete(socket)); socket.write('220 fixture ESMTP\r\n'); let buffer = ''; let inData = false; let body = '';
  let loginStep = 0;
  socket.on('data', (chunk) => { buffer += chunk.toString(); while (buffer.includes('\r\n')) { const at = buffer.indexOf('\r\n'); const line = buffer.slice(0, at); buffer = buffer.slice(at + 2);
   if (inData) { if (line === '.') { messages.push(body); body = ''; inData = false; socket.write('250 accepted\r\n'); } else body += line + '\r\n'; continue; }
   commands.push(line);
   if (loginStep === 1) { assert.equal(Buffer.from(line, 'base64').toString(), 'sender@example.test'); loginStep++; socket.write('334 UGFzc3dvcmQ6\r\n'); }
   else if (loginStep === 2) { assert.equal(Buffer.from(line, 'base64').toString(), 'fixture-token'); loginStep = 0; socket.write('235 authenticated\r\n'); }
   else if (line === 'AUTH LOGIN') { loginStep = 1; socket.write('334 VXNlcm5hbWU6\r\n'); }
   else if (/^(?:EHLO|HELO)/u.test(line)) socket.write(`250-fixture\r\n${advertiseTLS ? '250-STARTTLS\r\n' : ''}${auth ? '250-AUTH PLAIN LOGIN\r\n' : ''}250 SIZE 1048576\r\n`);
   else if (line.startsWith('AUTH PLAIN')) socket.write('235 authenticated\r\n');
   else if (line.startsWith('MAIL FROM')) socket.write('250 sender accepted\r\n');
   else if (line.startsWith('RCPT TO')) socket.write(reject ? '550 upstream-secret-must-not-escape recipient refused\r\n' : '250 recipient accepted\r\n');
   else if (line === 'DATA') { inData = true; socket.write('354 send data\r\n'); }
   else if (line === 'QUIT') { socket.end('221 bye\r\n'); }
   else if (line === 'RSET') socket.write('250 reset\r\n');
   else socket.write('502 command unsupported\r\n');
  } });
 };
 const server = tlsOptions ? createTlsServer(tlsOptions, connection) : createServer(connection);
 server.on('tlsClientError', () => undefined);
 await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
 return { commands, messages, options: { SMTPServer: '127.0.0.1', SMTPPort: String(server.address().port), SMTPFrom: 'sender@example.test' }, close: async () => { for (const socket of sockets) socket.destroy(); await new Promise((resolve) => server.close(resolve)); } };
}
test('missing SMTP configuration fails honestly and never includes message contents', async () => {
 const service = mailer({}); await assert.rejects(service.send(message), (error) => error.getStatus?.() === 503 && !JSON.stringify(error).includes('abc123'));
});
test('SMTP transmits actual MIME body and never AUTHs or upgrades TLS unless configured', async () => {
 const fixture = await smtpFixture({ advertiseTLS: true, auth: true });
 try { await mailer(fixture.options).send(message); assert.equal(fixture.messages.length, 1); assert.match(fixture.messages[0], /code=abc123/u); assert.match(fixture.messages[0], /recipient@example.test/u); assert.ok(!fixture.commands.some((command) => /^(?:AUTH|STARTTLS)/u.test(command))); } finally { await fixture.close(); }
});
test('explicit STARTTLS fails closed before MAIL when server does not advertise TLS', async () => {
 const fixture = await smtpFixture(); try { await assert.rejects(mailer({ ...fixture.options, SMTPStartTLSEnabled: 'true' }).send(message), (error) => error.getStatus?.() === 503); assert.ok(!fixture.commands.some((command) => command.startsWith('MAIL'))); assert.equal(fixture.messages.length, 0); } finally { await fixture.close(); }
});
test('SMTP recipient rejection never reports success or echoes upstream text', async () => {
 const fixture = await smtpFixture({ reject: true }); try { await assert.rejects(mailer(fixture.options).send(message), (error) => error.getStatus?.() === 503 && !JSON.stringify(error).includes('upstream-secret')); assert.equal(fixture.messages.length, 0); } finally { await fixture.close(); }
});
test('configured SMTP credentials use real AUTH and compatibility From fallback', async () => {
 const fixture = await smtpFixture({ auth: true }); try { await mailer({ ...fixture.options, SMTPFrom: '', SMTPAccount: 'sender@example.test', SMTPToken: 'fixture-token' }).send(message); assert.ok(fixture.commands.some((command) => command.startsWith('AUTH PLAIN '))); assert.ok(fixture.commands.includes('MAIL FROM:<sender@example.test>')); assert.equal(fixture.messages.length, 1); } finally { await fixture.close(); }
});
test('forced LOGIN performs the actual three-step SMTP challenge', async () => {
 const fixture = await smtpFixture({ auth: true }); try { await mailer({ ...fixture.options, SMTPAccount: 'sender@example.test', SMTPToken: 'fixture-token', SMTPForceAuthLogin: 'true' }).send(message); assert.ok(fixture.commands.includes('AUTH LOGIN')); assert.ok(!fixture.commands.some((command) => command.startsWith('AUTH PLAIN'))); assert.equal(fixture.messages.length, 1); } finally { await fixture.close(); }
});
test('implicit TLS requires a verified certificate unless admin explicitly permits self-signed TLS', async () => {
 // 临时自签名证书只用于回环测试，执行结束删除；不提交或输出任何私钥。
 const directory = await mkdtemp(join(tmpdir(), 'account-mail-tls-')); let fixture;
 try {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(directory, 'key.pem'), '-out', join(directory, 'cert.pem'), '-days', '1', '-subj', '/CN=localhost'], { stdio: 'ignore' });
  fixture = await smtpFixture({ tlsOptions: { key: await readFile(join(directory, 'key.pem')), cert: await readFile(join(directory, 'cert.pem')) } });
  const options = { ...fixture.options, SMTPSSLEnabled: 'true' };
  await assert.rejects(mailer(options).send(message), (error) => error.getStatus?.() === 503); assert.equal(fixture.messages.length, 0);
  await mailer({ ...options, SMTPInsecureSkipVerify: 'true' }).send(message); assert.equal(fixture.messages.length, 1);
 } finally { await fixture?.close(); await rm(directory, { recursive: true, force: true }); }
});
test('Resend uses one fixed endpoint and requires a confirmed delivery id without SMTP fallback', async () => {
 const original = globalThis.fetch; let requests = 0;
 const options = { EmailProvider: 'resend', ResendApiKey: 'fixture-resend-token', ResendFrom: 'sender@example.test' };
 try { globalThis.fetch = async (url, init) => { requests++; assert.equal(String(url), 'https://api.resend.com/emails'); assert.equal(init.headers.Authorization, 'Bearer fixture-resend-token'); assert.equal(init.redirect, 'error'); const body = JSON.parse(init.body); assert.deepEqual(body.to, [message.to]); assert.equal(body.html, message.html); return new Response('{"id":"fixture-delivery"}', { status: 200 }); }; await mailer(options).send(message); assert.equal(requests, 1);
  globalThis.fetch = async () => new Response('{"message":"upstream-secret-must-not-escape"}', { status: 422 }); await assert.rejects(mailer(options).send(message), (error) => error.getStatus?.() === 503 && !JSON.stringify(error).includes('upstream-secret'));
  globalThis.fetch = async () => new Response('{}'); await assert.rejects(mailer(options).send(message), (error) => error.getStatus?.() === 503);
 } finally { globalThis.fetch = original; }
});
