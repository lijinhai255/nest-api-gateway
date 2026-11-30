import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Pool } from 'pg';
// compiledRoot 允许当前迁移器使用独立编译目录，不覆盖运行中的服务。
const compiledRoot = process.env.IMPORT_TEST_DIST ?? '../../dist';
const { DatabaseService } = await import(`${compiledRoot}/infrastructure/database/database.service.js`);
const { SecretsService, keyHash } = await import(`${compiledRoot}/common/secrets.service.js`);
const { GoSnapshotImporter } = await import(`${compiledRoot}/infrastructure/database/go-snapshot-importer.js`);

/** 返回无真实秘密的 Go 协议样本，刻意包含历史缺失资源和原始请求编号。 */
function snapshot() {
  return {
    users: [{ id: 1, username: 'go-root', display_name: 'Go Root', password: '$argon2id$v=19$m=19456,t=2,p=1$sample$sample', role: 100, status: 1, quota: 987654321, used_quota: 1234567, request_count: 345, group: 'default', created_at: 1700000000, auth_version: 1, setting: '{"language":"zh","unknown":"preserve"}', last_login_at: 1700000010 }],
    channels: [{ id: 5, type: 45, key: 'fixture-channel-secret', name: 'Source Volc', status: 1, base_url: 'https://ark.cn-beijing.volces.com', models: 'seed-lite,seed-chat', group: 'seed-test', created_time: 1700000001, priority: 0, param_override: '{"thinking":{"type":"disabled"}}', setting: '', settings: '', model_mapping: '', status_code_mapping: '', channel_info: { is_multi_key: false }, used_quota: 321 }],
    tokens: [{ id: 13, user_id: 1, key: 'a'.repeat(48), name: 'Imported key', status: 1, remain_quota: 12345678, used_quota: 456, unlimited_quota: false, expired_time: -1, created_time: 1700000002, group: 'seed-test', allow_ips: '', auto_groups: '', cross_group_retry: false, allow_user_quota_query: true, default_model: 'seed-lite' }],
    logs: [{ id: 356, user_id: 1, created_at: 1700000020, type: 2, content: '', username: 'historical-name', token_name: 'deleted-key-name', model_name: 'seed-lite', quota: 56, prompt_tokens: 21, completion_tokens: 7, use_time: 2, is_stream: true, channel_id: 999, channel_name: 'deleted-channel', token_id: 999, group: 'seed-test', ip: '192.0.2.1', request_id: 'go-request-not-a-uuid', upstream_request_id: 'upstream-fixture', other: '{"cache_tokens":3}' }, { id: 357, user_id: 1, created_at: 1700000021, type: 1, content: 'historical top-up', quota: 10000, channel_id: 0, token_id: 0, request_id: '', other: '' }],
    options: [{ key: 'ModelRatio', value: '{"seed-lite":0.1}' }, { key: 'SmtpPassword', value: 'fixture-mail-secret' }],
    quota_data: [{ id: 39, user_id: 1, created_at: 1699999200, count: 3, quota: 56, token_used: 28, token_id: 13, channel_id: 5, username: 'go-root', model_name: 'seed-lite', use_group: 'seed-test', node_name: 'old-go-node', cache_read_tokens: 0, cache_creation_tokens: 0 }],
    perf_metrics: [{ id: 31, group: 'seed-test', bucket_ts: 1699999200, model_name: 'seed-lite', ttft_count: 1, ttft_sum_ms: 25, generation_ms: 1000, output_tokens: 7, request_count: 1, success_count: 1, total_latency_ms: 2000 }],
    tasks: [{ id: 99, task_id: 'historical-task-fixture', platform: 'seed3d', created_at: 1700000001, updated_at: 1700000002, user_id: 1, group: 'seed-test', channel_id: 5, quota: 175000, action: 'generate', status: 'SUCCESS', fail_reason: '', submit_time: 1700000001, start_time: 1700000001, finish_time: 1700000002, progress: '100%', properties: { origin_model_name: 'seed3d' }, data: { result: 'https://fixture.invalid/result' }, private_data: { api_key: 'fixture-task-private-key', upstream_task_id: 'fixture-upstream-task' } }],
    user_sessions: [{ id: 'source-session', user_id: 1, access_token: 'fixture-old-session-secret' }],
    models: [{ id: 6, model_name: 'seed-lite', description: 'Source metadata', icon: 'VolcEngine', tags: 'source', capabilities: '["text"]', vendor_id: 2, endpoints: '{"openai":{"path":"/v1/chat/completions","method":"POST"}}', status: 1, sync_official: 0, name_rule: 0, created_time: 1700000001, updated_time: 1700000002, deleted_at: null }], vendors: [{ id: 2, name: 'VolcEngine', description: 'Source vendor', icon: 'VolcEngine', status: 1, created_time: 1700000001, updated_time: 1700000002, deleted_at: null }], prefill_groups: [], two_fas: [], passkey_credentials: [],
  };
}

