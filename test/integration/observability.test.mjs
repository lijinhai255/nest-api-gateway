import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Pool } from 'pg';
import { NestFactory } from '@nestjs/core';
// compiledRoot 隔离编译输出，避免其它代理同时修改dist。
const compiledRoot = process.env.OBSERVABILITY_TEST_DIST ?? '../../dist';
const { ObservabilityModule } = await import(`${compiledRoot}/modules/observability/observability.module.js`);
const { DatabaseService } = await import(`${compiledRoot}/infrastructure/database/database.service.js`);
const { AuthService } = await import(`${compiledRoot}/modules/auth/auth.service.js`);
const { PerformanceService } = await import(`${compiledRoot}/modules/observability/performance.service.js`);

/** 随机schema验证实际PG聚合与Go协议样本，不修改public用户/渠道或Go数据。 */
test('performance and local system information match Go response and authorization semantics', async (suite) => {
  const sourceURL = process.env.DATABASE_URL;
  assert.ok(sourceURL);
  const schema = `observability_test_${randomUUID().replaceAll('-', '')}`;
  const pool = new Pool({ connectionString: sourceURL, connectionTimeoutMillis: 5000 });
  await pool.query(`CREATE SCHEMA "${schema}"`);
  const url = new URL(sourceURL); url.searchParams.set('options', `-c search_path=${schema}`);
  process.env.DATABASE_URL = url.href;
  process.env.NODE_NAME = 'observability-test-node'; process.env.DEPLOYMENT_REVISION = 'test-revision-123';
  const app = await NestFactory.create(ObservabilityModule, { logger: false });
  try {
    await app.listen(0, '127.0.0.1');
    const database = app.get(DatabaseService);
    const auth = app.get(AuthService);
    const {SecretsService}=await import(`${compiledRoot}/common/secrets.service.js`);
    const {writeGoOptions}=await import(`${compiledRoot}/infrastructure/settings/go-options.js`);
    await database.transaction(client=>writeGoOptions(client,app.get(SecretsService),{HeaderNavModules:'{"pricing":{"enabled":true,"requireAuth":true}}'}));
    const metrics = app.get(PerformanceService);
    const origin = await app.getUrl();
    const password = 'observability integration secret!';
    const passwordHash = await auth.hashPassword(password);
    const tokens = {};
    const ids = {};
    /** 发出真实HTTP请求，临时token只存在内存。 */
    const request = async (path, token, body) => {
      const response = await fetch(`${origin}${path}`, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
      return { status: response.status, json: await response.json() };
    };
    for (const [username, role] of [['root', 100], ['admin', 10], ['normal', 1]]) {
      ids[username] = Number((await database.query('INSERT INTO users(username,display_name,password_hash,role) VALUES($1,$4,$2,$3) RETURNING id', [username, passwordHash, role, username])).rows[0].id);
      tokens[username] = (await request('/api/user/login', null, { username, password })).json.data.access_token;
    }
    const hour = Math.floor(Date.now() / 3600000) * 3600;
    /** 每个样本有真实ledger/log，unknown/ignored不能伪造为失败或成功。 */
    const seed = async (model, state, latency, output, timestamp = hour, outcome = null, stream = true, ttft = null, generation = null) => {
      const requestId = randomUUID();
      await database.query('INSERT INTO billing_ledger(request_id,user_id,channel_id,model_name,state,reserved,input_rate,output_rate,is_stream) VALUES($1,$2,1,$3,$4,10000,1,1,$5)', [requestId, ids.normal, model, state, stream]);
      await database.query('INSERT INTO usage_logs(request_id,user_id,channel,model_name,type,quota,prompt_tokens,completion_tokens,use_time,is_stream,created_at,perf_outcome,ttft_ms,generation_ms) VALUES($1,$2,1,$3,$4,0,10,$5,$6,$7,$8,$9,$10,$11)', [requestId, ids.normal, model, state === 'settled' ? 2 : 5, output, latency / 1000, stream, timestamp, outcome, ttft, generation]);
      return requestId;
    };
    await suite.test('missing routes red case is now authenticated and no-sample Go shape is exact', async () => {
      assert.equal((await request('/api/data/perf-metrics/summary')).status, 401);
      assert.equal((await request('/api/perf-metrics/summary')).status, 401);
      assert.equal((await request('/api/data/perf-metrics/summary', tokens.normal)).status, 403);
      const empty = await request('/api/perf-metrics/summary?hours=1', tokens.normal);
      assert.equal(empty.status, 200);
      assert.deepEqual(Object.keys(empty.json.data).sort(), ['models', 'summary', 'window_end', 'window_start']);
      assert.equal(empty.json.data.summary, null); assert.deepEqual(empty.json.data.models, []);
      const detail = await request('/api/perf-metrics?model=missing&hours=1', tokens.normal);
      assert.deepEqual(detail.json.data.groups, []); assert.deepEqual(detail.json.data.series, []); assert.equal(detail.json.data.summary, null);
      assert.equal(detail.json.data.series_schema, 'dbcd0a3c01b55203');
      assert.equal((await request('/api/perf-metrics', tokens.normal)).status, 400);
    });
    await seed('model-a', 'settled', 1000, 20, hour, 'success', true, 100, 500);
    await seed('model-a', 'refunded', 3000, 0, hour, 'failure');
    for (let index = 0; index < 3; index++) await seed('model-b', 'settled', 2000, 10, hour, 'success', true, null, 1000);
    await seed('model-a', 'refunded', 999000, 999, hour, 'ignored');
    await seed('unknown-model', 'pending', 999000, 999);
    await seed('history-model', 'settled', 4000, 8, hour - 48 * 3600, null, false);
    await suite.test('request-weighted summary, model ordering and schema match Go sample contract', async () => {
      const response = await request('/api/perf-metrics/summary?hours=1', tokens.normal);
      assert.equal(response.status, 200);
      assert.deepEqual(response.json.data.summary, { avg_latency_ms: 2000, success_rate: 80, avg_tps: 14.29 });
      assert.deepEqual(response.json.data.models.map((row) => row.model_name), ['model-b', 'model-a']);
      assert.deepEqual(Object.keys(response.json.data.models[0]).sort(), ['avg_latency_ms', 'avg_tps', 'model_name', 'recent_success_series', 'success_rate']);
      assert.equal(response.json.data.window_start, hour);
      assert.equal((await request('/api/data/perf-metrics/summary?hours=1', tokens.admin)).status, 200);
      assert.equal((await request('/api/data/perf-metrics/summary?hours=1', tokens.root)).json.data.summary.success_rate, 80);
    });
    await suite.test('model and allowed-group filters, TTFT and ascending sparse series are exact', async () => {
      const response = await request('/api/perf-metrics?model=model-a&group=default&hours=1', tokens.normal);
      assert.deepEqual(response.json.data.summary, { avg_latency_ms: 2000, success_rate: 50, avg_tps: 40 });
      assert.deepEqual(response.json.data.groups[0], { group: 'default', avg_ttft_ms: 100, avg_latency_ms: 2000, success_rate: 50, avg_tps: 40, series: [{ ts: hour, avg_ttft_ms: 100, avg_latency_ms: 2000, success_rate: 50, avg_tps: 40 }] });
      const denied = await request('/api/perf-metrics?model=model-a&group=internal', tokens.normal);
      assert.equal(denied.json.data.summary, null); assert.deepEqual(denied.json.data.groups, []);
      const point = (await request('/api/perf-metrics?model=model-b&hours=1', tokens.normal)).json.data.series[0];
      assert.equal(point.avg_ttft_ms, 0, 'Go zero means no TTFT observations, not a fabricated measurement');
    });
    await suite.test('recent_model expands only requested historical models and enforces the Go 50-model cap', async () => {
      const response = await request('/api/perf-metrics/summary?hours=1&recent_model=history-model', tokens.normal);
      assert.equal(response.json.data.summary.avg_latency_ms, 2333); assert.equal(response.json.data.summary.success_rate, 83.33);
      assert.deepEqual(response.json.data.recent_success_series['history-model'], [{ ts: hour - 48 * 3600, success_rate: 100 }]);
      assert.ok(response.json.data.models.some((model) => model.model_name === 'history-model' && model.avg_tps === 2));
      assert.equal((await request(`/api/perf-metrics/summary?${Array.from({ length: 51 }, () => 'recent_model=x').join('&')}`, tokens.normal)).status, 400);
      const invalid = (await request('/api/perf-metrics/summary?hours=invalid', tokens.normal)).json.data;
      assert.equal(invalid.window_start, hour - 23 * 3600);
      const capped = (await request('/api/perf-metrics/summary?hours=9999', tokens.normal)).json.data;
      assert.equal(capped.window_start, hour - 719 * 3600);
      assert.equal(metrics.window('9007199254740993').hours, 720, 'Go int64 inputs above JS safe integer still clamp to720');
      assert.equal(metrics.window('9223372036854775808').hours, 24, 'Go int64 overflow falls back to24');
    });
    await suite.test('recording is single-use, nullable and preserves financial truth; percentiles are measured', async () => {
      const requestId = await seed('measured', 'pending', 500, 1);
      assert.equal(await metrics.recordPerformance(requestId, { outcome: 'failure', ttftMs: 12, generationMs: 200 }), true);
      assert.equal(await metrics.recordPerformance(requestId, { outcome: 'success', ttftMs: 0 }), false);
      const stored = (await database.query('SELECT perf_outcome,ttft_ms,generation_ms,quota FROM usage_logs WHERE request_id=$1', [requestId])).rows[0];
      assert.equal(stored.perf_outcome, 'failure'); assert.equal(stored.ttft_ms, 12); assert.equal(Number(stored.quota), 0);
      assert.equal((await database.query('SELECT state FROM billing_ledger WHERE request_id=$1', [requestId])).rows[0].state, 'pending');
      await assert.rejects(metrics.recordPerformance(randomUUID(), { outcome: 'success', ttftMs: -1 }));
      const percentiles = await metrics.latencyPercentiles('1');
      assert.equal(percentiles.request_count, 6); assert.ok(percentiles.p50_ms > 0); assert.ok(percentiles.p99_ms >= percentiles.p95_ms);
    });
    await suite.test('system-info is root-only, reports actual stable local node and no fake distributed sync', async () => {
      assert.equal((await request('/api/system-info/sync')).status, 401);
      assert.equal((await request('/api/system-info/sync', tokens.normal)).status, 403);
      assert.equal((await request('/api/system-info/instances', tokens.admin)).status, 403);
      const sync = await request('/api/system-info/sync', tokens.root);
      assert.deepEqual(sync.json, { success: true, message: '', data: { topics: [], nodes: [{ node_name: 'observability-test-node', online: true, topics: {} }] } });
      const response = await request('/api/system-info/instances', tokens.root);
      assert.equal(response.status, 200); assert.equal(response.json.data.length, 1);
      const node = response.json.data[0];
      assert.equal(node.node_name, 'observability-test-node'); assert.equal(node.info.runtime.version, 'test-revision-123');
      assert.equal(node.info.extra.node_version, process.version); assert.equal(node.info.extra.queue_configured, false);
      assert.ok(node.started_at <= node.last_seen_at); assert.ok(node.info.resources.storage.total_bytes > 0);
      assert.equal(JSON.stringify(response.json).includes(sourceURL), false);
      assert.equal(JSON.stringify(response.json).includes(process.env.ENCRYPTION_KEY), false);
      assert.equal((await request('/api/system-info/instances', tokens.root)).json.data[0].started_at, node.started_at);
    });
    await suite.test('imported counters and live groups merge by hour with usable-group authorization', async () => {
      const { SecretsService } = await import(`${compiledRoot}/common/secrets.service.js`);
      const { writeGoOptions } = await import(`${compiledRoot}/infrastructure/settings/go-options.js`);
      await database.transaction(client => writeGoOptions(client, app.get(SecretsService), { GroupRatio: JSON.stringify({default:1,vip:1,'seed-test':1,'secret-group':1}), UserUsableGroups: JSON.stringify({default:'Default group'}), 'group_ratio_setting.group_special_usable_group': '{}' }));
      await database.query("UPDATE users SET group_name='seed-test' WHERE id=$1", [ids.normal]);
      await database.query("INSERT INTO go_perf_metrics(id,group_name,bucket_ts,model_name,ttft_count,ttft_sum_ms,generation_ms,output_tokens,request_count,success_count,total_latency_ms) VALUES(31,'seed-test',$1,'imported-model',1,25,1000,7,2,1,4000),(32,'secret-group',$1,'imported-model',1,900,1000,99,100,100,900000)", [hour]);
      const live = await seed('imported-model','settled',2000,3,hour,'success',true,75,1000);
      await database.query("UPDATE usage_logs SET group_name='seed-test' WHERE request_id=$1", [live]);
      const own = await request('/api/perf-metrics?model=imported-model&hours=1', tokens.normal);
      assert.equal(own.status,200); assert.deepEqual(own.json.data.summary,{avg_latency_ms:2000,success_rate:66.67,avg_tps:5});
      assert.deepEqual(own.json.data.groups.map(row=>row.group),['seed-test']); assert.equal(own.json.data.groups[0].avg_ttft_ms,50); assert.equal(own.json.data.series.length,1);
      assert.equal((await request('/api/perf-metrics?model=imported-model&group=secret-group&hours=1',tokens.normal)).json.data.summary,null);
      const admin = await request('/api/data/perf-metrics/summary?hours=1',tokens.admin);
      assert.ok(admin.json.data.models.find(row=>row.model_name==='imported-model').avg_latency_ms>8000);
      assert.equal((await request('/api/perf-metrics?model=imported-model&hours=1',tokens.root)).json.data.summary,null,'root role does not bypass public group visibility');
      const recent = await request('/api/perf-metrics/summary?hours=1&recent_model=imported-model',tokens.normal);
      assert.equal(recent.json.data.recent_success_series['imported-model'].length,1);
    });
  } finally {
    await app.close(); process.env.DATABASE_URL = sourceURL;
    await pool.query(`DROP SCHEMA "${schema}" CASCADE`); await pool.end();
  }
});
