import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test, before, after } from 'node:test';

// compiledPath 可指向隔离构建目录，避免其他模块构建覆盖测试产物。
const compiledPath = process.env.PROVIDER_DIST || '../../dist/modules/providers/provider.service.js';
// adapter 是实际编译后的厂商适配器；缺失实现由首个断言报告。
const adapter = await import(compiledPath).catch((error) => {
  if (error.code === 'ERR_MODULE_NOT_FOUND') return {};
  throw error;
});
test('exports the provider adapter API', () => {
  assert.equal(typeof adapter.ProviderService, 'function');
  assert.equal(typeof adapter.validateBaseUrl, 'function');
  assert.equal(typeof adapter.UpstreamError, 'function');
});

// received 保存本地上游实际收到的请求，用于验证请求体和请求头。
let received;
// baseUrl 和 server 属于无真实密钥的 HTTP 协议样本。
let baseUrl;
let server;
before(async () => {
  process.env.CHANNEL_ALLOWED_HOSTS = '127.0.0.1';
  server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    received = { url: request.url, headers: request.headers, body: Buffer.concat(chunks).toString() };
    if (request.url.startsWith('/streamslow')) {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write('data: {"choices":[]}\n\n');
      return;
    }
    if (request.url.startsWith('/slow')) {
      request.on('close', () => response.destroy());
      return;
    }
    if (request.url.startsWith('/redirect')) {
      response.writeHead(302, { location: '/v1/chat/completions' }).end();
      return;
    }
    if (request.url.startsWith('/failure')) {
      response.writeHead(request.url.startsWith('/failure503') ? 503 : 429).end('secret-upstream-key internal.example');
      return;
    }
    if (request.url.startsWith('/huge')) {
      response.end(JSON.stringify({ data: [{ id: 'x'.repeat(2 * 1024 * 1024) }] }));
      return;
    }
    if (request.url.endsWith('/models')) {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ data: [{ id: 'model-a' }, { id: 'model-a' }, { id: 'model-b' }, { id: '' }, { id: 3 }] }));
      return;
    }
    if (JSON.parse(received.body).stream) {
      response.setHeader('content-type', 'text/event-stream');
      response.end('data: {"choices":[{"delta":{"content":"你好"}}]}\n\ndata: [DONE]\n\n');
      return;
    }
    response.setHeader('content-type', 'application/json');
    response.end('{"id":"fixture","choices":[]}');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  delete process.env.CHANNEL_ALLOWED_HOSTS;
  delete process.env.UPSTREAM_TIMEOUT_MS;
});

test('validates exact host allowlist and rejects unsafe URL components', { skip: !adapter.ProviderService }, () => {
  for (const value of ['file:///tmp/key', 'https://api.openai.com', 'http://127.0.0.1.evil', 'http://user:pass@127.0.0.1', 'http://127.0.0.1?x=1', 'http://127.0.0.1#x', 'nonsense']) {
    assert.throws(() => adapter.validateBaseUrl(value));
  }
  assert.equal(adapter.validateBaseUrl(`${baseUrl}/v1///`), `${baseUrl}/v1`);
  delete process.env.CHANNEL_ALLOWED_HOSTS;
  assert.equal(adapter.validateBaseUrl('https://api.openai.com/v1'), 'https://api.openai.com/v1');
  assert.throws(() => adapter.validateBaseUrl('http://localhost:3000/v1'));
  process.env.CHANNEL_ALLOWED_HOSTS = '127.0.0.1';
});

test('posts mapped model and server bearer key without mutating request', { skip: !adapter.ProviderService }, async () => {
  const body = { model: 'public-model', messages: [{ role: 'user', content: 'hello' }] };
  const response = await new adapter.ProviderService().complete({ base_url: `${baseUrl}/v1/`, key: 'fixture-key', model_mapping: { 'public-model': 'upstream-model' } }, body);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).id, 'fixture');
  assert.equal(received.url, '/v1/chat/completions');
  assert.equal(received.headers.authorization, 'Bearer fixture-key');
  assert.equal(received.headers.cookie, undefined);
  assert.equal(received.headers['new-api-user'], undefined);
  assert.equal(JSON.parse(received.body).model, 'upstream-model');
  assert.equal(body.model, 'public-model');
});

