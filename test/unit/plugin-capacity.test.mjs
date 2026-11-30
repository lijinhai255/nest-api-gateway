import assert from 'node:assert/strict';
import test from 'node:test';
import childProcess from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
const root=process.env.PLUGINS_TEST_DIST??'../../dist';
const {PluginEngineService}=await import(`${root}/modules/plugins/runtime/plugin-engine.service.js`);
const source='export const meta={apiVersion:1,key:"capacity",name:"Capacity",version:"1.0.0",author:{name:"fixture"}};';
/** 仅观察真实spawn/close，不mock kill或close；watchdog早拒后旧OS进程仍必须占槽。 */
test('one-shot watchdog rejection retains capacity until actual child close before a reply session starts',async(t)=>{
 const children=[];const spawn=childProcess.spawn;let peak=0;childProcess.spawn=(...args)=>{const unclosed=children.filter(item=>!item.closed).length;peak=Math.max(peak,unclosed+1);const child=spawn(...args);const item={child,closed:false};item.done=new Promise(resolve=>child.once('close',()=>{item.closed=true;resolve();}));children.push(item);return child;};syncBuiltinESMExports();t.mock.timers.enable({apis:['setTimeout']});const engine=new PluginEngineService();let next;
 try{const pending=Array.from({length:4},()=>engine.execute(source+'export function run(){while(true){}}',{hook:'run'}));t.mock.timers.tick(5001);await Promise.allSettled(pending);const unclosed=children.filter(item=>!item.closed).length;assert.equal(unclosed,4);assert.equal(engine.running,unclosed);next=engine.openSession();await assert.rejects(next.execute(source),error=>error.getStatus?.()===503);await next.close();await Promise.all(children.map(item=>item.done));assert.equal(engine.running,0);next=engine.openSession();assert.equal(await next.execute(source+'export function run(){return 42}',{hook:'run'}),42);await next.close();assert.ok(peak<=4);assert.equal(engine.running,0);}
 finally{await next?.close();for(const item of children)if(!item.closed)item.child.kill('SIGKILL');await Promise.all(children.map(item=>item.done));t.mock.timers.reset();childProcess.spawn=spawn;syncBuiltinESMExports();}
});
/** spawn本身同步抛错没有子进程可等，必须立即归还且不能等不存在的close。 */
test('synchronous one-shot spawn failure returns its slot exactly once',async()=>{
 const spawn=childProcess.spawn;const engine=new PluginEngineService();childProcess.spawn=()=>{throw new Error('Synthetic spawn failure');};syncBuiltinESMExports();try{await assert.rejects(engine.execute(source));assert.equal(engine.running,0);}finally{childProcess.spawn=spawn;syncBuiltinESMExports();}assert.equal(await engine.execute(source+'export function run(){return 42}',{hook:'run'}),42);assert.equal(engine.running,0);
});
