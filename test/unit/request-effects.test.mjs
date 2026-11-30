import assert from 'node:assert/strict';
import test from 'node:test';
const compiledRoot = process.env.PLUGINS_TEST_DIST ?? '../../dist';
const { applyEffects } = await import(`${compiledRoot}/modules/request-processing/request-effects.js`);
/** 构造已有已预留预算的请求体，所有失败不得部分提交效果。 */
const state = () => ({ body: { model: 'm', stream: false, max_tokens: 12, messages: [{ role: 'user', content: 'old' }] }, headers: { set: {}, remove: [] }, effort: '', record: {} });
test('RFC6902 operations apply atomically without prototype or pricing mutation', () => {
 const before = state(); const result = applyEffects('ingress', before, [{ type: 'json.patch', ops: [{ op: 'replace', path: '/messages/0/content', value: 'safe' }, { op: 'add', path: '/messages/-', value: { role: 'user', content: 'next' } }, { op: 'copy', from: '/messages/0/content', path: '/metadata' }, { op: 'test', path: '/metadata', value: 'safe' }] }], ''); assert.equal(result.body.metadata, 'safe'); assert.equal(result.body.messages.length, 2); assert.equal(before.body.messages[0].content, 'old');
 for (const path of ['/model', '/stream']) assert.throws(() => applyEffects('ingress', before, [{ type: 'json.patch', ops: [{ op: 'replace', path, value: 'bad' }] }], ''));
 for (const path of ['/model', '/max_tokens']) assert.throws(() => applyEffects('outbound', before, [{ type: 'json.patch', ops: [{ op: 'replace', path, value: 99 }] }], ''));
 for (const path of ['/__proto__/polluted', '/messages/constructor/prototype/x']) assert.throws(() => applyEffects('ingress', before, [{ type: 'json.patch', ops: [{ op: 'add', path, value: true }] }], ''));
 assert.equal({}.polluted, undefined); assert.deepEqual(before, state());
});
test('stage and authentication header guards reject unsafe or partially valid effects', () => {
 const before = state(); for (const name of ['Authorization', 'Cookie', 'X-Api-Key', 'X-Goog-Api-Key', 'Host', 'X-Auth-Session']) assert.throws(() => applyEffects('outbound', before, [{ type: 'header.patch', set: { [name]: 'secret' } }], ''));
 assert.throws(() => applyEffects('egress', before, [{ type: 'json.patch', ops: [] }], '')); assert.throws(() => applyEffects('ingress', before, [{ type: 'reasoning.set', effort: 'high' }], ''));
 const result = applyEffects('outbound', before, [{ type: 'header.patch', set: { 'X-Request-Source': 'fixture' } }], ''); assert.deepEqual(result.headers.set, { 'X-Request-Source': 'fixture' }); assert.ok(!JSON.stringify(result.record).includes('fixture'));
 const kept = applyEffects('request', before, [{ type: 'reasoning.set', effort: 'high' }], 'low'); assert.equal(kept.effort, ''); const replaced = applyEffects('request', before, [{ type: 'reasoning.set', effort: 'high', override: true }], 'low'); assert.equal(replaced.effort, 'high');
});
/** 范围匹配必须保留真实名称内的@，同时剥离连续尾部的任意合法modifier语法。 */
test('Go model modifier scope matching preserves opaque at-sign names', async () => {
 const { modifierBase } = await import(`${compiledRoot}/modules/request-processing/model-modifiers.js`);
 for (const [model, expected] of [['m@effort:high', 'm'], ['m@temperature:0.2@effort:low', 'm'], ['real@opaque', 'real@opaque'], ['real@opaque@unknown:1', 'real@opaque'], ['@effort:high', '@effort:high'], ['real@bad key:1', 'real@bad key:1'], ['real@unknown:', 'real']]) assert.equal(modifierBase(model), expected);
});
/** 无实例计划仍须走真实作用域代码，不能因空配置在HTTP dryrun抛500。 */
test('empty request plan handles model scope and trusted modifier effort without side effects', async () => {
 const { RequestPluginPlan } = await import(`${compiledRoot}/modules/request-processing/request-plan.js`);
 const input = { format: 'openai', model: 'm@effort:high', modifierEffort: 'high', body: { model: 'm@effort:high', messages: [] } };
 const plan = new RequestPluginPlan([], input, {}, {}); const result = await plan.run('ingress'); assert.deepEqual(result.steps, []); assert.equal(result.failed, null); assert.equal(result.reasoning_effort_before, 'high'); assert.deepEqual(result.body, input.body);
 await assert.rejects(plan.run('unknown'));
});
