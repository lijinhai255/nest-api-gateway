import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { createServer } from 'node:http';
import test from 'node:test';
import { Pool } from 'pg';
import { NestFactory } from '@nestjs/core';
// compiledRoot指向独立输出；首次红灯使用已存在AuthModule证明插件路由404。
const compiledRoot = process.env.PLUGINS_TEST_DIST ?? '../../dist';
const { AuthModule } = await import(`${compiledRoot}/modules/auth/auth.module.js`);
const { AuthService } = await import(`${compiledRoot}/modules/auth/auth.service.js`);
const { SecretsService } = await import(`${compiledRoot}/common/secrets.service.js`);
const { DatabaseService } = await import(`${compiledRoot}/infrastructure/database/database.service.js`);
let PluginsModule;
try { ({ PluginsModule } = await import(`${compiledRoot}/modules/plugins/plugins.module.js`)); } catch (error) { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; }
/** 路由契约首个红灯：插件管理必须存在并要求有效会话。 */
test('plugin registry and task history enforce the Go management contract', async (suite) => {
 const source = process.env.DATABASE_URL; assert.ok(source);
 const schema = `plugin_test_${randomUUID().replaceAll('-', '')}`;
 const pool = new Pool({ connectionString: source }); await pool.query(`CREATE SCHEMA "${schema}"`);
 const scoped = new URL(source); scoped.searchParams.set('options', `-c search_path=${schema}`); process.env.DATABASE_URL = scoped.href;
 const app = await NestFactory.create(PluginsModule ?? AuthModule, { logger: false });
 let fixture;
 try {
  await app.listen(0, '127.0.0.1'); const origin = await app.getUrl(); const database = app.get(DatabaseService); const auth = app.get(AuthService); const secrets = app.get(SecretsService); const tokens = {}; const ids = {};
  /** 真实HTTP请求，测试凭证不写到日志。 */
  const request = async (path, { token = tokens.root, method = 'GET', body } = {}) => { const response = await fetch(origin + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); return { status: response.status, json: await response.json() }; };
  const hash = await auth.hashPassword('plugin fixture long passphrase!');
  for (const [name, role] of [['root', 100], ['admin', 10], ['normal', 1], ['other', 1]]) { ids[name] = Number((await database.query('INSERT INTO users(username,password_hash,role) VALUES($1,$2,$3) RETURNING id', [name, hash, role])).rows[0].id); tokens[name] = (await request('/api/user/login', { token: null, method: 'POST', body: { username: name, password: 'plugin fixture long passphrase!' } })).json.data.access_token; }
  // U2源task_plugin.bind默认不授予Admin；本套旧正例明确提供绑定权限。
  await database.query("INSERT INTO authorization_policy_rules(subject,resource,action,effect)VALUES($1,'task_plugin','bind','allow')",[`user:${ids.admin}`]);
  /** 合成可执行源码，不使用真实上游凭证。 */
  const plugin = (version, extra = '') => `export const meta={apiVersion:1,key:"alice_fixture",name:"Fixture",version:"${version}",author:{name:"Alice"},configSchema:{type:"object",properties:{}}}; export function ingress(ctx,req){return {action:"continue",seen:req.body.text}} ${extra}`;
  await suite.test('all management routes require root while binding options allow administrator', async () => {
   assert.equal((await request('/api/plugin/task', { token: null })).status, 401);
   assert.equal((await request('/api/plugin/task', { token: tokens.admin })).status, 403);
   assert.equal((await request('/api/task_plugin_options', { token: tokens.normal })).status, 403);
   assert.equal((await request('/api/task_plugin_options', { token: tokens.admin })).status, 200);
  });
  await suite.test('builtins are actual compiled Go sources with honest executable options', async () => {
   const rows = (await request('/api/plugin/task')).json.data; assert.equal(rows.length, 21);
   for (const key of ['request-filter', 'request-redact', 'auto-reasoning']) assert.equal(rows.find((row) => row.meta.key === key).runtime_status, 'registered');
   assert.equal(rows.find((row) => row.meta.key === 'sunoapi').runtime_status, 'not_registered');
   const options = (await request('/api/task_plugin_options', { token: tokens.admin })).json.data; assert.equal(options.length, 3); assert.ok(options.every((row) => row.transform && !row.task && !row.provider));
   const detail = (await request('/api/plugin/task/request-filter')).json.data; assert.equal(detail.layer, 'factory'); assert.ok(detail.source.includes('export function ingress')); assert.equal(typeof detail.meta.name, 'string'); assert.equal(detail.meta.name_i18n.zh, '请求过滤');
   const dryrun = await request('/api/plugin/task/request-filter/dryrun', { method: 'POST', body: { hook: 'ingress', args: [{ format: 'openai', config: { rules: [{ pattern: 'secret', type: 'keyword' }] } }, { body: { messages: [{ role: 'user', content: 'a secret memo' }] } }] } }); assert.equal(dryrun.json.data.action, 'reject');
   assert.equal((await request('/api/plugin/task/request-filter/dryrun', { method: 'POST', body: { hook: 'missing', args: [] } })).status, 400);
   assert.equal((await request('/api/plugin/task/request-filter/versions/1.0.0', { method: 'DELETE' })).status, 404);
  });
  await suite.test('real compile install versions activation and hash conflicts persist atomically', async () => {
   assert.equal((await request('/api/plugin/task', { method: 'POST', body: { source: 'not JavaScript {' } })).status, 400);
   assert.equal((await request('/api/plugin/task', { method: 'POST', body: { source: plugin('1.0.0'), sourceSha256: '0'.repeat(64) } })).status, 400);
   const first = await request('/api/plugin/task', { method: 'POST', body: { source: plugin('1.0.0'), remark: 'first' } }); assert.equal(first.status, 200); assert.equal(first.json.data.plugin.active, true);
   assert.equal((await request('/api/plugin/task', { method: 'POST', body: { source: plugin('1.0.0', '/*changed*/') } })).status, 409);
   const second = await request('/api/plugin/task', { method: 'POST', body: { source: plugin('2.0.0') } }); assert.equal(second.json.data.plugin.active, false);
   assert.equal((await request('/api/plugin/task/alice_fixture/versions')).json.data.length, 2);
   await Promise.all(['1.0.0', '2.0.0'].map((version) => request('/api/plugin/task/alice_fixture/activate', { method: 'POST', body: { version } })));
   assert.equal((await database.query("SELECT id FROM task_plugins WHERE key='alice_fixture' AND active")).rowCount, 1);
   assert.equal((await request('/api/plugin/task/alice_fixture?version=1.0.0')).json.data.source, plugin('1.0.0'));
   assert.ok(!(await request('/api/plugin/task/alice_fixture/versions')).json.data.some((row) => 'meta' in row || 'icon' in row));
  });
  await suite.test('historical task DTO hides raw payload keys and cross-user data with exact filters', async () => {
   const privateData = { key: 'fixture-do-not-leak', upstream_task_id: 'upstream-42', node_name: 'old-go', execution: { request_id: 'original-request', request_path: '/suno/submit/music', task_plugin: { key: 'sunoapi', name: 'Suno', version: '1.1.0', api_version: 1, generation: 1 } } };
   for (const [taskId, owner, status] of [['history-normal', ids.normal, 'SUCCESS'], ['history-other', ids.other, 'FAILURE'], ['history-flight', ids.normal, 'IN_PROGRESS']]) await database.query("INSERT INTO task_history(created_at,updated_at,task_id,platform,user_id,channel_id,quota,action,status,submit_time,progress,properties,data,private_data_ciphertext,is_historical) VALUES(100,200,$1,$2,$3,999,123,'MUSIC',$4,110,'100%', $5::jsonb,$6::jsonb,$7,true)", [taskId, taskId === 'history-flight' ? 'alice_fixture' : 'sunoapi', owner, status, JSON.stringify({ input: 'source prompt' }), JSON.stringify({ key: 'raw-payload-secret' }), secrets.encrypt(JSON.stringify(privateData))]);
   const self = (await request(`/api/task/self?user_id=${ids.other}&channel_id=999`, { token: tokens.normal })).json.data; assert.equal(self.total, 2); assert.ok(self.items.every((row) => row.user_id === ids.normal && row.channel_id === 0 && row.data === null)); assert.ok(!JSON.stringify(self).includes('fixture-do-not-leak')); assert.ok(!JSON.stringify(self).includes('raw-payload-secret')); assert.ok(self.items.every((row) => !row.root_info && !row.admin_info));
   const admin = (await request('/api/task?platform=sunoapi&status=SUCCESS&start_timestamp=100&end_timestamp=120', { token: tokens.admin })).json.data; assert.equal(admin.total, 1); assert.equal(admin.items[0].channel_id, 999); assert.equal(admin.items[0].admin_info.request_id, 'original-request'); assert.equal(admin.items[0].root_info, undefined);
   const rootView = (await request('/api/task?task_id=history-normal')).json.data.items[0]; assert.equal(rootView.root_info.upstream_task_id, 'upstream-42'); assert.equal(rootView.root_info.node_name, 'old-go'); assert.equal(rootView.data, null);
   assert.equal((await request('/api/task', { token: tokens.normal })).status, 403);
  });
  await suite.test('disable and deletion report actual in-flight references and persist factory state', async () => {
   const blocked = await request('/api/plugin/task/alice_fixture/status', { method: 'POST', body: { enabled: false } }); assert.equal(blocked.json.success, false); assert.equal(blocked.json.data.in_flight_count, 1);
   const active = (await database.query("SELECT version FROM task_plugins WHERE key='alice_fixture' AND active")).rows[0].version;
   assert.equal((await request(`/api/plugin/task/alice_fixture/versions/${active}`, { method: 'DELETE' })).json.success, false);
   assert.equal((await request('/api/plugin/task/alice_fixture/status?force=true', { method: 'POST', body: { enabled: false } })).json.data.plugin_enabled, false);
   assert.equal((await request('/api/plugin/task/alice_fixture/status', { method: 'POST', body: { enabled: 'false' } })).status, 400);
   await request('/api/plugin/task/request-filter/status', { method: 'POST', body: { enabled: false } }); assert.ok(!(await request('/api/task_plugin_options')).json.data.some((row) => row.key === 'request-filter'));
   await request('/api/plugin/task/request-filter/status', { method: 'POST', body: { enabled: true } }); assert.ok((await request('/api/task_plugin_options')).json.data.some((row) => row.key === 'request-filter'));
  });
  await suite.test('marketplace install verifies real configured index and digest without downloading arbitrary URLs', async () => {
   const source = plugin('1.0.0').replaceAll('alice_fixture', 'alice_market'); const digest = createHash('sha256').update(source).digest('hex');
   fixture = createServer((req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ indexVersion: 1, plugins: [{ key: 'alice_market', versions: [{ version: '1.0.0', path: './plugin.js', sha256: digest }] }] })); }); await new Promise((resolve) => fixture.listen(0, '127.0.0.1', resolve));
   process.env.PLUGIN_MARKETPLACE_ALLOWED_HOSTS = '127.0.0.1'; const url = `http://127.0.0.1:${fixture.address().port}/index.json`;
   assert.equal((await request('/api/plugin/task/marketplace/sources', { method: 'PUT', body: [{ name: 'Local fixture', index_url: url }] })).status, 200);
   assert.equal((await request('/api/plugin/task', { method: 'POST', body: { source, marketplaceIndexUrl: url } })).status, 400);
   const installed = await request('/api/plugin/task', { method: 'POST', body: { source, sourceSha256: digest, marketplaceIndexUrl: url } }); assert.equal(installed.status, 200); assert.equal(installed.json.data.meta.key, 'alice_market');
   assert.equal((await request('/api/plugin/task/marketplace/sources', { method: 'PUT', body: [{ name: 'Disallowed', index_url: 'http://169.254.169.254/index' }] })).status, 400);
  });
 } finally { await app.close(); if (fixture) await new Promise((resolve) => fixture.close(resolve)); delete process.env.PLUGIN_MARKETPLACE_ALLOWED_HOSTS; process.env.DATABASE_URL = source; await pool.query(`DROP SCHEMA "${schema}" CASCADE`); await pool.end(); }
});
