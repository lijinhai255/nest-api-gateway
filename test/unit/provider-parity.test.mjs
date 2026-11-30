import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test, before, after } from 'node:test';

// compiledRoot 可指定隔离编译目录，避免并行任务互相覆盖产物。
const compiledRoot = process.env.PROVIDER_PARITY_DIST ?? '../../dist';
const { ProviderService } = await import(`${compiledRoot}/modules/providers/provider.service.js`);
const { protocolBaseUrl } = await import(`${compiledRoot}/modules/providers/provider.options.js`);
// server 是不消耗真实厂商额度的原生协议样本；received 留存脱敏测试请求。
let server, baseUrl, received;
before(async () => {
  process.env.CHANNEL_ALLOWED_HOSTS = '127.0.0.1';
  server = createServer(async (request, response) => {
    let raw = ''; for await (const chunk of request) raw += chunk;
    received = { path: request.url, headers: request.headers, body: raw ? JSON.parse(raw) : undefined };
    response.setHeader('content-type', 'application/json');
    if (request.url.includes('gemini-broken')) { response.setHeader('content-type', 'text/event-stream'); return response.end('data: {"private-upstream-secret": invalid}\n\n'); }
    if (request.url.includes('gemini-truncated')) { response.setHeader('content-type', 'text/event-stream'); return response.end('data: '+JSON.stringify({ candidates: [{ content: { parts: [{ text: 'partial' }] } }] })+'\n\n'); }
    if (request.url.startsWith('/v1beta/models?')) return response.end(JSON.stringify({ models: [{ name: 'models/gemini-next' }] }));
    if (request.url === '/v1beta/models') return response.end(JSON.stringify({ models: [{ name: 'models/gemini-fixture' }], nextPageToken: 'next' }));
    if (request.url.includes(':streamGenerateContent')) {
      response.setHeader('content-type', 'text/event-stream');
      response.write('data: '+JSON.stringify({ candidates: [{ index: 0, content: { parts: [{ text: '你好' }] } }] })+'\n\n');
      response.end('data: '+JSON.stringify({ candidates: [{ index: 0, content: { parts: [{ text: ' Gemini' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 4, thoughtsTokenCount: 2, totalTokenCount: 9 } })+'\n\n');
      return;
    }
    if (request.url.includes(':generateContent')) return response.end(JSON.stringify({ responseId: 'gemini-response', candidates: [{ index: 0, content: { parts: [{ text: 'Gemini answer' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 4, thoughtsTokenCount: 2, totalTokenCount: 9 } }));
    response.end(JSON.stringify({ id: 'compatible-response', choices: [{ message: { role: 'assistant', content: 'OK' } }], usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); delete process.env.CHANNEL_ALLOWED_HOSTS; });

test('Gemini native request translates system/assistant roles, parameters, authentication and usage', async () => {
  const response = await new ProviderService().complete({ type: 24, base_url: baseUrl, key: 'fixture-key',param_override:{thinking:{type:'disabled'}} }, { model: 'gemini-fixture', messages: [{ role: 'system', content: 'Be concise' }, { role: 'user', content: 'Hello' }, { role: 'assistant', content: 'Hi' }], max_tokens: 16, temperature: 0.3, stream: false });
  assert.equal(received.path, '/v1beta/models/gemini-fixture:generateContent');
  assert.equal(received.headers['x-goog-api-key'], 'fixture-key');
  assert.equal(received.headers.authorization, undefined);
  assert.deepEqual(received.body.systemInstruction, { parts: [{ text: 'Be concise' }] });
  assert.equal(received.body.contents[1].role, 'model');
  assert.equal(received.body.generationConfig.maxOutputTokens, 16);
  assert.equal(received.body.generationConfig.temperature, 0.3);
  assert.deepEqual(received.body.generationConfig.thinkingConfig,{thinkingBudget:0});
  const body = await response.json();
  assert.equal(body.choices[0].message.content, 'Gemini answer');
  assert.equal(body.choices[0].finish_reason, 'stop');
  assert.equal(body.usage.prompt_tokens, 3);
  assert.equal(body.usage.completion_tokens, 6);
  assert.equal(body.usage.total_tokens, 9);
});

test('Gemini native SSE translates chunks, real usage and terminal completion', async () => {
  const response = await new ProviderService().complete({ type: 24, base_url: `${baseUrl}/v1beta`, key: 'fixture-key', model_mapping: { public: 'gemini-fixture' } }, { model: 'public', messages: [{ role: 'user', content: 'Hello' }], stream: true, max_tokens: 16 });
  assert.equal(received.path, '/v1beta/models/gemini-fixture:streamGenerateContent?alt=sse');
  assert.match(response.headers.get('content-type'), /text\/event-stream/);
  const frames = (await response.text()).split('\n').filter(line=>line.startsWith('data: ')).map(line=>line.slice(6));
  assert.equal(frames.at(-1), '[DONE]');
  const objects = frames.filter(frame=>frame!=='[DONE]').map(JSON.parse);
  assert.equal(objects.map(frame=>frame.choices?.[0]?.delta?.content??'').join(''), '你好 Gemini');
  assert.ok(objects.some(frame=>frame.usage?.completion_tokens===6));
});

test('Gemini model discovery follows bounded page tokens using native authentication', async () => {
  assert.deepEqual(await new ProviderService().listModels({ type: 24, base_url: baseUrl, key: 'fixture-key' }), ['gemini-fixture', 'gemini-next']);
  assert.equal(received.headers['x-goog-api-key'], 'fixture-key');
});

test('Zhipu v4 uses native prefix, clamps top_p and executes imported thinking option', async () => {
  await new ProviderService().complete({ type: 26, base_url: baseUrl, key: 'fixture-key', param_override: { thinking: { type: 'disabled' } } }, { model: 'glm-fixture', messages: [{ role: 'user', content: 'Hi' }], top_p: 1, max_completion_tokens: 16 });
  assert.equal(received.path, '/api/paas/v4/chat/completions');
  assert.equal(received.headers.authorization, 'Bearer fixture-key');
  assert.equal(received.body.top_p, 0.99);
  assert.equal(received.body.max_tokens, 16);
  assert.equal(received.body.max_completion_tokens, undefined);
  assert.deepEqual(received.body.thinking, { type: 'disabled' });
});

test('VolcEngine uses api/v3 and bot paths without repeating configured prefixes', async () => {
  const service = new ProviderService();
  await service.complete({ type: 45, base_url: baseUrl, key: 'fixture-key', param_override: { thinking: { type: 'disabled' } } }, { model: 'ep-fixture', messages: [{ role: 'user', content: 'Hi' }] });
  assert.equal(received.path, '/api/v3/chat/completions');
  assert.deepEqual(received.body.thinking, { type: 'disabled' });
  await service.complete({ type: 45, base_url: `${baseUrl}/api/v3`, key: 'fixture-key' }, { model: 'bot-fixture', messages: [{ role: 'user', content: 'Hi' }] });
  assert.equal(received.path, '/api/v3/bots/chat/completions');
  await service.complete({ type: 45, base_url: `${baseUrl}/api/coding/v3`, key: 'fixture-key' }, { model: 'bot-fixture', messages: [{ role: 'user', content: 'Hi' }] });
  assert.equal(received.path, '/api/coding/v3/chat/completions');
});

test('OpenAI imported delete operations and system prompt settings change the real wire request', async () => {
  await new ProviderService().complete({ type: 1, base_url: `${baseUrl}/v1`, key: 'fixture-key', param_override: { operations: [{ mode: 'delete', path: 'temperature' }, { mode: 'delete', path: 'top_p' }, { mode: 'delete', path: 'top_k' }] }, setting: { system_prompt: 'Configured instruction', system_prompt_override: true } }, { model: 'fixture', messages: [{ role: 'system', content: 'Original' }, { role: 'user', content: 'Hi' }], temperature: 0.2, top_p: 0.9, top_k: 4 });
  assert.equal(received.body.temperature, undefined);
  assert.equal(received.body.top_p, undefined);
  assert.equal(received.body.top_k, undefined);
  assert.deepEqual(received.body.messages, [{ role: 'system', content: 'Configured instruction' }, { role: 'user', content: 'Hi' }]);
});

test('Gemini stream truncation never fabricates DONE or usage and malformed events are redacted', async () => {
  const service = new ProviderService();
  const truncated = await service.complete({ type: 24, base_url: baseUrl, key: 'fixture-key' }, { model: 'gemini-truncated', messages: [{ role: 'user', content: 'Hi' }], stream: true });
  const text = await truncated.text();
  assert.ok(!text.includes('[DONE]'));
  assert.ok(!text.includes('"usage"'));
  const broken = await service.complete({ type: 24, base_url: baseUrl, key: 'fixture-key' }, { model: 'gemini-broken', messages: [{ role: 'user', content: 'Hi' }], stream: true });
  await assert.rejects(broken.text(), error => error.name === 'UpstreamError' && !error.message.includes('private-upstream-secret'));
});

test('Go named coding-plan prefixes resolve without losing protocol paths', () => {
  assert.equal(protocolBaseUrl({ type: 26, base_url: 'glm-coding-plan', key: 'fixture' }), 'https://open.bigmodel.cn/api/coding/paas/v4');
  assert.equal(protocolBaseUrl({ type: 45, base_url: 'doubao-coding-plan', key: 'fixture' }), 'https://ark.cn-beijing.volces.com/api/coding/v3');
  assert.equal(protocolBaseUrl({ type: 45, base_url: 'http://127.0.0.1/api/coding/v3', key: 'fixture' }), 'http://127.0.0.1/api/coding/v3');
});
