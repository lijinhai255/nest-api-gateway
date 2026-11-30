import 'reflect-metadata';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createServer } from 'node:http';
import { fixture, ResponseBoundary } from './relay-test-fixture.mjs';
const root=process.env.RELAY_PLUGIN_DIST??'../../dist';
const {PluginEngineService}=await import(`${root}/modules/plugins/runtime/plugin-engine.service.js`);
const {ConfigValidationService}=await import(`${root}/modules/request-processing/config-validation.service.js`);
const {RequestReplySession}=await import(`${root}/modules/request-processing/reply-session.js`);
const {OpenAIReplyStream}=await import(`${root}/modules/relay/reply-adapter.js`);
const {ProviderService}=await import(`${root}/modules/providers/provider.service.js`);
/** 真实原始Go回复hook，测试不联网、不编造预置过滤结果。 */
async function session(key,config){const engine=new PluginEngineService();const source=await readFile(new URL(`../../src/modules/plugins/builtin/${key}/plugin.js`,import.meta.url),'utf8');const plugin={...await engine.inspect(source),source,key,version:'1.0.0',source_hash:'fixture',layer:'factory'};const view=new ConfigValidationService(engine).view(plugin,config);return new RequestReplySession([{instance:{id:key,name:key,plugin:key,enabled:true,global:true,groups:[],models:[],config},plugin,context:{format:'openai',stage:'reply',config:view.config},keywords:view.keywords}],engine);}
const frame=content=>({id:'reply',object:'chat.completion.chunk',model:'fixture',choices:[{index:0,delta:{content},finish_reason:null}]});
const raw=event=>'data: '+JSON.stringify(event);
/** 安全前缀必须先流出；跨帧邮箱永远不能通过客户端拼接还原。 */
test('SSE reply hold masks across frames while emitting safe prefixes before EOF',async()=>{
 assert.equal(typeof OpenAIReplyStream,'function');const adapter=new OpenAIReplyStream(await session('request-redact',{categories:['email'],replies:true}));const first=frame('safe '.repeat(40)+'user@');const early=await adapter.frame(raw(first),first);assert.ok(early.length>0);assert.ok(!early.join('').includes('user@'));assert.deepEqual(await adapter.frame(': heartbeat'),[': heartbeat\n\n']);const second=frame('example.com end');const rest=await adapter.frame(raw(second),second);const usage={choices:[],usage:{prompt_tokens:20,completion_tokens:5}};const metadata=await adapter.frame(raw(usage),usage);const final=await adapter.finalize();const emitted=[...early,...rest,...metadata,...final].join('');assert.ok(!emitted.includes('user@example.com'));const data=emitted.split('\n\n').filter(Boolean).map(line=>JSON.parse(line.slice(6)));const text=data.flatMap(event=>event.choices??[]).map(choice=>choice.delta?.content??'').join('');assert.equal(text,'safe '.repeat(40)+'*** end');assert.equal(data.at(-1).usage.completion_tokens,5);
});
/** metadata保持原顺序且不能先于held尾部；推理/tool字段不被改写或扫描。 */
test('SSE nontext events wait behind held text and preserve nontext values',async()=>{
 assert.equal(typeof OpenAIReplyStream,'function');const adapter=new OpenAIReplyStream(await session('request-redact',{categories:['email'],replies:true}));const content=frame('user@example.com');await adapter.frame(raw(content),content);const reasoning={choices:[{index:0,delta:{reasoning_content:'untouched@example.com'},finish_reason:null}]};assert.deepEqual(await adapter.frame(raw(reasoning),reasoning),[]);const final=await adapter.finalize();const events=final.join('').split('\n\n').filter(Boolean).map(line=>JSON.parse(line.slice(6)));assert.equal(events[0].choices[0].delta.content,'***');assert.equal(events[1].choices[0].delta.reasoning_content,'untouched@example.com');
});
/** 中途命中先abort再报策略错误，不允许继续把待检查原文当普通事件发出。 */
test('SSE policy stop aborts the upstream before throwing and emits no sensitive frame',async()=>{
 assert.equal(typeof OpenAIReplyStream,'function');let aborted=false;const adapter=new OpenAIReplyStream(await session('request-filter',{rules:[{pattern:'forbidden',type:'keyword'}],replies:true}),()=>{aborted=true;});const first=frame('safe '.repeat(20)+'forb');await adapter.frame(raw(first),first);const second=frame('idden'+'!'.repeat(32));await assert.rejects(adapter.frame(raw(second),second),error=>error.code==='response_rejected'&&aborted);assert.ok(aborted);
});
/** 无reply实例应完全透传原帧，不执行JS或伪装重新分块。 */
test('SSE without configured reply hooks preserves the original frame',async()=>{
 assert.equal(typeof OpenAIReplyStream,'function');const adapter=new OpenAIReplyStream(new RequestReplySession([],{execute:async()=>{throw new Error('No JS');}}));const event=frame('unchanged');assert.deepEqual(await adapter.frame(raw(event),event),[raw(event)+'\n\n']);assert.deepEqual(await adapter.finalize(),[]);
});
/** Go pass且无mask时后续帧原样通过，不能向空finish delta插入多余content字段。 */
test('SSE passed reply hooks preserve content and empty finish frames exactly',async()=>{
 const adapter=new OpenAIReplyStream(await session('request-filter',{rules:[],replies:false}));const first=frame('unchanged');assert.deepEqual(await adapter.frame(raw(first),first),[raw(first)+'\n\n']);const finish={id:'reply',choices:[{index:0,delta:{},finish_reason:'stop'}]};assert.deepEqual(await adapter.frame(raw(finish),finish),[raw(finish)+'\n\n']);
});
/** 无需真实厂商，原始插件在真实Relay网络读取及金融边界中运行。 */
async function relayEntry(key,config,source){const engine=new PluginEngineService();source??=await readFile(new URL(`../../src/modules/plugins/builtin/${key}/plugin.js`,import.meta.url),'utf8');return{instance:{id:key,name:key,plugin:key,enabled:true,global:true,groups:[],models:[],config},plugin:{...await engine.inspect(source),source,key,version:'1.0.0',source_hash:'fixture',layer:'override'}};}
const request={path:'/v1/chat/completions',headers:{},body:{model:'fixture',messages:[{role:'user',content:'safe input'}],stream:true,max_tokens:32}};
/** 实际Relay最终交付必须遮盖，账务只采原始最终usage，并在结算后发DONE。 */
test('actual Relay streams masked deltas and settles only original terminal usage',async()=>{
 const entries=[await relayEntry('request-redact',{categories:['email'],replies:true})];const wire=raw(frame('hello user@'))+'\n\n'+raw(frame('example.com 😀'))+'\n\n'+raw({choices:[],usage:{prompt_tokens:3,completion_tokens:2}})+'\n\ndata: [DONE]\n\n';const {relay,outcomes}=await fixture({entries,upstreamResponse:()=>new Response(wire,{headers:{'content-type':'text/event-stream'}})});const response=new ResponseBoundary();await relay.handle(structuredClone(request),response,true);const text=response.sent.join('');assert.ok(!text.includes('user@example.com'));assert.ok(text.includes('***'));assert.ok(text.includes('😀'));assert.ok(text.endsWith('data: [DONE]\n\n'));assert.equal(outcomes[0][1],'success');assert.equal(outcomes[0][2].completion_tokens,2);
});
/** 物理DONE+EOF已经可信，final-only策略stop也不能让已用token免费。 */
test('actual Relay final reply stop charges a physically completed stream and suppresses DONE',async()=>{
 const source='export const meta={apiVersion:1,key:"final-stop",name:"Final stop",version:"1.0.0",author:{name:"fixture"}};export function reply(ctx,res){return res.outputs.some(o=>o.final)?{action:"stop",code:"policy.blocked"}:{action:"continue",hold:8192};}';const entries=[await relayEntry('final-stop',{},source)];const wire=raw(frame('never delivered'))+'\n\n'+raw({choices:[],usage:{prompt_tokens:3,completion_tokens:2}})+'\n\ndata: [DONE]\n\n';const {relay,outcomes,observations}=await fixture({entries,upstreamResponse:()=>new Response(wire,{headers:{'content-type':'text/event-stream'}})});const response=new ResponseBoundary();await relay.handle(structuredClone(request),response,true);const text=response.sent.join('');assert.ok(!text.includes('never delivered'));assert.ok(!text.includes('[DONE]'));assert.ok(text.includes('response_rejected'));assert.equal(outcomes[0][1],'success');assert.equal(outcomes[0][2].completion_tokens,2);assert.equal(observations[0][1].outcome,'ignored');
});
/** 真HTTP中途停止必须马上断开上游，当前旧usage尚不足以结算，预算保留而非退款。 */
test('actual Relay aborts a live HTTP stream on reply policy and keeps unknown charge pending',async()=>{
 let closed;const disconnected=new Promise(resolve=>{closed=resolve;});const server=createServer((req,res)=>{req.resume();res.setHeader('content-type','text/event-stream');res.write(raw(frame('safe '.repeat(20)+'forb'))+'\n\n');res.write(raw(frame('idden'+'!'.repeat(32)))+'\n\n');res.once('close',closed);});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const old=process.env.CHANNEL_ALLOWED_HOSTS;const oldTimeout=process.env.UPSTREAM_TIMEOUT_MS;process.env.CHANNEL_ALLOWED_HOSTS='127.0.0.1';process.env.UPSTREAM_TIMEOUT_MS='5000';
 try{const entries=[await relayEntry('request-filter',{rules:[{pattern:'forbidden',type:'keyword'}],replies:true})];const {relay,outcomes,observations,failures}=await fixture({entries,provider:new ProviderService(),channel:{id:1,name:'fixture',type:1,key:'fixture',base_url:`http://127.0.0.1:${server.address().port}`}});const response=new ResponseBoundary();await relay.handle(structuredClone(request),response,true);await disconnected;assert.equal(outcomes[0][1],'uncertain');assert.equal(outcomes[0][2],undefined);assert.equal(observations[0][1].outcome,'ignored');assert.deepEqual(failures,[]);assert.ok(!response.sent.join('').includes('forbidden'));assert.ok(!response.sent.join('').includes('[DONE]'));assert.ok(response.sent.join('').includes('response_rejected'));}
 finally{if(old===undefined)delete process.env.CHANNEL_ALLOWED_HOSTS;else process.env.CHANNEL_ALLOWED_HOSTS=old;if(oldTimeout===undefined)delete process.env.UPSTREAM_TIMEOUT_MS;else process.env.UPSTREAM_TIMEOUT_MS=oldTimeout;server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
