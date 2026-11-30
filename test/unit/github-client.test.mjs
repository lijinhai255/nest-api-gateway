import assert from 'node:assert/strict';
import test from 'node:test';
// root只指向本片隔离编译结果，合成transport永不连接GitHub。
const root = process.env.OAUTH_TEST_DIST ?? '../../dist';
let GithubClient;
try { ({ GithubClient } = await import(`${root}/modules/oauth/github.client.js`)); } catch (error) { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; }
// settings只含本地假凭证，任何断言失败都不打印生产配置。
const settings = { GitHubOAuthEnabled: 'true', GitHubClientId: 'fixture-client', GitHubClientSecret: 'fixture-secret' };

/** 官方固定协议由假transport记录，不能让HTTP请求覆盖目的地址。 */
test('GitHub client executes the original fixed OAuth protocol and preserves positive int64 identity exactly', async () => {
 assert.equal(typeof GithubClient, 'function', 'GitHub client must exist');
 const calls = [];
 const transport = { request: async (url, init) => { calls.push({ url: String(url), init }); return new Response(url.pathname.endsWith('access_token') ? '{"access_token":"fixture-access","token_type":"bearer","scope":"user:email"}' : url.pathname.endsWith('/emails') ? '[{"email":"Verified@Example.test","verified":true},{"email":"unverified@example.test","verified":false}]' : '{"id":9223372036854775807,"login":"octocat","name":"Example User","email":null}', { status: 200 }); } };
 const client = new GithubClient(transport);
 const token = await client.exchange(settings, 'fixture-code');
 const profile = await client.profile(token);
 assert.deepEqual(profile, { subject: '9223372036854775807', login: 'octocat', displayName: 'Example User', email: '' });
 assert.deepEqual(await client.verifiedEmails(token), ['Verified@Example.test']);
 assert.deepEqual(calls.map(call => call.url), ['https://github.com/login/oauth/access_token', 'https://api.github.com/user', 'https://api.github.com/user/emails']);
 assert.deepEqual(JSON.parse(calls[0].init.body), { client_id: 'fixture-client', client_secret: 'fixture-secret', code: 'fixture-code' });
 assert.equal(calls[0].init.headers.Accept, 'application/json');
 assert.equal(calls[1].init.headers.Authorization, 'Bearer fixture-access');
 assert.equal(calls[0].init.redirect, 'manual');
 assert.ok(calls.every(call => call.init.signal instanceof AbortSignal));
});

/** 错误或舍入subject不能变成另一真实账号，错误不得包含token/secret/body。 */
test('GitHub client rejects invalid provider evidence and limits response bodies without leaking credentials', async () => {
 assert.equal(typeof GithubClient, 'function');
 for (const [body, status, operation] of [
  ['{"access_token":""}',200,'exchange'], ['{"access_token":"fixture-access"}',302,'exchange'],
  ['not-json fixture-secret',200,'exchange'], ['{"id":0,"login":"octocat"}',200,'profile'],
  ['{"id":-1,"login":"octocat"}',200,'profile'], ['{"id":1.2,"login":"octocat"}',200,'profile'],
  ['{"id":"123","login":"octocat"}',200,'profile'], ['{"id":9223372036854775808,"login":"octocat"}',200,'profile'],
  ['{"id":12,"login":""}',200,'profile'], ['x'.repeat(65537),200,'profile'],
  ['{"id":12,"login":"octocat"}',401,'profile'],
 ]) {
  const client = new GithubClient({ request: async () => new Response(body, { status }) });
  await assert.rejects(() => operation === 'exchange' ? client.exchange(settings,'fixture-code') : client.profile('fixture-access'), error => { assert.doesNotMatch(error.message, /fixture-(?:secret|access|code)/u); return true; });
 }
});

/** 上游响应取消/连接失败去敏，测试替身不能造成真实网络。 */
test('GitHub client propagates bounded cancellation and rejects missing configuration before transport', async () => {
 assert.equal(typeof GithubClient, 'function'); let calls=0;
 const client=new GithubClient({request:async()=>{calls++;throw new Error('fixture-secret upstream failure');}});
 await assert.rejects(()=>client.exchange({...settings,GitHubClientSecret:''},'fixture-code')); assert.equal(calls,0);
 const abort=new AbortController();abort.abort();await assert.rejects(()=>client.exchange(settings,'fixture-code',abort.signal));assert.equal(calls,0);
 await assert.rejects(()=>client.exchange(settings,'fixture-code'),error=>!error.message.includes('fixture-secret'));
});
