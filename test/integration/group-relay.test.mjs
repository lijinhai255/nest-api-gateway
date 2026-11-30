import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import test from 'node:test';
import { Pool } from 'pg';
import { NestFactory } from '@nestjs/core';
// compiledRoot 隔离当前集成构建，不覆盖运行中服务。
const compiledRoot = process.env.GROUP_TEST_DIST ?? '../../dist';
const { AppModule } = await import(`${compiledRoot}/app.module.js`);
const { DatabaseService } = await import(`${compiledRoot}/infrastructure/database/database.service.js`);
const { AuthService } = await import(`${compiledRoot}/modules/auth/auth.service.js`);
const { SecretsService, keyHash } = await import(`${compiledRoot}/common/secrets.service.js`);
const { writeGoOptions } = await import(`${compiledRoot}/infrastructure/settings/go-options.js`);

/** 用本地协议服务验证分组隔离与Relay实际采集，所有生成内容均为合成样本。 */
test('Go group policy is enforced by catalogs, keys and relay with real performance collection', async (suite) => {
  const originalURL = process.env.DATABASE_URL;
  const schema = `group_relay_${randomUUID().replaceAll('-', '')}`;
  const admin = new Pool({ connectionString: originalURL, connectionTimeoutMillis: 5000 });
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const scoped = new URL(originalURL); scoped.searchParams.set('options', `-c search_path=${schema}`); process.env.DATABASE_URL = scoped.href;
  process.env.CHANNEL_ALLOWED_HOSTS = '127.0.0.1';
  let upstreamCalls = 0;
  const fixture = createServer(async (req, res) => {
    upstreamCalls++;
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    if (body.messages[0].content === 'fail') { res.writeHead(503); res.end('private upstream failure'); return; }
    const usage = { prompt_tokens: 10, completion_tokens: 2, ...(body.messages[0].content === 'cached' ? { prompt_tokens_details: { cached_tokens: 6 } } : {}) };
    if (body.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"hello"}}]}\n\n');
      setTimeout(() => { res.write(`data: ${JSON.stringify({ choices: [], usage })}\n\n`); if(body.messages[0].content==='invalid-final-usage') res.write('data: {"choices":[],"usage":{"prompt_tokens":-1,"completion_tokens":2}}\n\n'); res.end('data: [DONE]\n\n'); }, 25);
    } else { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ choices: [{ message: { content: 'hello' } }], usage })); }
  });
  await new Promise((resolve) => fixture.listen(0, '127.0.0.1', resolve));
  const app = await NestFactory.create(AppModule, { logger: false });
  try {
    await app.listen(0, '127.0.0.1');
    const url = await app.getUrl(); const database = app.get(DatabaseService); const auth = app.get(AuthService); const secrets = app.get(SecretsService);
    const password = 'group relay fixture secret'; const passwordHash = await auth.hashPassword(password);
    const tokens = {}; const ids = {};
    /** @param path 本机API路径。 @param token 本次正确种类的凭证。 @param body 可选JSON表单。 @param method 显式PUT等方法，省略按有无body选择POST/GET。 @returns 真实HTTP响应与请求编号。 */
    const request = async (path, token, body, method) => {
      const response = await fetch(url + path, { method: method ?? (body ? 'POST' : 'GET'), headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
      const text = await response.text(); let json; try { json = JSON.parse(text); } catch { /* 流式保留原文。 */ }
      return { status: response.status, text, json, requestId: response.headers.get('x-request-id') };
    };
    for (const [name, role, group] of [['normal', 1, 'seed-test'], ['root', 100, 'default']]) {
      ids[name] = Number((await database.query('INSERT INTO users(username,password_hash,role,group_name,quota) VALUES($1,$2,$3,$4,1000000) RETURNING id', [name, passwordHash, role, group])).rows[0].id);
      tokens[name] = (await request('/api/user/login', null, { username: name, password })).json.data.access_token;
    }
    await database.transaction(async (client) => writeGoOptions(client, secrets, { GroupRatio: '{"default":1,"vip":1,"seed-test":1,"private":1}' }));
    for (const [group, model] of [['default', 'default-model'], ['seed-test', 'seed-model'], ['private', 'private-model']]) await database.query('INSERT INTO channels(name,key_ciphertext,base_url,models,group_names) VALUES($1,$2,$3,$4,$5)', [group, secrets.encrypt('fixture-upstream-key'), `http://127.0.0.1:${fixture.address().port}/v1`, [model], [group]]);
    const bare = 'b'.repeat(48);
    await database.query('INSERT INTO api_keys(user_id,name,key_hash,key_ciphertext,remain_quota,created_time,group_name) VALUES($1,$2,$3,$4,1000000,0,$5)', [ids.normal, 'Go key', keyHash(`sk-${bare}`), secrets.encrypt(bare), 'seed-test']);
    await suite.test('model selection and visible groups match Go permissions, including no root group bypass', async () => {
      const selected = await request('/api/user/models?group=seed-test', tokens.normal);
      assert.equal(selected.status, 200, selected.text); assert.deepEqual(selected.json.data, ['seed-model']);
      assert.deepEqual((await request('/api/user/models', tokens.normal)).json.data, ['default-model', 'seed-model']);
      assert.deepEqual((await request('/api/user/models?group=private', tokens.normal)).json.data, []);
      assert.deepEqual((await request('/api/user/models?group=seed-test', tokens.root)).json.data, []);
      const groups = (await request('/api/user/self/groups', tokens.normal)).json.data;
      assert.equal(groups['seed-test'].ratio, 1); assert.equal(groups.default.desc, 'Default group'); assert.equal(groups.private, undefined);
      const models = await request('/v1/models', `sk-${bare}`); assert.equal(models.status, 200); assert.deepEqual(models.json.data.map((row) => row.id), ['seed-model']);
    });
    await suite.test('Playground defaults to own group, explicit unauthorized groups never call upstream', async () => {
      const before = upstreamCalls;
      const denied = await request('/pg/chat/completions', tokens.normal, { model: 'private-model', group: 'private', messages: [{ role: 'user', content: 'hi' }], max_tokens: 10 });
      assert.equal(denied.status, 403); assert.equal(upstreamCalls, before);
      const allowed = await request('/pg/chat/completions', tokens.normal, { model: 'seed-model', messages: [{ role: 'user', content: 'hi' }], max_tokens: 10 });
      assert.equal(allowed.status, 200, allowed.text);
      const log = (await database.query('SELECT perf_outcome,generation_ms,ttft_ms,group_name FROM usage_logs WHERE request_id=$1', [allowed.requestId])).rows[0];
      assert.equal(log.perf_outcome, 'success'); assert.equal(log.group_name, 'seed-test'); assert.equal(log.ttft_ms, null); assert.ok(log.generation_ms >= 0);
    });
    await suite.test('Go key routes its saved group and SSE emits genuine timing measurements', async () => {
      const response = await request('/v1/chat/completions', `sk-${bare}`, { model: 'seed-model', messages: [{ role: 'user', content: 'hi' }], stream: true, max_tokens: 10 });
      assert.equal(response.status, 200, response.text); assert.match(response.text, /\[DONE\]/u);
      const log = (await database.query('SELECT * FROM usage_logs WHERE request_id=$1', [response.requestId])).rows[0];
      assert.equal(log.group_name, 'seed-test'); assert.equal(log.perf_outcome, 'success'); assert.ok(log.ttft_ms >= 0); assert.ok(log.generation_ms >= 20);
      const failure = await request('/v1/chat/completions', `sk-${bare}`, { model: 'seed-model', messages: [{ role: 'user', content: 'fail' }], max_tokens: 10 });
      assert.equal(failure.status, 502);
      assert.equal((await database.query('SELECT perf_outcome FROM usage_logs WHERE request_id=$1', [failure.requestId])).rows[0].perf_outcome, 'failure');
    });
    await suite.test('a later invalid usage cannot settle using an earlier SSE candidate', async () => {
      const response = await request('/v1/chat/completions', `sk-${bare}`, { model: 'seed-model', messages: [{ role: 'user', content: 'invalid-final-usage' }], stream: true, max_tokens: 10 });
      assert.equal(response.status,200); assert.equal(response.text.includes('[DONE]'),false); assert.match(response.text,/gateway_error/);
      const ledger=(await database.query('SELECT state,quota FROM billing_ledger WHERE request_id=$1',[response.requestId])).rows[0];
      assert.equal(ledger.state,'pending'); assert.equal(Number(ledger.quota),0);
    });
    await suite.test('explicit legacy prices for a built-in model match both the public catalog and actual charge', async () => {
      await database.query("UPDATE channels SET models=array_append(models,'gpt-4o') WHERE name IN('default','seed-test')");
      const updated=await request('/api/gateway/prices/gpt-4o',tokens.root,{input_rate:10,output_rate:20},'PUT'); assert.equal(updated.status,200,updated.text);
      const displayed=(await request('/api/pricing',tokens.normal)).json.data.find(row=>row.model_name==='gpt-4o');
      assert.equal(displayed.quota_type,0);assert.equal(displayed.model_ratio,10);assert.equal(displayed.completion_ratio,2);assert.equal(displayed.cache_ratio,undefined);
      const response=await request('/v1/chat/completions',`sk-${bare}`,{model:'gpt-4o',messages:[{role:'user',content:'hi'}],max_tokens:10});assert.equal(response.status,200,response.text);
      const stored=(await database.query('SELECT quota,price_snapshot FROM billing_ledger WHERE request_id=$1',[response.requestId])).rows[0];
      assert.equal(Number(stored.quota),140);assert.equal(stored.price_snapshot.mode,'legacy');
    });
    await suite.test('full HTTP relay charges Go fractional and cache prices, including genuine free requests', async () => {
      await database.transaction(async (client) => writeGoOptions(client, secrets, { ModelRatio: '{"seed-model":0.125}', CompletionRatio: '{"seed-model":3.5}', CacheRatio: '{"seed-model":0.1}' }));
      const before = Number((await database.query('SELECT quota FROM users WHERE id=$1', [ids.normal])).rows[0].quota);
      const ordinary = await request('/v1/chat/completions', `sk-${bare}`, { model: 'seed-model', messages: [{ role: 'user', content: 'hi' }], max_tokens: 10 });
      assert.equal(ordinary.status, 200, ordinary.text);
      const cached = await request('/v1/chat/completions', `sk-${bare}`, { model: 'seed-model', messages: [{ role: 'user', content: 'cached' }], max_tokens: 10 });
      assert.equal(cached.status, 200, cached.text);
      const charges = (await database.query('SELECT quota,price_snapshot,usage FROM billing_ledger WHERE request_id=ANY($1::uuid[]) ORDER BY quota DESC', [[ordinary.requestId, cached.requestId]])).rows;
      assert.deepEqual(charges.map((row) => Number(row.quota)), [2, 1]); assert.equal(charges[1].usage.prompt_tokens_details.cached_tokens, 6);
      assert.equal(Number((await database.query('SELECT quota FROM users WHERE id=$1', [ids.normal])).rows[0].quota), before - 3);
      await database.transaction(async (client) => writeGoOptions(client, secrets, { ModelRatio: '{"seed-model":0}' }));
      const free = await request('/pg/chat/completions', tokens.normal, { model: 'seed-model', messages: [{ role: 'user', content: 'hi' }], max_tokens: 10 });
      assert.equal(free.status, 200, free.text);
      const ledger = (await database.query('SELECT reserved,quota,state FROM billing_ledger WHERE request_id=$1', [free.requestId])).rows[0];
      assert.equal(Number(ledger.reserved), 0); assert.equal(Number(ledger.quota), 0); assert.equal(ledger.state, 'settled');
      const pricing = await request('/api/pricing', tokens.normal);
      const displayed = pricing.json.data.find((row) => row.model_name === 'seed-model');
      assert.equal(displayed.model_ratio, 0, 'public price must use the same Go configuration as actual free billing');
      assert.equal(displayed.completion_ratio, 3.5); assert.equal(displayed.cache_ratio, 0.1);
      assert.deepEqual(displayed.enable_groups, ['seed-test']); assert.match(displayed.pricing_version, /^[a-f0-9]{64}$/u);
    });
  } finally { await app.close(); await new Promise((resolve) => fixture.close(resolve)); process.env.DATABASE_URL = originalURL; await admin.query(`DROP SCHEMA "${schema}" CASCADE`); await admin.end(); }
});
