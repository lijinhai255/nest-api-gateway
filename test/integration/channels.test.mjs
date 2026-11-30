import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID, createHmac } from 'node:crypto';
import test from 'node:test';
import { Pool } from 'pg';
import { NestFactory } from '@nestjs/core';
import { Module } from '@nestjs/common';

/** 独立RFC6238 SHA1计算器，用合成密钥执行真实channel factor proof。 */
function channelCode(secret) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; const bits = [...secret].map((char) => alphabet.indexOf(char).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from(bits.match(/.{8}/g).map((part) => parseInt(part, 2))); const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const digest = createHmac('sha1', key).update(counter).digest(); const offset = digest[19] & 15;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

// compiledRoot 指向隔离构建，避免并行任务覆盖根目录 dist。
const compiledRoot = process.env.CHANNELS_TEST_DIST ?? '../../dist';

/** 使用独立数据库 schema 和本地 HTTP 上游验证渠道管理，不调用付费模型。 */
test('channels enforce root access, encrypted persistence and working upstream routing', async (suite) => {
  // sourceURL 必须是操作者明确配置的测试库；schema 只隔离本次运行数据。
  const sourceURL = process.env.DATABASE_URL;
  assert.ok(sourceURL, 'DATABASE_URL is required');
  const schema = `channels_test_${randomUUID().replaceAll('-', '')}`;
  const admin = new Pool({ connectionString: sourceURL });
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const scopedURL = new URL(sourceURL);
  scopedURL.searchParams.set('options', `-c search_path=${schema}`);
  process.env.DATABASE_URL = scopedURL.href;
  process.env.PUBLIC_ORIGIN = 'http://127.0.0.1:5173';
  process.env.CHANNEL_ALLOWED_HOSTS = '127.0.0.1';
  process.env.ENCRYPTION_KEY ??= 'ab'.repeat(32);
  // upstreamRequest 记录样本上游实际收到的协议；不接触真实密钥。
  let upstreamRequest;
  const fixture = createServer(async (req, res) => {
    assert.equal(req.headers.authorization, 'Bearer channels-fixture-secret');
    if (req.url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: 'wire-model' }, { id: 'second' }] }));
    let text = ''; for await (const chunk of req) text += chunk;
    upstreamRequest = JSON.parse(text);
    if (upstreamRequest.model === 'failure') { res.writeHead(503); return res.end('private upstream details'); }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ id: 'fixture', choices: [{ message: { content: 'ok' } }], usage: { total_tokens: 2 } }));
  });
  await new Promise((resolve) => fixture.listen(0, '127.0.0.1', resolve));
  const { ChannelsModule } = await import(`${compiledRoot}/modules/channels/channels.module.js`);
  const { AuthModule } = await import(`${compiledRoot}/modules/auth/auth.module.js`);
  const { CommonModule } = await import(`${compiledRoot}/common/common.module.js`);
  class TestModule {}
  Module({ imports: [ChannelsModule, AuthModule, CommonModule] })(TestModule);
  const app = await NestFactory.create(TestModule, { logger: false });
  const { ApiErrorFilter } = await import(`${compiledRoot}/common/api-error.filter.js`);
  app.useGlobalFilters(new ApiErrorFilter());
  let channelId;
  let token;
  const password = 'Channel integration root secret!';
  try {
    await app.listen(0, '127.0.0.1');
    const { DatabaseService } = await import(`${compiledRoot}/infrastructure/database/database.service.js`);
    const { AuthService } = await import(`${compiledRoot}/modules/auth/auth.service.js`);
    const database = app.get(DatabaseService);
    const auth = app.get(AuthService);
    const base = await app.getUrl();
    /** 发出真实 HTTP 管理请求；默认使用本测试的 root Bearer。 */
    const request = async (path, { method = 'GET', body, bearer = token, proof } = {}) => {
      const response = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...(proof ? { 'X-Security-Proof': proof } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: response.status, body: await response.json() };
    };
    await request('/api/setup', { method: 'POST', body: { username: 'root', password, confirmPassword: password } });
    token = (await request('/api/user/login', { method: 'POST', body: { username: 'root', password } })).body.data.access_token;
    const identity=await auth.requireUser({headers:{authorization:`Bearer ${token}`}});
    const channel = { type: 1, name: 'Fixture channel', base_url: `http://127.0.0.1:${fixture.address().port}/v1`, key: 'channels-fixture-secret', models: 'public-model,second', group: 'default', model_mapping: '{"public-model":"wire-model"}', priority: 5, setting: '{}', settings: '{}' };

    await suite.test('channel endpoints reject anonymous and ordinary-user management', async () => {
      assert.equal((await request('/api/channel', { bearer: null })).status, 401);
      const passwordHash = await auth.hashPassword(password);
      await database.query('INSERT INTO users(username,password_hash) VALUES($1,$2)', ['normal', passwordHash]);
      const normal = (await request('/api/user/login', { method: 'POST', body: { username: 'normal', password } })).body.data.access_token;
      assert.equal((await request('/api/channel', { bearer: normal })).status, 403);
      assert.equal((await request('/api/channel', { method: 'POST', bearer: normal, body: { mode: 'single', channel } })).status, 403);
    });
    await suite.test('create validates config, encrypts secrets and returns masked frontend channel shape', async () => {
      const response = await request('/api/channel', { method: 'POST', body: { mode: 'single', channel } });
      assert.equal(response.status, 200, JSON.stringify(response.body));
      channelId = response.body.data.ids[0];
      const row = (await database.query('SELECT * FROM channels WHERE id=$1', [channelId])).rows[0];
      assert.ok(row.key_ciphertext.startsWith('v1:'));
      assert.ok(!JSON.stringify(row).includes(channel.key));
      const fetched = await request(`/api/channel/${channelId}`);
      assert.equal(fetched.status, 200);
      assert.equal(fetched.body.data.models, channel.models);
      assert.equal(fetched.body.data.group, 'default');
      assert.equal(fetched.body.data.key, '********');
      assert.ok(!JSON.stringify(fetched.body).includes(channel.key));
      for (const field of ['created_time', 'test_time', 'response_time', 'balance_updated_time']) assert.equal(typeof fetched.body.data[field], 'number');
      for (const field of ['setting', 'settings', 'other', 'other_info', 'remark']) assert.equal(typeof fetched.body.data[field], 'string');
      assert.equal(fetched.body.data.channel_info.is_multi_key, false);
    });
    await suite.test('lists search results and model helpers using persisted enabled channels', async () => {
      const response = await request('/api/channel/search?keyword=Fixture&p=1&page_size=1');
      assert.equal(response.status, 200);
      assert.equal(response.body.data.total, 1);
      assert.equal(response.body.data.items[0].id, channelId);
      assert.equal((await request('/api/channel?status=disabled')).body.data.total, 0);
      assert.equal((await request('/api/channel/default_base_urls')).body.data['1'], 'https://api.openai.com');
      assert.ok((await request('/api/channel/models')).body.data.some((model) => model.id === 'public-model'));
      assert.deepEqual((await request('/api/channel/models_enabled')).body.data, ['public-model', 'second']);
    });
    await suite.test('fetches upstream models and tests mapped model with real latency', async () => {
      assert.deepEqual((await request(`/api/channel/fetch_models/${channelId}`)).body.data, ['wire-model', 'second']);
      const response = await request(`/api/channel/test/${channelId}?model=public-model`);
      assert.equal(response.status, 200, JSON.stringify(response.body));
      assert.equal(response.body.success, true);
      assert.equal(typeof response.body.time, 'number');
      assert.ok(response.body.data.response_time >= 0);
      assert.equal(upstreamRequest.model, 'wire-model');
      assert.equal(upstreamRequest.stream, false);
      assert.ok(upstreamRequest.max_tokens <= 8);
      const failed = await request(`/api/channel/test/${channelId}?model=failure`);
      assert.equal(failed.body.success, false);
      assert.ok(!JSON.stringify(failed.body).includes('private upstream'));
    });
    await suite.test('automatic disable only handles configured upstream authentication failures', async () => {
      const { ChannelService } = await import(`${compiledRoot}/modules/channels/channel.service.js`);
      const channels = app.get(ChannelService);
      await channels.update(channelId, { auto_ban: 1 },identity);
      // 原Go默认不开启自动禁用；配置启用后才匹配管理员定义范围。
      await channels.recordFailure(channelId, 401);
      assert.equal((await channels.get(channelId)).status, 1);
      const {writeGoOptions}=await import(`${compiledRoot}/infrastructure/settings/go-options.js`);
      const {SecretsService}=await import(`${compiledRoot}/common/secrets.service.js`);
      await database.transaction(client=>writeGoOptions(client,app.get(SecretsService),{AutomaticDisableChannelEnabled:'true',AutomaticDisableStatusCodes:'401,403'}));
      await channels.recordFailure(channelId, 503);
      assert.equal((await channels.get(channelId)).status, 1);
      await channels.recordFailure(channelId, 429);
      assert.equal((await channels.get(channelId)).status, 1);
      await channels.recordFailure(channelId, 401);
      assert.equal((await channels.get(channelId)).status, 3);
      await channels.update(channelId, { remark: 'Keep automatic disable while editing metadata' },identity);
      assert.equal((await channels.get(channelId)).status, 3);
      await assert.rejects(channels.select('public-model', 'default'), (error) => error.getStatus() === 503);
      await channels.setStatus(channelId, 1,identity);
      await channels.setStatus(channelId, 2,identity);
      assert.equal((await channels.get(channelId)).status, 2);
      await channels.setStatus(channelId, 1,identity);
      await channels.update(channelId, { auto_ban: 0 },identity);
      await channels.recordFailure(channelId, 403);
      assert.equal((await channels.get(channelId)).status, 1);
      await channels.update(channelId, { auto_ban: 1 },identity);
    });
    await suite.test('single-use channel proof is mandatory and bound to target', async () => {
      assert.equal((await request(`/api/channel/${channelId}/key`, { method: 'POST' })).status, 403);
      // 该scope按Go不允许password降级；fixture显式保存已注册的加密真实factor。
      const { SecretsService } = await import(`${compiledRoot}/common/secrets.service.js`);
      const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
      await database.query('INSERT INTO two_fas(user_id,secret_ciphertext,is_enabled) SELECT id,$1,true FROM users WHERE role=100', [app.get(SecretsService).encrypt(secret)]);
      const verified = await request('/api/verify', { method: 'POST', body: { method: '2fa', code: channelCode(secret), scope: 'channel.key.read', context: { channel_id: channelId } } });
      assert.equal(verified.body.success, true);
      const proof = verified.body.data.proof_token;
      assert.equal((await request(`/api/channel/${channelId + 1}/key`, { method: 'POST', proof })).status, 403);
      const response = await request(`/api/channel/${channelId}/key`, { method: 'POST', proof });
      assert.equal(response.status, 200);
      assert.equal(response.body.data.key, channel.key);
      assert.equal((await request(`/api/channel/${channelId}/key`, { method: 'POST', proof })).status, 403);
    });
    await suite.test('update retains blank key and routing honors status and priority', async () => {
      const { ChannelService } = await import(`${compiledRoot}/modules/channels/channel.service.js`);
      const channels = app.get(ChannelService);
      const changed = await request('/api/channel/', { method: 'PUT', body: { id: channelId, name: 'Renamed', key: '' } });
      assert.equal(changed.status, 200);
      assert.equal((await channels.select('public-model', 'default')).key, channel.key);
      assert.deepEqual((await channels.select('public-model', 'default')).model_mapping, { 'public-model': 'wire-model' });
      const second = await request('/api/channel', { method: 'POST', body: { mode: 'single', channel: { ...channel, name: 'Priority', priority: 10 } } });
      const secondId = second.body.data.ids[0];
      assert.equal((await channels.select('public-model', 'default')).id, secondId);
      assert.equal((await request(`/api/channel/${secondId}/status`, { method: 'POST', body: { status: 0 } })).status, 200);
      assert.equal((await channels.select('public-model', 'default')).id, channelId);
      assert.equal((await request(`/api/channel/${channelId}/status`, { method: 'POST', body: { status: 0 } })).status, 200);
      await assert.rejects(channels.select('public-model', 'default'), (error) => error.getStatus() === 503);
      assert.deepEqual(await channels.listModels(), []);
      await request(`/api/channel/${secondId}`, { method: 'DELETE' });
    });
    await suite.test('unsupported security configuration fails explicitly and CRUD deletes', async () => {
      for (const extra of [{ type: 2 }, { header_override: '{"Authorization":"x"}' }, { param_override: '{"model":"x"}' }, { setting: '{"proxy":"http://example.com"}' }, { setting: '{"tls_insecure_skip_verify":true}' }]) {
        const response = await request('/api/channel', { method: 'POST', body: { mode: 'single', channel: { ...channel, ...extra } } });
        assert.equal(response.status, 501, JSON.stringify(response.body));
      }
      assert.equal((await request('/api/channel', { method: 'POST', body: { mode: 'batch', channel } })).status, 501);
      assert.equal((await request('/api/channel', { method: 'POST', body: { mode: 'single', channel: { ...channel, base_url: 'http://not-allowed.example/v1' } } })).status, 400);
      assert.equal((await request(`/api/channel/${channelId}`, { method: 'DELETE' })).status, 200);
      assert.equal((await request(`/api/channel/${channelId}`)).status, 404);
    });
  } finally {
    await app.close();
    fixture.closeAllConnections();
    await new Promise((resolve) => fixture.close(resolve));
    process.env.DATABASE_URL = sourceURL;
    await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
    await admin.end();
  }
});
