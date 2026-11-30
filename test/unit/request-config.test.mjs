import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
const compiledRoot = process.env.PLUGINS_TEST_DIST ?? '../../dist';
const { PluginEngineService } = await import(`${compiledRoot}/modules/plugins/runtime/plugin-engine.service.js`);
const { ConfigValidationService } = await import(`${compiledRoot}/modules/request-processing/config-validation.service.js`);
const { metadata, sourceHash } = await import(`${compiledRoot}/modules/plugins/plugin.validation.js`);
const engine = new PluginEngineService(); const validation = new ConfigValidationService(engine);
/** Schema默认值和插件自校验均真实执行，错误不泄露字段值。 */
test('builtin config defaults and keyword views are validated in the bounded interpreter', async () => {
 const source = await readFile(new URL('../../src/modules/plugins/builtin/request-filter/plugin.js', import.meta.url), 'utf8'); const inspected = await engine.inspect(source); const plugin = { ...inspected, meta: metadata(inspected), key: 'request-filter', source, source_hash: sourceHash(source), version: '1.0.0', layer: 'factory', icon: '' };
 const config = await validation.validate(plugin, { keywords: 'alpha\nbeta\nalpha' }); assert.deepEqual(config.rules, []); assert.equal(config.keywordsCaseSensitive, false); assert.equal(config.replies, false);
 const view = validation.view(plugin, config); assert.deepEqual(view.config.keywords, { count: 2, longest: 5 }); assert.deepEqual(view.keywords.keywords, ['alpha', 'beta']); assert.equal(config.keywords, 'alpha\nbeta\nalpha');
 for (const bad of [{ unexpected: 'fixture-secret' }, { rules: [{ pattern: '(', type: 'regex' }] }, { replies: 'true' }, { rules: [{ pattern: '', type: 'keyword' }] }]) await assert.rejects(validation.validate(plugin, bad), (error) => !error.message.includes('fixture-secret'));
});
/** 显式override返回reasoning.set时，即使值等于客户端，Go结果仍报告该效果。 */
test('explicit same-value reasoning effect is reported in Go dry run result', async () => {
 const { RequestPluginPlan } = await import(`${compiledRoot}/modules/request-processing/request-plan.js`);
 const source = await readFile(new URL('../../src/modules/plugins/builtin/auto-reasoning/plugin.js', import.meta.url), 'utf8'); const inspected = await engine.inspect(source); const plugin = { ...inspected, meta: metadata(inspected), key: 'auto-reasoning', version: '1.0.0', source, source_hash: sourceHash(source), layer: 'factory', icon: '' };
 const config = await validation.validate(plugin, { defaultEffort: 'high', overrideClient: true }); const instance = { id: 'reason', name: 'reason', plugin: plugin.key, enabled: true, global: true, groups: [], models: [], config };
 const plan = new RequestPluginPlan([{ instance, plugin }], { format: 'openai', model: 'm', body: { model: 'm', reasoning_effort: 'high', messages: [] } }, engine, validation);
 const result = await plan.run('request'); assert.equal(result.reasoning_effort_before, 'high'); assert.equal(result.reasoning_effort, 'high');
});
/** 回复过滤的计数必须真实出现在Go步骤/记录；没有category时不得编造类别。 */
test('reply filter reports real findings and omits unknown categories', async () => {
 const { RequestPluginPlan } = await import(`${compiledRoot}/modules/request-processing/request-plan.js`);
 const source = await readFile(new URL('../../src/modules/plugins/builtin/request-filter/plugin.js', import.meta.url), 'utf8'); const inspected = await engine.inspect(source); const plugin = { ...inspected, meta: metadata(inspected), key: 'request-filter', version: '1.0.0', source, source_hash: sourceHash(source), layer: 'factory', icon: '' };
 const config = await validation.validate(plugin, { keywords: 'BLOCKED', replies: true }); const instance = { id: 'filter', name: 'filter', plugin: plugin.key, enabled: true, global: true, groups: [], models: [], config };
 const plan = new RequestPluginPlan([{ instance, plugin }], { format: 'openai', model: 'm', body: { model: 'm', messages: [{ role: 'user', content: 'safe' }] } }, engine, validation);
 await plan.run('ingress'); const reply = await plan.reply('a blocked answer'); assert.equal(reply.stopped.code, 'request_filtered'); assert.deepEqual(plan.result().steps.at(-1).findings, [{ rule: 'keywords', count: 1 }]); assert.deepEqual(plan.result().record.at(-1).findings, [{ count: 1 }]);
});
