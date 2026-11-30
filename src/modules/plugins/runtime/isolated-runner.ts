import { getQuickJS } from 'quickjs-emscripten';
import { isolatedHelpers } from './host-helpers.js';

/** RunnerInput由父进程构造；插件源码不能改变子进程的模块或环境。 */
interface RunnerInput {
 /** source是受大小限制的ES模块源码。 */ source: string;
 /** hook省略时仅编译并读取meta/hooks。 */ hook?: string;
 /** member允许调用native/protocols导出对象中的显式成员。 */ member?: string;
 /** args是JSON实参，不包含宿主对象。 */ args?: unknown[];
 /** keywords是大词表的隔离工具数据，不暴露宿主引用。 */ keywords?: Record<string, string[]>;
}

/**
 * 在有CPU/堆/栈界限的新QuickJS运行时里编译或执行一次；无Node桥和模块加载器。
 * @param input 父进程通过stdin传入的JSON。
 * @returns 可序列化JSON结果；失败只给分类，不回显插件/配置/密钥。
 */
async function execute(input: RunnerInput): Promise<unknown> {
 const engine = await getQuickJS();
 const runtime = engine.newRuntime(); runtime.setMemoryLimit(32 * 1024 * 1024); runtime.setMaxStackSize(256 * 1024);
 const deadline = Date.now() + 500; runtime.setInterruptHandler(() => Date.now() > deadline);
 const context = runtime.newContext();
 try {
  context.unwrapResult(context.evalCode(isolatedHelpers)).dispose();
  const namespace = context.unwrapResult(context.evalCode(input.source, 'plugin.js', { type: 'module' }));
  try {
   // module只存在解释器堆内；没有将任何Node函数/Buffer/process交给插件。
   context.setProp(context.global, '__pluginModule', namespace);
   const state = context.unwrapResult(context.evalCode(`__hostState.keywords = ${JSON.stringify(input.keywords ?? {})};`)); state.dispose();
   if (!input.hook) {
    const inspection = context.unwrapResult(context.evalCode(`JSON.stringify({meta:__pluginModule.meta,hooks:Object.keys(__pluginModule).filter(key => typeof __pluginModule[key] === 'function'),members:Object.fromEntries(Object.keys(__pluginModule).filter(key => __pluginModule[key] && typeof __pluginModule[key] === 'object' && key !== 'meta').map(key => [key,Object.keys(__pluginModule[key]).filter(member => typeof __pluginModule[key][member] === 'function')]))})`));
    try { return JSON.parse(context.getString(inspection)); } finally { inspection.dispose(); }
   }
   // hook/member只作为JSON字符串常量索引，不能拼接出任意宿主代码。
   const access = input.member ? `__pluginModule[${JSON.stringify(input.hook)}][${JSON.stringify(input.member)}]` : `__pluginModule[${JSON.stringify(input.hook)}]`;
   const result = context.unwrapResult(context.evalCode(`(() => { const value = (${access})(...${JSON.stringify(input.args ?? [])}); if (value && (typeof value === 'object' || typeof value === 'function') && typeof value.then === 'function') throw new TypeError('Async hook results are unavailable'); return JSON.stringify({value}); })()`));
   try { return JSON.parse(context.getString(result)).value ?? null; } finally { result.dispose(); }
  } finally { namespace.dispose(); }
 } finally { context.dispose(); runtime.dispose(); }
}

// chunks/bytes限定stdin，父进程另设总期限和输出上限，防止解释器损坏造成主进程阻塞。
const chunks: Buffer[] = []; let bytes = 0;
try {
 for await (const chunk of process.stdin) { bytes += chunk.length; if (bytes > 12 * 1024 * 1024) throw new Error('Input limit'); chunks.push(chunk); }
 const input = JSON.parse(Buffer.concat(chunks).toString('utf8')) as RunnerInput;
 const value = await execute(input); const output = JSON.stringify({ ok: true, value });
 if (Buffer.byteLength(output) > 4 * 1024 * 1024) throw new Error('Output limit');
 process.stdout.write(output);
} catch { process.stdout.write(JSON.stringify({ ok: false, code: 'PLUGIN_EXECUTION_FAILED' })); process.exitCode = 1; }