/** 真实PG验证导入原子性、ID/金额不变、秘密重加密和旧会话不激活。 */
test('Go snapshot imports into an empty independent schema without rebilling or exposing secrets', async (suite) => {
  const sourceURL = process.env.DATABASE_URL;
  assert.ok(sourceURL);
  const schema = `go_import_test_${randomUUID().replaceAll('-', '')}`;
  const admin = new Pool({ connectionString: sourceURL, connectionTimeoutMillis: 5000 });
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const scopedURL = new URL(sourceURL); scopedURL.searchParams.set('options', `-c search_path=${schema}`);
  process.env.DATABASE_URL = scopedURL.href;
  const database = new DatabaseService();
  await database.onModuleInit();
  const secrets = new SecretsService();
  const importer = new GoSnapshotImporter(database, secrets);
  const source = snapshot();
  try {
    await suite.test('invalid identity reference rolls the complete import back', async () => {
      const invalid = structuredClone(source); invalid.tokens[0].user_id = 999;
      await assert.rejects(importer.import(invalid), /user|reference|owner/iu);
      for (const table of ['users', 'channels', 'api_keys', 'usage_logs', 'go_source_rows']) assert.equal(Number((await database.query(`SELECT count(*) AS count FROM ${table}`)).rows[0].count), 0);
    });
    let report;
    await suite.test('actual import preserves IDs, balances and source hashes with no historical reservations', async () => {
      report = await importer.import(source);
      assert.equal(report.counts.users, 1); assert.equal(report.counts.channels, 1); assert.equal(report.counts.tokens, 1); assert.equal(report.counts.logs, 2);
      const user = (await database.query('SELECT * FROM users WHERE id=1')).rows[0];
      assert.equal(user.username, 'go-root'); assert.equal(user.password_hash, source.users[0].password); assert.equal(Number(user.quota), 987654321); assert.equal(Number(user.used_quota), 1234567); assert.equal(Number(user.request_count), 345); assert.equal(user.setting, source.users[0].setting);
      const channel = (await database.query('SELECT * FROM channels WHERE id=5')).rows[0];
      assert.equal(channel.type, 45); assert.deepEqual(channel.group_names, ['seed-test']); assert.deepEqual(channel.models, ['seed-lite', 'seed-chat']); assert.equal(secrets.decrypt(channel.key_ciphertext), source.channels[0].key); assert.deepEqual(channel.payload.param_override, { thinking: { type: 'disabled' } }); assert.equal(JSON.stringify(channel.payload).includes('fixture-channel-secret'), false);
      const key = (await database.query('SELECT * FROM api_keys WHERE id=13')).rows[0];
      assert.equal(key.key_hash, keyHash(`sk-${source.tokens[0].key}`)); assert.equal(secrets.decrypt(key.key_ciphertext), source.tokens[0].key); assert.equal(Number(key.remain_quota), 12345678); assert.equal(key.group_name, 'seed-test'); assert.equal(key.default_model, 'seed-lite');
      assert.equal(Number((await database.query('SELECT count(*) AS count FROM billing_ledger')).rows[0].count), 0);
      assert.equal(Number((await database.query('SELECT count(*) AS count FROM auth_sessions')).rows[0].count), 0);
      const logs = (await database.query('SELECT * FROM usage_logs ORDER BY id')).rows;
      assert.deepEqual(logs.map((row) => Number(row.id)), [356, 357]); assert.equal(logs[0].request_id, null); assert.equal(logs[0].source_request_id, 'go-request-not-a-uuid'); assert.equal(logs[0].upstream_request_id, 'upstream-fixture'); assert.equal(logs[0].source_username, 'historical-name'); assert.equal(logs[0].source_token_name, 'deleted-key-name'); assert.equal(Number(logs[0].channel), 999); assert.equal(logs[0].group_name, 'seed-test'); assert.equal(logs[0].other, source.logs[0].other);
      assert.equal(Number((await database.query('SELECT sum(quota) AS quota FROM go_quota_data')).rows[0].quota), 56);
      assert.equal(Number((await database.query('SELECT sum(ttft_sum_ms) AS ttft FROM go_perf_metrics')).rows[0].ttft), 25);
      const model = (await database.query('SELECT * FROM models WHERE id=6')).rows[0];
      assert.ok(model, 'source metadata must be available to catalog rather than archived only');
      assert.equal(model.model_name, 'seed-lite'); assert.deepEqual(model.capabilities, ['text']); assert.equal(Number(model.vendor_id), 2);
      const task = (await database.query('SELECT * FROM task_history WHERE id=99')).rows[0];
      assert.ok(task, 'historical tasks must be queryable without submitting them again'); assert.equal(task.is_historical, true); assert.equal(task.status, 'SUCCESS'); assert.equal(Number(task.quota), 175000); assert.deepEqual(task.properties, source.tasks[0].properties); assert.equal(task.private_data_ciphertext.includes('fixture-task-private-key'), false); assert.deepEqual(JSON.parse(secrets.decrypt(task.private_data_ciphertext)), source.tasks[0].private_data);
    });
    await suite.test('source rows and options are encrypted, and verification detects changed amounts', async () => {
      const row = (await database.query("SELECT row_ciphertext FROM go_source_rows WHERE source_table='user_sessions'")).rows[0];
      assert.equal(row.row_ciphertext.includes('fixture-old-session-secret'), false); assert.equal(JSON.parse(secrets.decrypt(row.row_ciphertext)).access_token, 'fixture-old-session-secret');
      const option = (await database.query("SELECT value FROM gateway_settings WHERE key='go.option.SmtpPassword'")).rows[0].value;
      assert.equal(JSON.stringify(option).includes('fixture-mail-secret'), false); assert.equal(secrets.decrypt(option.ciphertext), 'fixture-mail-secret');
      const comparison = await importer.verify(source);
      assert.equal(comparison.ok, true); assert.deepEqual(comparison.differences, []);
      await database.query('UPDATE users SET quota=quota-1 WHERE id=1');
      const changed = await importer.verify(source);
      assert.equal(changed.ok, false); assert.ok(changed.differences.some((value) => value.includes('users.quota')));
      await database.query('UPDATE users SET quota=quota+1 WHERE id=1');
      assert.match(report.fingerprint, /^[a-f0-9]{64}$/u);
    });
    await suite.test('verification checks every mapped field, encrypted option and archived source row', async () => {
      for (const [change, restore, marker] of [
        ['UPDATE go_quota_data SET quota=quota+1', 'UPDATE go_quota_data SET quota=quota-1', 'quota_data.quota'],
        ['UPDATE go_perf_metrics SET ttft_sum_ms=ttft_sum_ms+1', 'UPDATE go_perf_metrics SET ttft_sum_ms=ttft_sum_ms-1', 'perf_metrics.ttft_sum_ms'],
        ['UPDATE models SET vendor_id=0', 'UPDATE models SET vendor_id=2', 'models.vendor_id'],
        ["UPDATE channels SET models=ARRAY['wrong']", "UPDATE channels SET models=ARRAY['seed-lite','seed-chat']", 'channels.models'],
        ['UPDATE channels SET priority=NULL', 'UPDATE channels SET priority=0', 'channels.priority'],
        ['UPDATE usage_logs SET completion_tokens=completion_tokens+1', 'UPDATE usage_logs SET completion_tokens=completion_tokens-1', 'logs.completion_tokens'],
      ]) {
        await database.query(change);
        const changed = await importer.verify(source);
        assert.equal(changed.ok, false, marker); assert.ok(changed.differences.some((value) => value.includes(marker)), marker);
        await database.query(restore);
      }
      const oldOption = (await database.query("SELECT value FROM gateway_settings WHERE key='go.option.SmtpPassword'")).rows[0].value;
      await database.query("UPDATE gateway_settings SET value=$1::jsonb WHERE key='go.option.SmtpPassword'", [JSON.stringify({ ciphertext: secrets.encrypt('different-fixture-secret') })]);
      assert.equal((await importer.verify(source)).ok, false);
      await database.query("UPDATE gateway_settings SET value=$1::jsonb WHERE key='go.option.SmtpPassword'", [JSON.stringify(oldOption)]);
      const archived = (await database.query("DELETE FROM go_source_rows WHERE source_table='user_sessions' RETURNING *")).rows[0];
      assert.equal((await importer.verify(source)).ok, false);
      await database.query('INSERT INTO go_source_rows(source_table,ordinal,row_ciphertext) VALUES($1,$2,$3)', [archived.source_table, archived.ordinal, archived.row_ciphertext]);
      assert.deepEqual(await importer.verify(source), { ok: true, differences: [] });
    });
    await suite.test('an earlier isolated copy can materialize historical tasks without rebilling or overwriting rows', async () => {
      await database.query('DELETE FROM task_history');
      const originalQuota = (await database.query('SELECT quota FROM users WHERE id=1')).rows[0].quota;
      const hydrated = await importer.hydrateTasks(source);
      assert.equal(hydrated.imported, 1); assert.equal(hydrated.comparison.ok, true);
      assert.equal((await database.query('SELECT quota FROM users WHERE id=1')).rows[0].quota, originalQuota);
      assert.equal(Number((await database.query('SELECT count(*) AS count FROM billing_ledger')).rows[0].count), 0);
      await assert.rejects(importer.hydrateTasks(source), /empty/iu);
      const changed = structuredClone(source); changed.tasks[0].quota++;
      await assert.rejects(importer.hydrateTasks(changed), /fingerprint/iu);
    });
    await suite.test('nonempty targets refuse reimport and next sequence values exceed preserved IDs', async () => {
      await assert.rejects(importer.import(source), /empty|nonempty/iu);
      assert.equal(Number((await database.query("INSERT INTO users(username,password_hash) VALUES('post-import','fixture') RETURNING id")).rows[0].id), 2);
      assert.equal(Number((await database.query("INSERT INTO channels(name,key_ciphertext,base_url,models) VALUES('next','fixture','https://api.openai.com',ARRAY['x']) RETURNING id")).rows[0].id), 6);
      assert.equal(Number((await database.query("SELECT nextval(pg_get_serial_sequence('api_keys','id')) AS id")).rows[0].id), 14);
    });
  } finally { await database.onModuleDestroy(); process.env.DATABASE_URL = sourceURL; await admin.query(`DROP SCHEMA "${schema}" CASCADE`); await admin.end(); }
});
