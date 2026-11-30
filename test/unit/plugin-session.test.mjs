import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
const root=process.env.PLUGINS_TEST_DIST??'../../dist';
const {PluginEngineService}=await import(`${root}/modules/plugins/runtime/plugin-engine.service.js`);
const source='export const meta={apiVersion:1,key:"session",name:"Fixture",version:"1.0.0",author:{name:"test"}};';
/** 多次RPC共享真实进程但不能共享插件全局，隔离上下文仍禁止宿主权限与异步。 */
test('reply IPC reuses its child while creating fresh isolated contexts for every call',async()=>{
 const engine=new PluginEngineService();assert.equal(typeof engine.openSession,'function');const session=engine.openSession();try{let pid;for(let i=0;i<12;i++){assert.equal(await session.execute(source+'let count=0;export function run(){return ++count}',{hook:'run'}),1);pid??=session.child.pid;assert.equal(session.child.pid,pid);}assert.deepEqual(await session.execute(source+'export function run(){return [typeof process,typeof require,typeof fetch,typeof Buffer]}',{hook:'run'}),['undefined','undefined','undefined','undefined']);for(const code of ['eval("2")','Function("return 2")()','(()=>{}).constructor("return 2")()'])await assert.rejects(session.execute(source+`export function run(){return ${code}}`,{hook:'run'}));assert.equal(await session.execute(source+'export function run(){return 42}',{hook:'run'}),42);}finally{await session.close();}await assert.rejects(session.execute(source));
});
/** 解释器CPU/堆/输出上限独立于进程复用，失败不能把旧context保留给下一调用。 */
test('reply IPC bounds each CPU heap and output and recovers in a new context',async()=>{
 const engine=new PluginEngineService();assert.equal(typeof engine.openSession,'function');const session=engine.openSession();try{const before=Date.now();await assert.rejects(session.execute(source+'export function run(){while(true){}}',{hook:'run'}));assert.ok(Date.now()-before<6000);await assert.rejects(session.execute(source+'export function run(){return "x".repeat(100000000)}',{hook:'run'}));await assert.rejects(session.execute(source+'export function run(){return "x".repeat(5000000)}',{hook:'run'}));await assert.rejects(session.execute(source+'export async function run(){return 42}',{hook:'run'}));await assert.rejects(session.execute('import fs from "node:fs";'+source));assert.equal(await session.execute(source+'export function run(){return 7}',{hook:'run'}),7);}finally{await session.close();}
});
/** 四个持久回复与旧一次性执行共享同一个容量；取消即终止待读并归还槽。 */
test('reply IPC shares the four child limit and cancellation releases a live slot',async()=>{
 const engine=new PluginEngineService();assert.equal(typeof engine.openSession,'function');const controllers=Array.from({length:4},()=>new AbortController());const sessions=controllers.map(controller=>engine.openSession(controller.signal));try{await Promise.all(sessions.map(session=>session.execute(source)));assert.equal(engine.running,4);await assert.rejects(engine.execute(source),error=>error.getStatus?.()===503);const extra=engine.openSession();await assert.rejects(extra.execute(source),error=>error.getStatus?.()===503);await extra.close();const pending=sessions[0].execute(source+'export function run(){while(true){}}',{hook:'run'});controllers[0].abort();await assert.rejects(pending);await sessions[0].close();assert.equal(engine.running,3);assert.equal(await engine.execute(source+'export function run(){return 8}',{hook:'run'}),8);}finally{await Promise.all(sessions.map(session=>session.close()));}assert.equal(engine.running,0);
});
/** OS强制退出与父进程watchdog必须exactly-once拒绝等待者及释放容量。 */
test('reply IPC process exit and RPC timeout cannot leak capacity',async(t)=>{
 const engine=new PluginEngineService();assert.equal(typeof engine.openSession,'function');const session=engine.openSession();await session.execute(source);const pending=session.execute(source+'export function run(){while(true){}}',{hook:'run'});session.child.kill('SIGKILL');await assert.rejects(pending);await session.close();assert.equal(engine.running,0);
 t.mock.timers.enable({apis:['setTimeout']});const waiting=engine.openSession();await waiting.execute(source);try{const blocked=waiting.execute(source+'export function run(){while(true){}}',{hook:'run'});t.mock.timers.tick(5001);await assert.rejects(blocked,/time limit/iu);await waiting.close();assert.equal(engine.running,0);}finally{t.mock.timers.reset();await waiting.close();}
});
/** 总生命周期有硬60s上限，即使当前没有RPC也不得永久占据四槽。 */
test('reply IPC total sixty second lifetime closes idle sessions',async(t)=>{
 const engine=new PluginEngineService();assert.equal(typeof engine.openSession,'function');t.mock.timers.enable({apis:['setTimeout']});const session=engine.openSession();try{await session.execute(source);t.mock.timers.tick(60001);await session.close();assert.equal(engine.running,0);await assert.rejects(session.execute(source));}finally{t.mock.timers.reset();await session.close();}
});
/** 实际子进程拒绝非协议RPC；插件不能输出自己的协议行，父进程不接受多余结果。 */
test('isolated reply runner rejects malformed IPC without hanging',async()=>{
 const script=new URL(`${root}/modules/plugins/runtime/isolated-session-runner.js`,import.meta.url);const child=spawn(process.execPath,[script.pathname],{env:{LANG:'C.UTF-8'},stdio:['pipe','pipe','pipe']});const chunks=[];child.stdout.on('data',chunk=>chunks.push(chunk));child.stdin.on('error',()=>undefined);const done=new Promise(resolve=>child.on('close',code=>resolve(code)));child.stdin.end('{"id":1,"input":null}\n');assert.notEqual(await done,0);assert.match(Buffer.concat(chunks).toString(),/PLUGIN_PROTOCOL_FAILED/u);
});
/** 实际IPC收到另一序号结果时必须关闭，不得把串线结果当成本次策略通过。 */
test('unexpected real IPC response identity closes session and releases pending capacity',async()=>{
 const engine=new PluginEngineService();const session=engine.openSession();await session.execute(source);session.child.stdin.write(JSON.stringify({id:999,input:{source}})+'\n');const pending=session.execute(source+'export function run(){while(true){}}',{hook:'run'});await assert.rejects(pending,/protocol/iu);await session.close();assert.equal(engine.running,0);
});
