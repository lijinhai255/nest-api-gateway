import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
const root = process.env.RELAY_PLUGIN_DIST ?? '../../dist';
const { RelayService } = await import(`${root}/modules/relay/relay.service.js`);
const { ProviderService } = await import(`${root}/modules/providers/provider.service.js`);
const { RequestPluginPlan } = await import(`${root}/modules/request-processing/request-plan.js`);

/** 响应边界替身只模拟 socket 生命周期，避免把服务端网络取消归因于测试时序。 */
class ResponseBoundary extends EventEmitter {
  destroyed = false; writableEnded = false; headersSent = false;
  setHeader() {} status() { return this; } set() { return this; }
  write() { this.headersSent = true; return true; }
  end() { this.writableEnded = true; }
  json() { this.writableEnded = true; }
}
/** @param billing 账务边界与记录器。 @param provider 网络边界或真实预检实现。 @param channel 已选渠道，默认无网络的合成配置。 @returns 保留真实取消/终态编排的Relay。 */
function createRelay(billing, provider, channel = { id: 1, name: 'fixture' }) {
  // 生命周期测试复用真实准备逻辑；网络/账务/分组与明确空工具价格为外部边界，生产配置由专属PG样本覆盖。
  const defaults = new ProviderService();
  const preparedProvider = typeof provider.prepare === 'function' ? provider : { prepare: defaults.prepare.bind(defaults), applyOverrides: defaults.applyOverrides.bind(defaults), preflightPrepared: (prepared) => provider.preflight?.(prepared.channel, prepared.body), completePrepared: (prepared, signal) => provider.complete(prepared.channel, prepared.body, signal) };
  return new RelayService({ requireUser: async () => ({ user: { id: 1, group: 'default' }, sessionId: 'test' }) }, {}, { select: async () => channel, recordFailure: async () => {} }, preparedProvider, { assertGroup: async () => {} }, billing, { recordPerformance: async () => true }, { snapshot: async () => ({}), quote: () => ({ amount: 1000, snapshot: {} }) }, { prepare: async (input) => new RequestPluginPlan([], input, {}, {}), record: async () => undefined }, { assertSupported: async () => undefined });
}
const request = { headers: {}, body: { model: 'fixture', messages: [{ role: 'user', content: 'hello' }], stream: true, max_tokens: 32 } };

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

/** 新内容使较早累计usage过时；没有更新后的用量时不得按旧值结算。 */
test('new streamed content after a usage candidate requires a later usage total', async () => {
  const finalizations=[];
  const billing={reserve:async()=>({requestId:'fixture'}),finalize:async(...args)=>{finalizations.push(args);return {state:args[1]==='success'?'settled':'pending',quota:0};}};
  const stream='data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":1}}\n\ndata: {"choices":[{"delta":{"content":"more tokens"}}],"usage":null}\n\ndata: [DONE]\n\n';
  const provider={complete:async()=>new Response(stream,{headers:{'content-type':'text/event-stream'}})};
  await createRelay(billing,provider).handle(request,new ResponseBoundary(),true);
  assert.equal(finalizations[0][1],'uncertain');assert.equal(finalizations[0][2],undefined);
});

/** 明确未出站的白名单错误不能冻结用户额度。 */
test('local upstream configuration is checked before any reservation or fetch',async()=>{
 const {ProviderService}=await import(`${root}/modules/providers/provider.service.js`);
 const previous=process.env.CHANNEL_ALLOWED_HOSTS;const originalFetch=globalThis.fetch;process.env.CHANNEL_ALLOWED_HOSTS='api.openai.com';
 const events=[];globalThis.fetch=async()=>{events.push('network');throw new Error('Must not fetch');};
 const billing={reserve:async()=>{events.push('reserve');return{requestId:'fixture'};},finalize:async()=>{events.push('finalize');return{state:'pending',quota:0};}};
 try{await assert.rejects(createRelay(billing,new ProviderService(),{id:1,name:'blocked',type:1,base_url:'https://blocked.invalid',key:'fixture'}).handle(request,new ResponseBoundary(),true));assert.deepEqual(events,[]);}
 finally{globalThis.fetch=originalFetch;if(previous===undefined)delete process.env.CHANNEL_ALLOWED_HOSTS;else process.env.CHANNEL_ALLOWED_HOSTS=previous;}
});
