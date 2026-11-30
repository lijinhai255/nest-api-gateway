import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { RelayService } from '../../dist/modules/relay/relay.service.js';

/** 响应边界替身只模拟 socket 生命周期，避免把服务端网络取消归因于测试时序。 */
class ResponseBoundary extends EventEmitter {
  destroyed = false; writableEnded = false; headersSent = false;
  setHeader() {} status() { return this; } set() { return this; }
  write() { this.headersSent = true; return true; }
  end() { this.writableEnded = true; }
  json() { this.writableEnded = true; }
}
/** 创建只替代外部系统边界的 Relay，保留真实编排逻辑。 */
function createRelay(billing, provider) {
  return new RelayService({ requireUser: async () => ({ user: { id: 1 }, sessionId: 'test' }) }, {}, { select: async () => ({ id: 1, name: 'fixture' }), recordFailure: async () => {} }, provider, { price: async () => ({ inputRate: 1, outputRate: 1 }) }, billing);
}
const request = { body: { model: 'fixture', messages: [{ role: 'user', content: 'hello' }], stream: true, max_tokens: 32 } };

test('disconnect during reservation refunds without dispatching upstream', async () => {
  let reserveStarted, releaseReservation;
  const started = new Promise(resolve => { reserveStarted = resolve; });
  const released = new Promise(resolve => { releaseReservation = resolve; });
  const finalizations = []; let dispatched = 0;
  const billing = { reserve: async () => { reserveStarted(); await released; return { requestId: 'fixture' }; }, finalize: async (...args) => { finalizations.push(args); return { state: 'refunded', quota: 0 }; } };
  const relay = createRelay(billing, { complete: async () => { dispatched++; throw new Error('Must not dispatch'); } });
  const response = new ResponseBoundary();
  const running = relay.handle(request, response, true);
  await started; response.destroyed = true; response.emit('close'); releaseReservation(); await running;
  assert.equal(dispatched, 0); assert.equal(finalizations[0][1], 'failure');
});

test('usage in an incomplete SSE stream is not treated as final billable usage', async () => {
  const finalizations = [];
  const billing = { reserve: async () => ({ requestId: 'fixture' }), finalize: async (...args) => { finalizations.push(args); return { state: 'pending', quota: 0 }; } };
  const provider = { complete: async () => new Response('data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":1}}\n\n', { headers: { 'content-type': 'text/event-stream' } }) };
  await createRelay(billing, provider).handle(request, new ResponseBoundary(), true);
  assert.equal(finalizations[0][1], 'uncertain'); assert.equal(finalizations[0][2], undefined);
});