test('preserves SSE bytes and forces stream usage metadata', { skip: !adapter.ProviderService }, async () => {
  const response = await new adapter.ProviderService().complete({ base_url: `${baseUrl}/v1`, key: 'fixture' }, { model: 'test', stream: true, stream_options: { include_usage: false, extra: true } });
  assert.equal(response.headers.get('content-type'), 'text/event-stream');
  assert.equal(await response.text(), 'data: {"choices":[{"delta":{"content":"你好"}}]}\n\ndata: [DONE]\n\n');
  assert.deepEqual(JSON.parse(received.body).stream_options, { include_usage: true, extra: true });
});

test('redacts upstream failures and blocks redirects without retry', { skip: !adapter.ProviderService }, async () => {
  const service = new adapter.ProviderService();
  await assert.rejects(service.complete({ base_url: `${baseUrl}/failure`, key: 'fixture' }, { model: 'test' }), (error) => error instanceof adapter.UpstreamError && error.status === 429 && error.responseReceived === true && !/secret|internal|127\.0\.0\.1/.test(error.message));
  await assert.rejects(service.complete({ base_url: `${baseUrl}/failure503`, key: 'fixture' }, { model: 'test' }), (error) => error.status === 503 && error.responseReceived === true);
  await assert.rejects(service.complete({ base_url: `${baseUrl}/redirect`, key: 'fixture' }, { model: 'test' }), (error) => error instanceof adapter.UpstreamError && error.status === 502 && error.responseReceived === false);
});

test('lists bounded unique models and rejects oversized model responses', { skip: !adapter.ProviderService }, async () => {
  const service = new adapter.ProviderService();
  assert.deepEqual(await service.listModels({ base_url: `${baseUrl}/v1`, key: 'fixture' }), ['model-a', 'model-b']);
  assert.equal(received.url, '/v1/models');
  await assert.rejects(service.listModels({ base_url: `${baseUrl}/huge`, key: 'fixture' }), adapter.UpstreamError);
});

test('aborts outbound requests on client disconnect or timeout', { skip: !adapter.ProviderService }, async () => {
  const service = new adapter.ProviderService();
  const controller = new AbortController();
  const pending = service.complete({ base_url: `${baseUrl}/slow`, key: 'fixture' }, { model: 'test' }, controller.signal);
  controller.abort();
  await assert.rejects(pending);
  process.env.UPSTREAM_TIMEOUT_MS = '20';
  await assert.rejects(service.complete({ base_url: `${baseUrl}/slow`, key: 'fixture' }, { model: 'test' }), (error) => error instanceof adapter.UpstreamError && error.status === 504 && error.responseReceived === false);
  delete process.env.UPSTREAM_TIMEOUT_MS;
});

test('keeps timeout and client cancellation active after SSE response headers', { skip: !adapter.ProviderService, timeout: 5000 }, async context => {
  // previous恢复原预算；timeout在真实HTTP响应头到达后触发，避免CPU调度把用例变成握手超时。
  const previous=process.env.UPSTREAM_TIMEOUT_MS,timeout=new AbortController();
  const clock=context.mock.method(AbortSignal,'timeout',milliseconds=>{assert.equal(milliseconds,50);return timeout.signal;});
  const service = new adapter.ProviderService();
  try{
    process.env.UPSTREAM_TIMEOUT_MS='50';
    const response=await service.complete({base_url:`${baseUrl}/streamslow`,key:'fixture'},{model:'test',stream:true});
    assert.equal(response.status,200);
    // reading已开始消费真实未结束SSE；这里只控制超时信号，fetch/流/取消均用实际实现。
    const reading=response.text();timeout.abort(new DOMException('Synthetic deadline elapsed','TimeoutError'));
    await assert.rejects(reading);
  }finally{clock.mock.restore();if(previous===undefined)delete process.env.UPSTREAM_TIMEOUT_MS;else process.env.UPSTREAM_TIMEOUT_MS=previous;}
  const controller = new AbortController();
  const cancelledResponse = await service.complete({ base_url: `${baseUrl}/streamslow`, key: 'fixture' }, { model: 'test', stream: true }, controller.signal);
  controller.abort();
  await assert.rejects(cancelledResponse.text());
});
