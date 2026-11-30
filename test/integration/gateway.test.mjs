import assert from 'node:assert/strict';
import { test, before, after } from 'node:test';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { NestFactory } from '@nestjs/core';

// sourceEnvironment 仅从本地未跟踪配置读取测试库入口，不打印连接凭证。
process.loadEnvFile('.env');
const sourceEnvironment = process.env.DATABASE_URL;
// schema 是本次测试专用数据库命名空间，测试结束只删除该命名空间。
const schema = `gateway_test_${randomUUID().replaceAll('-', '')}`;
const pool = new pg.Pool({ connectionString: sourceEnvironment });
// application、origin 和 adminToken 保存真实 HTTP 测试服务及登录后的短期会话。
let application, origin, adminToken, userToken, apiKey, channelId, userId;
// fixture 充当本地协议样本服务，不代表真实模型推理。
const fixture = createServer(async (req, res) => {
  if (req.url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: 'fixture-model' }] }));
  let body = ''; for await (const chunk of req) body += chunk;
  const input = JSON.parse(body);
  assert.equal(req.headers.authorization, 'Bearer upstream-fixture-secret');
  if (input.messages?.[0]?.content === 'upstream-failure') { res.writeHead(503); return res.end('private upstream error'); }
  const usage = { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 };
  if (input.messages?.[0]?.content === 'missing-usage') {
    res.setHeader('content-type', 'application/json');
    return res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'unmetered' } }] }));
  }
  if (input.stream) {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'fixture answer' } }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [], usage })}\n\n`);
    return res.end('data: [DONE]\n\n');
  }
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ id: 'fixture-completion', model: input.model, choices: [{ message: { role: 'assistant', content: 'fixture answer' } }], usage }));
});

/** 发出管理端或模型请求，保留 HTTP 状态和未经包装的响应文本供断言。 */
async function request(path, { method = 'GET', body, token = adminToken, headers = {} } = {}) {
  const response = await fetch(`${origin}${path}`, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const text = await response.text();
  let json; try { json = JSON.parse(text); } catch { /* SSE 保留原始文本。 */ }
  return { status: response.status, json, text, headers: response.headers };
}

before(async () => {
  await pool.query(`CREATE SCHEMA ${schema}`);
  const address = new URL(sourceEnvironment);
  address.searchParams.set('options', `-c search_path=${schema}`);
  process.env.DATABASE_URL = address.toString();
  process.env.CHANNEL_ALLOWED_HOSTS = '127.0.0.1';
  await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve));
  const { AppModule } = await import('../../dist/app.module.js');
  application = await NestFactory.create(AppModule, { logger: false });
  const { setupOpenApi } = await import('../../dist/openapi.js');
  setupOpenApi(application);
  await application.listen(0, '127.0.0.1');
  origin = await application.getUrl();
});
after(async () => {
  await application?.close();
  await new Promise(resolve => fixture.close(resolve));
  await pool.query(`DROP SCHEMA ${schema} CASCADE`);
  await pool.end();
});

test('status advertises only implemented login and navigation capabilities', async () => {
  const response = await request('/api/status', { token: null });
  assert.equal(response.status, 200);
  assert.equal(response.json.data.password_login_encryption_enabled, false);
  assert.equal(response.json.data.uptime_kuma_enabled, false);
  assert.equal(JSON.parse(response.json.data.SidebarModulesAdmin).admin.subscription, false);
});

test('real management and relay lifecycle enforces ownership and settles exact usage', async () => {
  let response = await request('/api/setup', { method: 'POST', token: null, body: { username: 'root', password: 'Gateway fixture root password!', confirmPassword: 'Gateway fixture root password!' } });
  assert.equal(response.status, 200, response.text);
  response = await request('/api/user/login', { method: 'POST', token: null, body: { username: 'root', password: 'Gateway fixture root password!' } });
  assert.equal(response.status, 200, response.text); adminToken = response.json.data.access_token;
  response = await request('/api/user/', { method: 'POST', body: { username: 'consumer', password: 'Gateway fixture user password!', display_name: 'Fixture consumer', role: 1 } });
  assert.equal(response.status, 200, response.text); assert.deepEqual(response.json, { success: true, message: '' });
  // Go创建成功无data；只从刚由真实端点创建的唯一账号读取ID，不绕过创建/资金入口。
  userId = Number((await pool.query(`SELECT id FROM ${schema}.users WHERE username=$1`, ['consumer'])).rows[0].id);
  response = await request('/api/user/manage', { method: 'POST', body: { id: userId, action: 'add_quota', mode: 'add', value: 10000 } });
  assert.equal(response.status, 200, response.text);
  response = await request('/api/channel', { method: 'POST', body: { mode: 'single', channel: { type: 1, name: 'local protocol fixture', base_url: `http://127.0.0.1:${fixture.address().port}/v1`, key: 'upstream-fixture-secret', models: 'fixture-model', group: 'default' } } });
  assert.equal(response.status, 200, response.text); channelId = response.json.data.ids[0];
  response = await request('/api/channel');
  assert.equal(response.status, 200, response.text); assert.ok(!response.text.includes('upstream-fixture-secret'));
  response = await request('/api/user/login', { method: 'POST', token: null, body: { username: 'consumer', password: 'Gateway fixture user password!' } });
  userToken = response.json.data.access_token;
  response = await request('/api/user/models?group=default', { token: userToken }); assert.equal(response.status, 200, response.text); assert.deepEqual(response.json.data, ['fixture-model']);
  response = await request('/api/channel', { token: userToken }); assert.equal(response.status, 403);
  response = await request('/api/token/', { method: 'POST', token: userToken, body: { name: 'fixture key', remain_quota: 5000, expired_time: -1, unlimited_quota: false, group: 'default', model_limits_enabled: true, model_limits: 'fixture-model', auto_groups: [], cross_group_retry: false, allow_ips: '' } });
  assert.equal(response.status, 200, response.text); const keyId = response.json.data.id;
  response = await request(`/api/token/${keyId}/key`, { method: 'POST', token: userToken });
  assert.equal(response.status, 200, response.text); apiKey = `sk-${response.json.data.key}`;
  response = await request('/v1/chat/completions', { method: 'POST', token: apiKey, body: { model: 'fixture-model', messages: [{ role: 'user', content: 'hello' }], stream: false, max_tokens: 32 } });
  assert.equal(response.status, 200, response.text); assert.equal(response.json.usage.total_tokens, 14); assert.equal(response.json.success, undefined);
  response = await request('/pg/chat/completions', { method: 'POST', token: userToken, body: { model: 'fixture-model', messages: [{ role: 'user', content: 'hello' }], stream: true, max_tokens: 32 } });
  assert.equal(response.status, 200, response.text); assert.match(response.text, /data: \[DONE\]/); assert.match(response.text, /fixture answer/);
  response = await request('/api/user/self', { token: userToken });
  assert.equal(response.json.data.quota, 9972); assert.equal(response.json.data.used_quota, 28);
  response = await request('/api/log/self', { token: userToken }); assert.equal(response.json.data.total, 3);
  // Go人工调整增加一条type1充值展示；两次真实消费仍仅type2，消费额度统计不增加。
  assert.equal(response.json.data.items.filter(row => row.type === 2).length, 2);
  assert.equal(response.json.data.items.filter(row => row.type === 1 && row.quota === 0).length, 1);
  assert.equal(response.json.data.items[0].completion_tokens, 4);
  response = await request('/api/token/', { token: userToken }); assert.equal(response.json.data.items[0].used_quota, 14);
  response = await request('/api/user/self', { token: apiKey }); assert.equal(response.status, 401);
  response = await request('/v1/chat/completions', { method: 'POST', token: apiKey, body: { model: 'forbidden-model', messages: [{ role: 'user', content: 'hello' }] } }); assert.equal(response.status, 403);
  response = await request('/v1/chat/completions', { method: 'POST', token: apiKey, body: { model: 'fixture-model', messages: [{ role: 'user', content: 'upstream-failure' }], max_tokens: 32 } }); assert.equal(response.status, 502);
  response = await request('/api/user/self', { token: userToken }); assert.equal(response.json.data.quota, 9972);
  response = await request(`/api/token/${keyId}/`, { method: 'DELETE', token: userToken }); assert.equal(response.status, 200);
  response = await request('/v1/chat/completions', { method: 'POST', token: apiKey, body: { model: 'fixture-model', messages: [{ role: 'user', content: 'hello' }], max_tokens: 32 } }); assert.equal(response.status, 401);
});

