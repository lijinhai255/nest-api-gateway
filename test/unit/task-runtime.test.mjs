import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import test from 'node:test';
// compiledRoot只使用独立输出；这些测试不创建数据库连接，也不调用收费厂商。
const compiledRoot = process.env.PLUGINS_TEST_DIST ?? '../../dist';
const { TaskHttpService, TaskRequestFailure } = await import(`${compiledRoot}/modules/task-runtime/task-http.service.js`);
const { TaskJobsService } = await import(`${compiledRoot}/modules/task-runtime/task-jobs.service.js`);
let TaskWorkerService;
try { ({ TaskWorkerService } = await import(`${compiledRoot}/modules/task-runtime/task-worker.service.js`)); } catch (error) { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; }
/** 本地HTTP样本验证真正发送的认证、幂等头、无重试和完整响应字节hash。 */
test('task HTTP sends one request and hashes the complete bounded JSON response', async () => {
 let requests = 0;
 const server = createServer((req, res) => { requests++; assert.equal(req.method, 'POST'); assert.equal(req.headers.authorization, 'Bearer fixture-secret'); assert.equal(req.headers['x-request-id'], 'host-uuid'); res.setHeader('content-type', 'application/json'); res.end('{"id":"provider-1"}'); });
 await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
 const previous = process.env.CHANNEL_ALLOWED_HOSTS; process.env.CHANNEL_ALLOWED_HOSTS = '127.0.0.1';
 try {
  const baseUrl = `http://127.0.0.1:${server.address().port}`; const http = new TaskHttpService(); const request = http.validate({ url: baseUrl + '/submit', method: 'POST', headers: { Authorization: 'Bearer fixture-secret' }, body: { model: 'fixture' } }, { baseUrl }, false);
  const response = await http.send(request, 'host-uuid'); assert.equal(requests, 1); assert.deepEqual(response.body, { id: 'provider-1' }); assert.equal(response.responseHash, createHash('sha256').update('{"id":"provider-1"}').digest('hex'));
 } finally { if (previous === undefined) delete process.env.CHANNEL_ALLOWED_HOSTS; else process.env.CHANNEL_ALLOWED_HOSTS = previous; await new Promise((resolve) => server.close(resolve)); }
});
/** 插件不能利用字段、凭证URL、跨origin或非只读轮询突破受限HTTP能力。 */
test('task HTTP rejects redirects non JSON and unsafe request capabilities', async () => {
 let requests = 0;
 const server = createServer((req, res) => { requests++; if (req.url === '/redirect') { res.writeHead(307, { location: '/paid-submit' }); res.end(); } else { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end('data: {}\n\n'); } });
 await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
 const previous = process.env.CHANNEL_ALLOWED_HOSTS; process.env.CHANNEL_ALLOWED_HOSTS = '127.0.0.1';
 try {
  const baseUrl = `http://127.0.0.1:${server.address().port}`; const channel = { baseUrl }; const http = new TaskHttpService();
  for (const descriptor of [{ url: 'http://localhost/submit' }, { url: baseUrl + '/submit', redirect: 'follow' }, { url: baseUrl + '/submit', headers: { Cookie: 'secret' } }, { url: baseUrl.replace('://', '://user:pass@') + '/submit' }, { url: baseUrl + '/submit', method: 'DELETE' }]) assert.throws(() => http.validate(descriptor, channel, false), TaskRequestFailure);
  assert.throws(() => http.validate({ url: baseUrl + '/poll', body: {} }, channel, true), TaskRequestFailure);
  await assert.rejects(http.send(http.validate({ url: baseUrl + '/redirect' }, channel, false), 'fixture'), (error) => error instanceof TaskRequestFailure && error.dispatched);
  assert.equal(requests, 1, '307 must never replay the POST');
  await assert.rejects(http.send(http.validate({ url: baseUrl + '/stream' }, channel, false), 'fixture'), (error) => error instanceof TaskRequestFailure && error.dispatched && error.status === 200);
 } finally { if (previous === undefined) delete process.env.CHANNEL_ALLOWED_HOSTS; else process.env.CHANNEL_ALLOWED_HOSTS = previous; await new Promise((resolve) => server.close(resolve)); }
});
/** 取消前退款若因整数溢出进入pending，任务也必须UNKNOWN；不能假称已经退款。 */
test('queued cancellation preserves a pending finance outcome instead of claiming refund', async () => {
 const writes = [];
 const client = { query: async (sql, params) => { if (sql.startsWith('SELECT j.*')) return { rows: [{ request_id: '12345678-1234-1234-1234-123456789abc', state: 'queued', task_history_id: 9 }], rowCount: 1 }; writes.push({ sql, params }); return { rows: [], rowCount: 1 }; } };
 // SQL事务及金融边界无法在纯离线测试接入PG；这里只隔离返回pending这一明确异常分支。
 const jobs = new TaskJobsService({ transaction: (work) => work(client) }, {}, {}, {}, { finalizeTask: async () => ({ state: 'pending', quota: 100 }) }, {}, {});
 await jobs.cancelQueued('12345678-1234-1234-1234-123456789abc', 1);
 assert.ok(writes.some(({ sql, params }) => sql.includes('UPDATE plugin_jobs') && (sql.includes("state='pending'") || params?.includes('pending'))), 'pending funds must remain pending');
 assert.ok(!writes.some(({ sql }) => sql.includes("state='cancelled'") || sql.includes('quota=0')), 'must not advertise cancellation or refunded quota');
});
/** 幂等JSON键排序必须按固定code-unit规则，不能随服务器LANG/ICU语言排序发生变化。 */
test('idempotency canonicalization is deterministic for Unicode JSON keys', async () => {
 const identity = { userId: 1, keyId: 2, group: 'default', userGroup: 'default' }; const input = { requestId: '12345678-1234-1234-1234-123456789abc', pluginKey: 'seed3d', model: 'fixture', action: '3d_generation', body: { content: [{ z: 1, ä: 2 }] }, path: '/v1/tasks/seed3d' };
 const canonical = (value) => Array.isArray(value) ? `[${value.map(canonical).join(',')}]` : value && typeof value === 'object' ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}` : JSON.stringify(value);
 const digest = createHash('sha256').update(canonical({ userId: 1, keyId: 2, group: 'default', pluginKey: input.pluginKey, model: input.model, action: input.action, body: input.body })).digest('hex');
 const existing = { task_id: 'task-existing', submission_hash: digest }; const jobs = new TaskJobsService({ query: async () => ({ rows: [existing] }) }, {}, {}, {}, {}, {}, {});
 assert.equal((await jobs.enqueue(input, identity)).task_id, existing.task_id);
});
/** API进程默认不偷跑worker；显式启用后可消费并优雅停机，错误不会重复提交。 */
test('task worker only consumes when explicitly enabled and stops gracefully', async () => {
 assert.equal(typeof TaskWorkerService, 'function', 'durable queue consumer is implemented');
 const previous = process.env.TASK_WORKER_ENABLED; const previousConcurrency = process.env.TASK_WORKER_CONCURRENCY; let calls = 0;
 try {
  delete process.env.TASK_WORKER_ENABLED; const disabled = new TaskWorkerService({ processOne: async () => { calls++; return false; } }); disabled.onApplicationBootstrap(); await disabled.onModuleDestroy(); assert.equal(calls, 0);
  process.env.TASK_WORKER_ENABLED = 'true'; process.env.TASK_WORKER_CONCURRENCY = '1'; let entered; const processing = new Promise((resolve) => { entered = resolve; }); const enabled = new TaskWorkerService({ processOne: async () => { calls++; entered(); return false; } }); enabled.onApplicationBootstrap(); await processing; await enabled.onModuleDestroy(); const atStop = calls; await new Promise((resolve) => setTimeout(resolve, 30)); assert.equal(calls, atStop); assert.equal(atStop, 1);
 } finally { if (previous === undefined) delete process.env.TASK_WORKER_ENABLED; else process.env.TASK_WORKER_ENABLED = previous; if (previousConcurrency === undefined) delete process.env.TASK_WORKER_CONCURRENCY; else process.env.TASK_WORKER_CONCURRENCY = previousConcurrency; }
});
