import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
// compiledRoot只指向隔离输出，不继承数据库/生产令牌。
const compiledRoot = process.env.PLUGINS_TEST_DIST ?? '../../dist';
const { PluginEngineService } = await import(`${compiledRoot}/modules/plugins/runtime/plugin-engine.service.js`);
const engine = new PluginEngineService();
const builtin = (key) => readFile(new URL(`../../src/modules/plugins/builtin/${key}/plugin.js`, import.meta.url), 'utf8');
const custom = 'export const meta={apiVersion:1,key:"fixture",name:"Fixture",version:"1.0.0",author:{name:"test"}};';
/** 原始Go源码真实执行，不能用预置返回值替代hook。 */
test('original Go builtins execute filter redaction and reasoning in QuickJS', async () => {
 const filter = await builtin('request-filter'); const inspected = await engine.inspect(filter); assert.equal(inspected.meta.key, 'request-filter'); assert.ok(inspected.hooks.includes('ingress'));
 const rejected = await engine.execute(filter, { hook: 'ingress', args: [{ format: 'openai', config: { rules: [{ pattern: 'classified', type: 'keyword' }] } }, { body: { messages: [{ role: 'user', content: 'classified document' }] } }] }); assert.equal(rejected.action, 'reject'); assert.equal(rejected.code, 'request_filtered');
 const redaction = await engine.execute(await builtin('request-redact'), { hook: 'ingress', args: [{ format: 'openai', config: { categories: ['email'], replacement: '[REDACTED]' } }, { body: { messages: [{ role: 'user', content: 'Contact user@example.com' }] } }] }); assert.ok(JSON.stringify(redaction).includes('[REDACTED]')); assert.ok(!JSON.stringify(redaction).includes('user@example.com'));
 const effort = await engine.execute(await builtin('auto-reasoning'), { hook: 'request', args: [{ config: { rules: [{ minTools: 1, effort: 'high' }] } }, { summary: { toolCount: 1 } }] }); assert.deepEqual(effort.effects, [{ type: 'reasoning.set', effort: 'high', override: false }]);
});
/** 恶意代码只能接触QuickJS内部值；Node全局、环境和import均不可用。 */
test('isolated plugins cannot access Node environment files or imports', async () => {
 const source = custom + 'export function inspect(){return {process:typeof process,require:typeof require,fetch:typeof fetch,Buffer:typeof Buffer}}';
 assert.deepEqual(await engine.execute(source, { hook: 'inspect' }), { process: 'undefined', require: 'undefined', fetch: 'undefined', Buffer: 'undefined' });
 await assert.rejects(engine.inspect('import fs from "node:fs";'+custom), /isolated runtime/iu);
 await assert.rejects(engine.execute(custom+'export function run(){return utils.fetch({url:"http://127.0.0.1"})}', { hook: 'run' }), /isolated runtime/iu);
});
/** CPU、内存和输出超限必须失败，随后执行器仍可正常使用。 */
test('infinite loops memory exhaustion and oversized output are bounded', async () => {
 const before = Date.now(); await assert.rejects(engine.execute(custom+'export function run(){while(true){}}', { hook: 'run' })); assert.ok(Date.now() - before < 6000);
 await assert.rejects(engine.execute(custom+'export function run(){return "x".repeat(100000000)}', { hook: 'run' }));
 await assert.rejects(engine.execute(custom+'export function run(){return "x".repeat(5000000)}', { hook: 'run' }));
 assert.equal(await engine.execute(custom+'export function run(){return 42}', { hook: 'run' }), 42);
});
/** Go v1明确禁止字符串编译，不能仅因解释器隔离就允许eval/Function改变契约。 */
test('Go v1 dynamic eval and Function compilation are unavailable', async () => {
 await assert.rejects(engine.execute(custom+'export function run(){return eval("1+1")}', { hook: 'run' }));
 await assert.rejects(engine.execute(custom+'export function run(){return Function("return 2")()}', { hook: 'run' }));
 await assert.rejects(engine.execute(custom+'export function run(){return (()=>{}).constructor("return 2")()}', { hook: 'run' }));
});
/** v1 hook必须同步返回JSON，Promise不能被错误序列化成成功的空对象。 */
test('asynchronous hook promises never become empty successful results', async () => {
 await assert.rejects(engine.execute(custom+'export async function run(){return 42}', { hook: 'run' }));
});
