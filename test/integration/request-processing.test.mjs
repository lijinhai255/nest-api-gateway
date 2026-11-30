import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Pool } from 'pg';
import { NestFactory } from '@nestjs/core';
// compiledRoot隔离编译/随机schema，最初红灯回退PluginsModule观察真实404。
const compiledRoot = process.env.PLUGINS_TEST_DIST ?? '../../dist';
const { AuthService } = await import(`${compiledRoot}/modules/auth/auth.service.js`);
const { DatabaseService } = await import(`${compiledRoot}/infrastructure/database/database.service.js`);
const { PluginsModule } = await import(`${compiledRoot}/modules/plugins/plugins.module.js`);
let RequestProcessingModule;
try { ({ RequestProcessingModule } = await import(`${compiledRoot}/modules/request-processing/request-processing.module.js`)); } catch (error) { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; }
/** Go实例列表应存在且先认证，不是空404占位。 */
test('request processing instances and actual ordered dry runs', async (suite) => {
 const source = process.env.DATABASE_URL; assert.ok(source); const schema = `request_plugin_test_${randomUUID().replaceAll('-', '')}`;
 const pool = new Pool({ connectionString: source }); await pool.query(`CREATE SCHEMA "${schema}"`); const scoped = new URL(source); scoped.searchParams.set('options', `-c search_path=${schema}`); process.env.DATABASE_URL = scoped.href;
 const app = await NestFactory.create(RequestProcessingModule ?? PluginsModule, { logger: false });
 try {
  await app.listen(0, '127.0.0.1'); const origin = await app.getUrl(); const database = app.get(DatabaseService); const auth = app.get(AuthService); const tokens = {};
  /** 所有配置和Bearer仅在内存中，失败信息不得回显秘密。 */
  const request = async (path, { token = tokens.root, method = 'GET', body } = {}) => { const response = await fetch(origin + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); return { status: response.status, json: await response.json() }; };
  const hash = await auth.hashPassword('request plugin long fixture pass!'); for (const [username, role] of [['root', 100], ['admin', 10], ['normal', 1]]) { await database.query('INSERT INTO users(username,password_hash,role) VALUES($1,$2,$3)', [username, hash, role]); tokens[username] = (await request('/api/user/login', { token: null, method: 'POST', body: { username, password: 'request plugin long fixture pass!' } })).json.data.access_token; }
  // 原Go绑定读取需显式task_plugin.bind；不能将旧预览Admin角色直通当新合同。
  await database.query("INSERT INTO authorization_policy_rules(subject,resource,action,effect) SELECT 'user:'||id::text,'task_plugin','bind','allow' FROM users WHERE username='admin'");
  const instance = (id, plugin, config = {}, extra = {}) => ({ id, name: id, plugin, enabled: true, global: true, groups: [], models: [], config, ...extra });
  const dryrun = (body, extra = {}) => request('/api/request_plugin/dry_run', { method: 'POST', body: { format: 'openai', model: 'm', body, ...extra } });
  await suite.test('instance endpoints enforce root mutations and remove non-root config', async () => {
   assert.equal((await request('/api/request_plugin/instances', { token: null })).status, 401); assert.equal((await request('/api/request_plugin/instances', { token: tokens.normal })).status, 403);
   assert.equal((await request('/api/request_plugin/instances', { token: tokens.admin, method: 'PUT', body: { instances: [] } })).status, 403); assert.equal((await request('/api/request_plugin/dry_run', { token: tokens.admin, method: 'POST', body: {} })).status, 403);
   const saved = await request('/api/request_plugin/instances', { method: 'PUT', body: { instances: [instance('saved-disabled', 'removed-plugin', { token: 'fixture-private-config' }, { enabled: false })] } }); assert.equal(saved.status, 200);
   const admin = (await request('/api/request_plugin/instances', { token: tokens.admin })).json.data; assert.equal(admin.instances[0].config, null); assert.ok(!JSON.stringify(admin).includes('fixture-private-config'));
   const ciphertext = (await database.query("SELECT value FROM gateway_settings WHERE key='go.option.request_plugin_setting.instances'")).rows[0].value; assert.ok(!JSON.stringify(ciphertext).includes('fixture-private-config'));
  });
  await suite.test('defaults validation keyword lists and ordered original builtin hooks actually run', async () => {
   const items = [instance('redact', 'request-redact', { categories: ['email'], replacement: '[MASKED]', replies: true }), instance('filter', 'request-filter', { keywords: 'BLOCKED\n内部', replies: true }), instance('reason', 'auto-reasoning', { rules: [{ minTools: 1, effort: 'high' }] })];
   const saved = await request('/api/request_plugin/instances', { method: 'PUT', body: { instances: items } }); assert.equal(saved.status, 200, JSON.stringify(saved.json)); assert.equal(saved.json.data.instances[0].config.finalCheck, 'reject'); assert.equal(saved.json.data.instances[1].config.keywordsCaseSensitive, false);
   const run = await dryrun({ model: 'm', messages: [{ role: 'user', content: 'Email user@example.com' }], tools: [{ type: 'function' }] }, { reply: 'Ask user@example.com' }); assert.equal(run.status, 200); const result = run.json.data; assert.equal(result.failed, null); assert.equal(result.rejected, null); assert.ok(result.body.messages[0].content.includes('[MASKED]')); assert.equal(result.reasoning_effort, 'high'); assert.ok(result.reply.text.includes('***')); assert.ok(!result.reply.text.includes('user@example.com')); assert.ok(!JSON.stringify(result.record).includes('user@example.com')); assert.deepEqual(result.steps.slice(0, 2).map((step) => step.instance), ['redact', 'filter']);
   const rejected = (await dryrun({ model: 'm', messages: [{ role: 'user', content: 'This is blocked text' }] }, { reply: 'not reached' })).json.data; assert.equal(rejected.rejected.code, 'request_filtered'); assert.equal(rejected.reply, null);
   const preserved = (await dryrun({ model: 'm', reasoning_effort: 'low', messages: [{ role: 'user', content: 'safe' }], tools: [{}] })).json.data; assert.equal(preserved.reasoning_effort_before, 'low'); assert.equal(preserved.reasoning_effort, undefined);
   for (const config of [{ misspelled: 'fixture-secret' }, { replies: 'true' }, { rules: [{ pattern: '(', type: 'regex' }] }]) { const bad = await request('/api/request_plugin/instances', { method: 'PUT', body: { instances: [instance('bad', 'request-filter', config)] } }); assert.equal(bad.status, 400); assert.ok(!JSON.stringify(bad.json).includes('fixture-secret')); }
   assert.equal((await request('/api/request_plugin/instances', { method: 'PUT', body: { instances: [instance('duplicate', 'request-filter'), instance('duplicate', 'request-filter')] } })).status, 400);
  });
  await suite.test('group model and bound-channel late ingress scopes match actual saved instances', async () => {
   await request('/api/request_plugin/instances', { method: 'PUT', body: { instances: [instance('scoped', 'request-redact', { categories: ['email'] }, { global: false, groups: ['private'], models: ['m'] })] } });
   const input = { model: 'm', messages: [{ role: 'user', content: 'user@example.com' }] }; assert.equal((await dryrun(input, { group: 'other' })).json.data.steps.length, 0); assert.ok((await dryrun(input, { group: 'private' })).json.data.body.messages[0].content.includes('[REDACTED]'));
   assert.equal((await dryrun(input, { model: 'different', group: 'private' })).json.data.steps.length, 0);
   await request('/api/request_plugin/instances', { method: 'PUT', body: { instances: [instance('bound', 'request-redact', { categories: ['email'] }, { global: false })] } });
   const channel = Number((await database.query("INSERT INTO channels(name,key_ciphertext,base_url,models,payload) VALUES('Scope fixture','fixture','https://api.openai.com',ARRAY['m'],$1::jsonb) RETURNING id", [JSON.stringify({ setting: { request_plugins: ['bound'] } })])).rows[0].id);
   const bound = (await dryrun(input, { channel_id: channel })).json.data; assert.ok(bound.body.messages[0].content.includes('[REDACTED]')); assert.equal(bound.steps.filter((step) => step.stage === 'ingress').length, 1);
   const forbiddenScope = await request('/api/request_plugin/instances', { method: 'PUT', body: { instances: [instance('scope', 'request-filter', {}, { plugin_scope: { models: ['m'], channel_types: [] } })] } }); assert.equal(forbiddenScope.status, 400);
  });
  await suite.test('confirmed and current plugin scopes intersect across metadata updates', async () => {
   const source = (version, models, channelTypes) => `export const meta={apiVersion:1,key:"alice_scope",name:"Scoped",version:"${version}",author:{name:"test"},scope:{models:${JSON.stringify(models)},channelTypes:${JSON.stringify(channelTypes)}}};export function ingress(){return {action:"reject",code:"scope_guard"}}`;
   await request('/api/plugin/task', { method: 'POST', body: { source: source('1.0.0', ['m'], [1]) } });
   const scoped = instance('declared', 'alice_scope', {}, { plugin_scope: { models: ['m'], channel_types: [1] } });
   const saved = await request('/api/request_plugin/instances', { method: 'PUT', body: { instances: [scoped] } }); assert.equal(saved.status, 200); assert.equal(saved.json.data.instances[0].global, false);
   const channel = Number((await database.query("SELECT id FROM channels WHERE name='Scope fixture'")).rows[0].id);
   const body = { model: 'm', messages: [{ role: 'user', content: 'safe' }] };
   assert.equal((await dryrun(body)).json.data.steps.length, 0); assert.equal((await dryrun(body, { channel_id: channel })).json.data.rejected.code, 'scope_guard');
   await request('/api/plugin/task', { method: 'POST', body: { source: source('2.0.0', ['m', 'new'], [1]) } }); await request('/api/plugin/task/alice_scope/activate', { method: 'POST', body: { version: '2.0.0' } });
   assert.equal((await request('/api/request_plugin/instances', { method: 'PUT', body: { instances: [scoped] } })).status, 200);
   assert.equal((await dryrun({ ...body, model: 'new' }, { model: 'new', channel_id: channel })).json.data.steps.length, 0);
   await request('/api/plugin/task', { method: 'POST', body: { source: source('3.0.0', ['m'], [24]) } }); await request('/api/plugin/task/alice_scope/activate', { method: 'POST', body: { version: '3.0.0' } });
   assert.equal((await dryrun(body, { channel_id: channel })).json.data.steps.length, 0);
  });
  await suite.test('untrusted effects fail atomically with safe audit and optional policy', async () => {
   const source = (version, optional = false) => `export const meta={apiVersion:1,key:"alice_effect",name:"Effect",version:"${version}",author:{name:"test"},optional:${optional}};export function outbound(){return {action:"continue",effects:[{type:"json.patch",ops:[{op:"replace",path:"/messages/0/content",value:"must rollback"}]},{type:"header.patch",set:{Authorization:"fixture-secret-header"}}]}}`;
   assert.equal((await request('/api/plugin/task', { method: 'POST', body: { source: source('1.0.0') } })).status, 200);
   const config = instance('', 'alice_effect'); const input = { model: 'm', max_tokens: 1, messages: [{ role: 'user', content: 'original' }] };
   const failed = (await dryrun(input, { instance: config })).json.data; assert.ok(failed.failed); assert.equal(failed.body.messages[0].content, 'original'); assert.deepEqual(failed.headers.set, {}); assert.ok(!JSON.stringify(failed).includes('fixture-secret-header'));
   await request('/api/plugin/task', { method: 'POST', body: { source: source('2.0.0', true) } }); await request('/api/plugin/task/alice_effect/activate', { method: 'POST', body: { version: '2.0.0' } });
   const optional = (await dryrun(input, { instance: config })).json.data; assert.equal(optional.failed, null); assert.equal(optional.body.messages[0].content, 'original'); assert.ok(optional.steps.some((step) => step.action === 'fail'));
   assert.equal((await dryrun(input, { reply: 'x'.repeat(17000) })).status, 400);
  });
 } finally { await app.close(); process.env.DATABASE_URL = source; await pool.query(`DROP SCHEMA "${schema}" CASCADE`); await pool.end(); }
});
