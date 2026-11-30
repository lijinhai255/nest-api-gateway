import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import test from 'node:test';
import { Pool } from 'pg';
import { NestFactory } from '@nestjs/core';
// compiledRoot 隔离编译输出，测试只在随机PG schema写入。
const compiledRoot = process.env.CATALOG_TEST_DIST ?? '../../dist';
const { CatalogModule } = await import(`${compiledRoot}/modules/catalog/catalog.module.js`);
const { catalogEntities } = await import(`${compiledRoot}/infrastructure/database/entities/catalog.entities.js`);
const { DatabaseService } = await import(`${compiledRoot}/infrastructure/database/database.service.js`);
const { AuthService } = await import(`${compiledRoot}/modules/auth/auth.service.js`);
const { SecretsService } = await import(`${compiledRoot}/common/secrets.service.js`);
const { readGoOptions, writeGoOptions } = await import(`${compiledRoot}/infrastructure/settings/go-options.js`);

/** Go元数据契约和并发版本的真实HTTP/数据库回归；上游仅用本机协议样本。 */
test('catalog model/vendor/prefill CRUD and real-source metadata selection', async (suite) => {
  const source = process.env.DATABASE_URL; assert.ok(source);
  const schema = `catalog_test_${randomUUID().replaceAll('-', '')}`;
  const pool = new Pool({ connectionString: source }); await pool.query(`CREATE SCHEMA "${schema}"`);
  const url = new URL(source); url.searchParams.set('options', `-c search_path=${schema}`); process.env.DATABASE_URL = url.href;
  let upstreamDescription = 'Official description'; let unavailable = false;
  // fixture 提供Go同字段目录；不是厂商推理，不代表官方在线服务已验收。
  const fixture = createServer((req, res) => {
    if (unavailable) { res.writeHead(503); return res.end(); }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ success: true, data: req.url.endsWith('vendors.json') ? [{ name: 'Vendor A', description: 'Vendor upstream', icon: 'OpenAI', status: 1 }, { name: 'Remote Vendor', icon: 'Remote', status: 1 }] : [
      { model_name: 'm-exact', description: upstreamDescription, icon: 'OpenAI', tags: 'official', vendor_name: 'Vendor A', endpoints: ['openai'], status: 1, name_rule: 0 },
      { model_name: 'remote-new', description: 'New model', icon: 'Remote', tags: '', vendor_name: 'Remote Vendor', endpoints: { openai: { path: '/v1/chat/completions', method: 'POST' } }, status: 1, name_rule: 0 },
      { model_name: 'blocked', description: 'Do not overwrite', vendor_name: '', endpoints: [], status: 1, name_rule: 0 },
    ] }));
  });
  await new Promise((resolve) => fixture.listen(0, '127.0.0.1', resolve));
  process.env.SYNC_UPSTREAM_BASE = `http://127.0.0.1:${fixture.address().port}`; process.env.METADATA_SYNC_ALLOWED_HOSTS = '127.0.0.1';
  const app = await NestFactory.create(CatalogModule, { logger: false });
  const database = app.get(DatabaseService);
  // root最终注册共享index；本隔离模块测试只在初始化前补充自有实体，不创建第二个池。
  const existing = database.dataSource.options.entities ?? [];
  database.dataSource.setOptions({ entities: [...existing, ...catalogEntities.filter((entity) => !existing.some((old) => old.options?.name === entity.options.name))] });
  let vendorA; let vendorB; let exact; let pattern; let channel;
  try {
    await app.listen(0, '127.0.0.1');
    const auth = app.get(AuthService); const secrets = app.get(SecretsService); const origin = await app.getUrl();
    const password = 'catalog integration passphrase!'; const hash = await auth.hashPassword(password); const tokens = {};
    /** 真实HTTP请求，凭证只存在内存。 */
    const request = async (path, { token = tokens.root, method = 'GET', body } = {}) => { const response = await fetch(`${origin}${path}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }); return { status: response.status, json: await response.json() }; };
    for (const [name, role] of [['root', 100], ['admin', 10], ['normal', 1]]) {
      await database.query('INSERT INTO users(username,display_name,password_hash,role) VALUES($1,$4,$2,$3)', [name, hash, role, name]);
      tokens[name] = (await request('/api/user/login', { token: null, method: 'POST', body: { username: name, password } })).json.data.access_token;
    }
    /** 统一的前端模型表单，避免测试意外依赖默认元数据可见性。 */
    const model = (name, extra = {}) => ({ model_name: name, status: 1, sync_official: 1, name_rule: 0, description: 'Local', icon: '', tags: 'text', endpoints: '["openai"]', ...extra });
    await suite.test('provider reference without slash is a user route distinct from admin metadata with slash', async () => {
      const reference = await request('/api/models', { token: tokens.normal });
      assert.equal(reference.status,200); assert.ok(Array.isArray(reference.json.data['1'])); assert.ok(reference.json.data['1'].includes('sora-2'));
      assert.ok(reference.json.data['24'].includes('veo-3.0-generate-001')); assert.ok(reference.json.data['26'].includes('cogvideox-flash'));
      assert.equal('items' in reference.json.data,false);
      assert.equal((await request('/api/models/',{ token:tokens.normal })).status,403);
      assert.equal((await request('/api/models',{ token:null })).status,401);
    });
    await suite.test('missing models route is fixed and every catalog endpoint checks administrator access', async () => {
      assert.equal((await request('/api/models/', { token: null })).status, 401);
      for (const path of ['/api/models/', '/api/vendors/', '/api/prefill_group']) assert.equal((await request(path, { token: tokens.normal })).status, 403);
      assert.equal((await request('/api/models/', { token: tokens.admin })).status, 200);
    });
    await suite.test('vendor and model CRUD preserve Go fields, capabilities and actual references', async () => {
      vendorA = (await request('/api/vendors/', { method: 'POST', body: { name: 'Vendor A', icon: 'OpenAI' } })).json.data;
      vendorB = (await request('/api/vendors/', { method: 'POST', body: { name: 'Vendor B' } })).json.data;
      assert.match(vendorA.version, /^[a-f0-9]{64}$/);
      assert.equal((await request('/api/vendors/', { method: 'POST', body: { name: ' vendor a ' } })).status, 400);
      const created = await request('/api/models/', { method: 'POST', body: model('m-exact', { vendor_id: vendorA.id, capabilities: ['text_generation', 'text_generation'] }) });
      assert.equal(created.status, 200, JSON.stringify(created.json)); exact = created.json.data;
      assert.equal(exact.has_metadata, true); assert.deepEqual(exact.capabilities, ['text_generation']);
      pattern = (await request('/api/models/', { method: 'POST', body: model('m-', { name_rule: 1, vendor_id: vendorA.id, capabilities: ['image_generation'] }) })).json.data;
      assert.equal((await request('/api/models/', { method: 'POST', body: model('bad', { vendor_id: 99999 }) })).status, 400);
      assert.equal((await request('/api/models/', { method: 'POST', body: model('bad', { endpoints: 'true' }) })).status, 400);
      assert.equal((await request('/api/models/', { method: 'POST', body: model('bad', { capabilities: ['invalid'] }) })).status, 400);
      const rootId = Number((await database.query("SELECT id FROM users WHERE username='root'")).rows[0].id);
      assert.ok(rootId > 0);
      channel = Number((await database.query("INSERT INTO channels(name,key_ciphertext,base_url,models) VALUES('Catalog route','fixture','https://api.openai.com/v1',$1) RETURNING id", [['m-exact', 'm-hidden', 'missing-route', 'm-del']])).rows[0].id);
      await request('/api/models/', { method: 'POST', body: model('m-hidden', { status: 0 }) });
      await request('/api/models/', { method: 'POST', body: model('blocked', { sync_official: 0 }) });
      const enriched = (await request(`/api/models/${exact.id}`)).json.data;
      assert.equal(enriched.configured_channel_count, 1); assert.equal(enriched.square_state, 'visible');
      assert.deepEqual(enriched.bound_channels, [{ name: 'Catalog route', type: 1 }]);
      assert.deepEqual(enriched.supported_endpoints, ['openai']); assert.deepEqual(enriched.quota_types, [0]);
      await database.transaction((client) => writeGoOptions(client, secrets, { ModelPrice: '{"m-exact":0.1}' }));
      assert.deepEqual((await request(`/api/models/${exact.id}`)).json.data.quota_types, [1]);
      await database.transaction((client) => writeGoOptions(client, secrets, { ModelPrice: '{}' }));
      assert.equal((await request(`/api/models/${pattern.id}`)).json.data.square_state, 'partial');
      const refs = await request(`/api/vendors/${vendorA.id}`, { method: 'DELETE' });
      assert.equal(refs.status, 409); assert.equal(refs.json.code, 'VENDOR_REFERENCED'); assert.equal(refs.json.reference_counts[vendorA.id], 2);
      const updated = await request('/api/models/?status_only=true', { method: 'PUT', body: { id: exact.id, status: 0, model_name: 'must-not-overwrite' } });
      assert.equal(updated.json.data.model_name, 'm-exact'); assert.equal(updated.json.data.capabilities[0], 'text_generation');
      await request('/api/models/?status_only=true', { method: 'PUT', body: { id: exact.id, status: 1 } });
      await database.query('INSERT INTO models(id,model_name,vendor_id,status,sync_official,name_rule,created_time,updated_time,capabilities) VALUES(50,\'legacy-preserved\',$1,1,1,0,111,222,\'["text_generation"]\'::jsonb)', [vendorA.id]);
      const imported = (await request('/api/models/50')).json.data; assert.equal(imported.id, 50); assert.equal(imported.created_time, 111); assert.deepEqual(imported.capabilities, ['text_generation']);
    });
    await suite.test('model search has correct pagination counts, OR capabilities and synthetic channel rows', async () => {
      const page = (await request('/api/models/search?keyword=m-&page_size=1')).json.data; assert.equal(page.page_size, 1); assert.equal(page.items.length, 1); assert.ok(page.total >= 3);
      const caps = (await request('/api/models/?capabilities=text_generation,image_generation')).json.data; assert.equal(caps.total, 3);
      assert.equal((await request('/api/models/?square_state=invalid')).status, 400);
      assert.equal((await request('/api/models/?capabilities=unknown')).status, 400);
      assert.ok((await request('/api/models/?include_channel_models=true')).json.data.items.some((row) => row.id === 0 && row.model_name === 'missing-route'));
      assert.ok((await request('/api/models/missing')).json.data.includes('missing-route'));
      const linked = (await request('/api/vendors/search?association=linked')).json.data; assert.equal(linked.total, 1); assert.equal(linked.items[0].id, vendorA.id);
      assert.equal((await request('/api/models/square_usage?days=3')).status, 400);
      const usage = (await request('/api/models/square_usage?days=7')).json.data; assert.ok(usage.some((row) => row.model_name === 'm-exact')); assert.ok(!usage.some((row) => row.model_name === 'm-hidden'));
    });
    await suite.test('vendor optimistic versions and atomic assign/merge/delete guard concurrent references', async () => {
      const operation = { action: 'assign', model_ids: [exact.id], target_vendor_id: vendorB.id };
      const preview = (await request('/api/vendors/operations/preview', { method: 'POST', body: operation })).json.data;
      assert.equal(preview.models[0].vendor_id, vendorA.id);
      await request('/api/vendors/', { method: 'PUT', body: { id: vendorA.id, name: 'Vendor A', description: 'Changed concurrently', version: vendorA.version } });
      const conflict = await request('/api/vendors/operations', { method: 'POST', body: { ...operation, expected_version: preview.version } });
      assert.equal(conflict.status, 409); assert.equal(conflict.json.code, 'VENDOR_CONFLICT');
      const next = (await request('/api/vendors/operations/preview', { method: 'POST', body: operation })).json.data;
      const applied = await request('/api/vendors/operations', { method: 'POST', body: { ...operation, expected_version: next.version } }); assert.deepEqual(applied.json.data.updated_models, [exact.id]);
      assert.equal((await request('/api/vendors/operations', { method: 'POST', body: { ...operation, expected_version: next.version } })).status, 409);
      const merge = { action: 'merge', vendor_ids: [vendorB.id], target_vendor_id: vendorA.id };
      const merged = (await request('/api/vendors/operations/preview', { method: 'POST', body: merge })).json.data;
      assert.equal((await request('/api/vendors/operations', { method: 'POST', body: { ...merge, expected_version: merged.version } })).status, 200);
      assert.equal((await request(`/api/vendors/${vendorB.id}`)).status, 404);
      assert.equal((await request(`/api/models/${exact.id}`)).json.data.vendor_id, vendorA.id);
    });
    await suite.test('batch delete is atomic and root-only pricing removal clears encrypted maps plus plugin variants', async () => {
      const removed = (await request('/api/models/', { method: 'POST', body: model('m-del') })).json.data;
      await database.query('INSERT INTO model_prices(model_name,input_rate,output_rate) VALUES(\'m-del\',1,1)');
      await database.transaction((client) => writeGoOptions(client, secrets, { ModelRatio: '{"m-del":1,"keep":2}', 'billing_setting.plugin_billing_expr': '{"plug::m-del":"old","plug::keep":"keep"}' }));
      assert.equal((await request('/api/models/delete', { token: tokens.admin, method: 'POST', body: { model_ids: [removed.id], remove_pricing: true } })).status, 403);
      assert.equal((await request('/api/models/delete', { method: 'POST', body: { model_ids: [removed.id, 999999] } })).status, 409);
      assert.equal((await request(`/api/models/${removed.id}?remove_pricing=invalid`, { method: 'DELETE' })).status, 400);
      assert.equal((await request('/api/models/delete', { method: 'POST', body: { model_ids: [removed.id], remove_pricing: 'false' } })).status, 400);
      const deletion = await request('/api/models/delete', { method: 'POST', body: { model_ids: [removed.id, removed.id], remove_pricing: true, remove_from_channels: true } });
      assert.deepEqual(deletion.json.data, { deleted_count: 1, updated_channels: 1 });
      const options = await readGoOptions(database, secrets); assert.deepEqual(JSON.parse(options.ModelRatio), { keep: 2 }); assert.deepEqual(JSON.parse(options['billing_setting.plugin_billing_expr']), { 'plug::keep': 'keep' });
      assert.equal((await database.query('SELECT * FROM model_prices WHERE model_name=\'m-del\'')).rowCount, 0);
      assert.ok(!(await database.query('SELECT models FROM channels WHERE id=$1', [channel])).rows[0].models.includes('m-del'));
      assert.equal((await request(`/api/models/${removed.id}`)).status, 404);
      const bad = (await request('/api/models/', { method: 'POST', body: model('bad-map') })).json.data;
      await database.transaction((client) => writeGoOptions(client, secrets, { ModelRatio: '[' }));
      assert.equal((await request(`/api/models/${bad.id}?remove_pricing=true`, { method: 'DELETE' })).status, 400);
      assert.equal((await request(`/api/models/${bad.id}`)).status, 200);
      await database.transaction((client) => writeGoOptions(client, secrets, { ModelRatio: '{}' }));
    });
    await suite.test('prefill groups round-trip JSON arrays and string values with real CRUD', async () => {
      const created = await request('/api/prefill_group', { method: 'POST', body: { name: 'Test group', type: 'model', items: ['m-exact', 'missing-route'], description: 'Reusable' } }); assert.equal(created.status, 200);
      const group = created.json.data; assert.deepEqual(group.items, ['m-exact', 'missing-route']);
      assert.equal((await request('/api/prefill_group?type=tag')).json.data.length, 0);
      assert.equal((await request('/api/prefill_group', { method: 'POST', body: { name: 'Test group', type: 'tag', items: [] } })).status, 409);
      assert.equal((await request('/api/prefill_group', { method: 'PUT', body: { id: group.id, items: '["string"]' } })).json.data.items, '["string"]');
      assert.equal((await request(`/api/prefill_group/${group.id}`, { method: 'DELETE' })).status, 200);
      assert.deepEqual((await request('/api/prefill_group?type=model')).json.data, []);
    });
    await suite.test('real upstream preview and selected apply reject stale source/local records and never fake success', async () => {
      const preview = (await request('/api/models/sync_upstream/preview?locale=en')).json.data;
      assert.equal(preview.source.locale, 'en'); assert.match(preview.source.models_url, /api\/i18n\/en\/newapi\/models.json$/);
      assert.equal(preview.candidates.find((row) => row.model_name === 'blocked').kind, 'blocked');
      const candidate = preview.candidates.find((row) => row.model_name === 'remote-new'); assert.equal(candidate.kind, 'create'); assert.equal(candidate.vendor_to_create, 'Remote Vendor');
      const sync = { locale: 'en', source_version: preview.source.version, selections: [{ model_name: candidate.model_name, record_version: candidate.record_version, create: true, fields: [] }] };
      upstreamDescription = 'New source revision';
      assert.equal((await request('/api/models/sync_upstream', { method: 'POST', body: sync })).status, 409); upstreamDescription = 'Official description';
      const result = await request('/api/models/sync_upstream', { method: 'POST', body: sync }); assert.equal(result.status, 200, JSON.stringify(result.json)); assert.deepEqual(result.json.data.created_models, ['remote-new']); assert.deepEqual(result.json.data.created_vendors, ['Remote Vendor']);
      assert.equal((await request('/api/models/sync_upstream', { method: 'POST', body: sync })).status, 409);
      const updatePreview = (await request('/api/models/sync_upstream/preview?locale=en')).json.data;
      const update = updatePreview.candidates.find((row) => row.model_name === 'm-exact');
      const payload = { locale: 'en', source_version: updatePreview.source.version, selections: [{ model_name: 'm-exact', record_version: update.record_version, create: false, fields: ['description'] }] };
      await request('/api/models/', { method: 'PUT', body: { ...model('m-exact', { vendor_id: vendorA.id }), id: exact.id, description: 'Concurrent' } });
      assert.equal((await request('/api/models/sync_upstream', { method: 'POST', body: payload })).status, 409);
      const latest = (await request('/api/models/sync_upstream/preview?locale=en')).json.data; payload.selections[0].record_version = latest.candidates.find((row) => row.model_name === 'm-exact').record_version;
      assert.equal((await request('/api/models/sync_upstream', { method: 'POST', body: payload })).status, 200);
      const selectivelyUpdated = (await request(`/api/models/${exact.id}`)).json.data;
      assert.equal(selectivelyUpdated.description, 'Official description'); assert.equal(selectivelyUpdated.icon, ''); assert.equal(selectivelyUpdated.vendor_id, vendorA.id);
      unavailable = true; assert.equal((await request('/api/models/sync_upstream/preview?locale=en')).status, 502);
    });
  } finally {
    await app.close(); await new Promise((resolve) => fixture.close(resolve)); process.env.DATABASE_URL = source;
    delete process.env.SYNC_UPSTREAM_BASE; delete process.env.METADATA_SYNC_ALLOWED_HOSTS;
    await pool.query(`DROP SCHEMA "${schema}" CASCADE`); await pool.end();
  }
});
