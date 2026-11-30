import 'reflect-metadata';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
const root=process.env.RELAY_PLUGIN_DIST??'../../dist';
const {PluginEngineService}=await import(`${root}/modules/plugins/runtime/plugin-engine.service.js`);
const {ConfigValidationService}=await import(`${root}/modules/request-processing/config-validation.service.js`);
let RequestReplySession;try{({RequestReplySession}=await import(`${root}/modules/request-processing/reply-session.js`));}catch(error){if(error.code!=='ERR_MODULE_NOT_FOUND')throw error;}
/** 每个target使用原始模块真实清单/关键词视图，不以伪造hook结果替代执行。 */
async function target(key,config,source){const engine=new PluginEngineService();source??=await readFile(new URL(`../../src/modules/plugins/builtin/${key}/plugin.js`,import.meta.url),'utf8');const inspection=await engine.inspect(source);const plugin={...inspection,source,key,version:'1.0.0',source_hash:'fixture',layer:'override'};const instance={id:key,name:key,plugin:key,enabled:true,global:true,groups:[],models:[],config};const view=new ConfigValidationService(engine).view(plugin,config);return{instance,plugin,context:{stage:'reply',format:'openai',model:'fixture',config:view.config},keywords:view.keywords};}
/** 原始脱敏器跨两个片段/多次hook也不得泄露邮箱，final必须释放全部held文本。 */
test('real redaction holds split email and releases only masked text at final',async()=>{
 assert.equal(typeof RequestReplySession,'function');const session=new RequestReplySession([await target('request-redact',{categories:['email'],replies:true})],new PluginEngineService());assert.deepEqual((await session.push([{index:0,text:'hello user@',final:false}],true)).outputs,[]);assert.deepEqual((await session.push([{index:0,text:'example.com bye',final:false}],true)).outputs,[]);const final=await session.push([{index:0,text:'',final:true}],true);assert.equal(final.outputs.map(o=>o.text).join(''),'hello *** bye');assert.equal(final.stopped,null);assert.equal(session.finish().record[0].masked,1);
});
/** 真流式应在EOF前释放安全前缀，并中止随后跨片段形成的敏感词。 */
test('real reply filter releases safe prefixes but stops a keyword split across calls',async()=>{
 assert.equal(typeof RequestReplySession,'function');const session=new RequestReplySession([await target('request-filter',{rules:[{pattern:'forbidden',type:'keyword'}],replies:true})],new PluginEngineService());const first=await session.push([{index:0,text:'safe '.repeat(20)+'forb',final:false}],true);assert.ok(first.outputs[0].text.length>0);assert.ok(!first.outputs[0].text.includes('forb'));const stopped=await session.push([{index:0,text:'idden'+'!'.repeat(32),final:false}],true);assert.equal(stopped.stopped.code,'request_filtered');assert.deepEqual(stopped.outputs,[]);assert.equal(session.finish().steps[0].action,'stop');
});
/** 下一个实例只读取前一实例已遮盖的文本；nonstream每实例一次接收所有choice。 */
test('reply instances form a masking pipeline across all final choices',async()=>{
 assert.equal(typeof RequestReplySession,'function');const session=new RequestReplySession([await target('request-redact',{categories:['email'],replies:true}),await target('request-filter',{rules:[{pattern:'example.com',type:'keyword'}],replies:true})],new PluginEngineService());const result=await session.push([{index:0,text:'a@example.com',final:true},{index:1,text:'b@example.com',final:true}],false);assert.equal(result.stopped,null);assert.deepEqual(result.outputs.map(o=>o.text),['***','***']);assert.equal(session.finish().steps.length,2);
});
/** UTF16 hold切点不能拆散代理对，mask的半代理区间向外取整后只输出***。 */
test('reply hold and masks never emit half a surrogate pair',async()=>{
 assert.equal(typeof RequestReplySession,'function');const source='export const meta={apiVersion:1,key:"surrogate",name:"Surrogate",version:"1.0.0",author:{name:"fixture"}};export function reply(){return {action:"continue",hold:1};}';const session=new RequestReplySession([await target('surrogate',{},source)],new PluginEngineService());const first=await session.push([{index:0,text:'ab😀',final:false}],true);assert.equal(first.outputs[0].text,'ab');const final=await session.push([{index:0,text:'',final:true}],true);assert.equal(final.outputs[0].text,'😀');
 const masks=source.replace('hold:1','mask:[{index:0,start:1,end:2}]');const masked=new RequestReplySession([await target('surrogate',{},masks)],new PluginEngineService());assert.equal((await masked.push([{index:0,text:'😀!',final:true}],false)).outputs[0].text,'***!');
});
/** 非法mask是必需hook失败；optional只回滚当前实例并明确审计，不让半个效果泄漏。 */
test('invalid reply results fail closed or explicitly skip an optional instance',async()=>{
 assert.equal(typeof RequestReplySession,'function');const source='export const meta={apiVersion:1,key:"invalid-mask",name:"Invalid",version:"1.0.0",author:{name:"fixture"}};export function reply(){return {action:"continue",mask:[{index:0,start:0,end:99999}]};}';const required=new RequestReplySession([await target('invalid-mask',{},source)],new PluginEngineService());const failed=await required.push([{index:0,text:'private',final:true}],false);assert.ok(failed.failed);assert.deepEqual(failed.outputs,[]);const optional=new RequestReplySession([await target('invalid-mask',{},source.replace('apiVersion:1','apiVersion:1,optional:true'))],new PluginEngineService());assert.equal((await optional.push([{index:0,text:'prefix',final:false}],true)).outputs[0].text,'prefix');assert.equal((await optional.push([{index:0,text:'suffix',final:true}],true)).outputs[0].text,'suffix');assert.equal(optional.finish().steps[0].action,'fail');
});
/** 输出数量/结束状态跟随整个回答，而非只约束当前小批次。 */
test('reply protocol bounds all output indexes and forbids text after an output ends',async()=>{
 const session=new RequestReplySession([],new PluginEngineService());for(let index=0;index<64;index++)assert.equal((await session.push([{index,text:'x',final:true}],true)).failed,null);assert.ok((await session.push([{index:64,text:'x',final:true}],true)).failed);
 const ended=new RequestReplySession([],new PluginEngineService());await ended.push([{index:0,text:'done',final:true}],true);assert.ok((await ended.push([{index:0,text:'late',final:false}],true)).failed);
});
/** 无文本角色帧不调用JS；业务metadata到达时可强制处理尚不足32单位的新文本。 */
test('reply calls start with actual text and expose safe fed held and flush state',async()=>{
 const item=await target('request-redact',{categories:['email'],replies:true});const engine=new PluginEngineService();let calls=0;const session=new RequestReplySession([item],{execute:async(...args)=>{calls++;return engine.execute(...args);}});await session.push([{index:0,text:'',final:false}],true);assert.equal(calls,0);await session.push([{index:0,text:'hello',final:false}],true);assert.equal(session.fedCount(0),5);assert.equal(session.hasHeld(0),true);await session.push([{index:0,text:' world',final:false}],true);assert.equal(session.fedCount(0),5);await session.flush();assert.equal(session.fedCount(0),11);
});
/** Go pass只有action，不允许带掩码/计数等隐藏效果，日志动作仍为continue。 */
test('reply pass is strict and its aggregate action remains continue',async()=>{
 const source='export const meta={apiVersion:1,key:"pass",name:"Pass",version:"1.0.0",author:{name:"fixture"}};export function reply(){return {action:"pass"};}';const session=new RequestReplySession([await target('pass',{},source)],new PluginEngineService());await session.push([{index:0,text:'ok',final:true}],false);assert.equal(session.finish().steps[0].action,'continue');const invalid=new RequestReplySession([await target('pass',{},source.replace('action:"pass"','action:"pass",findings:[]'))],new PluginEngineService());assert.ok((await invalid.push([{index:0,text:'ok',final:true}],false)).failed);
});