test('dashboard, price controls, owner filtering and uncertain usage match persisted ledger', async () => {
  let response = await request('/api/pricing', { token: userToken });
  assert.equal(response.status, 200, response.text); assert.equal(response.json.data[0].model_name, 'fixture-model');
  assert.deepEqual(response.json.supported_endpoint.openai, { path: '/v1/chat/completions', method: 'POST' });
  assert.equal(response.json.usable_group.default, 'Default group');
  response = await request('/api/gateway/prices/fixture-model', { method: 'PUT', token: userToken, body: { input_rate: 2, output_rate: 3 } }); assert.equal(response.status, 403);
  response = await request('/api/gateway/prices/fixture-model', { method: 'PUT', body: { input_rate: 2, output_rate: 3 } }); assert.equal(response.status, 200);
  response = await request('/pg/chat/completions', { method: 'POST', token: userToken, body: { model: 'fixture-model', messages: [{ role: 'user', content: 'hello' }], max_tokens: 32 } }); assert.equal(response.status, 200, response.text);
  response = await request('/api/log/self/stat', { token: userToken }); assert.equal(response.json.data.quota, 60);
  response = await request('/api/data/self', { token: userToken }); assert.equal(response.json.data.reduce((sum, row) => sum + row.quota, 0), 60);
  response = await request(`/api/data/flow/self?start_timestamp=${Math.floor(Date.now()/3600000)*3600}&end_timestamp=${Math.floor(Date.now()/1000)}`, { token: userToken }); assert.equal(response.json.data.reduce((sum, row) => sum + row.count, 0), 3);
  response = await request('/api/log/self?username=root', { token: userToken }); assert.equal(response.json.data.total, 5); assert.ok(response.json.data.items.every(row=>row.user_id===userId));
  response = await request('/api/log', { token: userToken }); assert.equal(response.status, 403);
  response = await request('/api/user/self', { token: userToken }); const before = response.json.data.quota;
  response = await request('/pg/chat/completions', { method: 'POST', token: userToken, body: { model: 'fixture-model', messages: [{ role: 'user', content: 'missing-usage' }], max_tokens: 32 } }); assert.equal(response.status, 502);
  response = await request('/api/user/self', { token: userToken }); assert.ok(response.json.data.quota < before); assert.equal(response.json.data.used_quota, 60);
  response = await request('/api/gateway/ledger/pending'); assert.equal(response.json.data.length, 1); assert.equal(response.json.data[0].state, 'pending');
  response = await request('/api/gateway/ledger/pending', { token: userToken }); assert.equal(response.status, 403);
  response = await request('/pg/chat/completions', { method: 'POST', token: userToken, body: { model: 'fixture-model', messages: [{ role: 'user', content: 'hello' }], max_tokens: 8192 } }); assert.equal(response.status, 402);
});
