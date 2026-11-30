import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
const compiledRoot = process.env.PLUGINS_TEST_DIST ?? '../../dist';
const { PluginEngineService } = await import(`${compiledRoot}/modules/plugins/runtime/plugin-engine.service.js`);
const { PluginRegistryService } = await import(`${compiledRoot}/modules/plugins/plugin-registry.service.js`);
const { metadata, sourceHash } = await import(`${compiledRoot}/modules/plugins/plugin.validation.js`);
/** disabled override必须在绑定和执行上回退到实际工厂，管理列表仍显示两层元数据。 */
test('disabled override binding and execution use the enabled factory metadata and source', async () => {
 const engine = new PluginEngineService(); const source = await readFile(new URL('../../src/modules/plugins/builtin/request-filter/plugin.js', import.meta.url), 'utf8'); const inspection = await engine.inspect(source); const meta = metadata(inspection);
 const overrideSource = 'export const meta={apiVersion:1,key:"request-filter",name:"Disabled different name",version:"9.0.0",author:{name:"fixture"},models:["disabled-model"],configSchema:{type:"object",properties:{wrong:{type:"boolean"}}}};export function request(){return {action:"continue"}}';
 const overrideInspection = await engine.inspect(overrideSource); const overrideMeta = metadata(overrideInspection); const row = { id: 1, key: 'request-filter', version: '9.0.0', source: overrideSource, source_hash: sourceHash(overrideSource), meta: overrideMeta, hooks: overrideInspection.hooks, icon: '', enabled: false, active: true, created_at: 100, remark: '' };
 const database = { query: async (sql) => ({ rows: sql.includes('FROM task_plugins') ? [row] : [], rowCount: 0 }) };
 const registry = new PluginRegistryService(database, {}, engine); registry.factories.set('request-filter', { ...inspection, meta, key: 'request-filter', version: '1.0.0', source, source_hash: sourceHash(source), icon: '', layer: 'factory' });
 const management = (await registry.list())[0]; assert.equal(management.meta.name, 'Disabled different name'); assert.equal(management.runtime_status, 'disabled_fallback');
 const option = (await registry.bindOptions())[0]; assert.equal(option.name, 'Request filter'); assert.equal(option.models, null); assert.ok(option.configSchema.properties.keywords); assert.ok(option.transform_hooks.includes('ingress')); assert.ok(!option.transform_hooks.includes('request'));
 const effective = await registry.effective('request-filter'); assert.equal(effective.source, source);
 const result = await engine.execute(effective.source, { hook: 'ingress', args: [{ format: 'openai', config: { rules: [{ pattern: 'blocked', type: 'keyword' }] } }, { body: { messages: [{ role: 'user', content: 'blocked' }] } }] }); assert.equal(result.action, 'reject');
});
