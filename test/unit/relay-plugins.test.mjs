import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
const root = process.env.RELAY_PLUGIN_DIST ?? '../../dist';
const { ProviderService, UpstreamError } = await import(`${root}/modules/providers/provider.service.js`);
const { PluginEngineService } = await import(`${root}/modules/plugins/runtime/plugin-engine.service.js`);
const { ConfigValidationService } = await import(`${root}/modules/request-processing/config-validation.service.js`);
const { RequestProcessingService } = await import(`${root}/modules/request-processing/request-processing.service.js`);
import { fixture, ResponseBoundary } from './relay-test-fixture.mjs';
const request = { path:'/pg/chat/completions',headers:{},body:{model:'fixture',messages:[{role:'user',content:'classified text'}],max_tokens:32,stream:false} };
/** 配置好的全局过滤必须在真实reserve/dispatch之前生效，而非只在dryrun生效。 */
test('configured original request filter prevents reservation and dispatch', async () => {
 const source = await readFile(new URL('../../src/modules/plugins/builtin/request-filter/plugin.js',import.meta.url),'utf8'); const engine = new PluginEngineService(); const inspected = await engine.inspect(source);
 const entries = [{instance:{id:'filter',name:'filter',plugin:'request-filter',enabled:true,global:true,groups:[],models:[],config:{rules:[{pattern:'classified',type:'keyword'}]}},plugin:{...inspected,source,key:'request-filter',version:'1.0.0',source_hash:'fixture',layer:'factory'}}];
 const {relay,events} = await fixture({entries}); await assert.rejects(relay.handle(structuredClone(request),new ResponseBoundary(),true),error=>error.getStatus?.()===400); assert.deepEqual(events,[]);
});
/** 用户/本地超时的504不能被Go配置的504禁用范围误解释成真实厂商失败。 */
test('local upstream timeout never triggers channel auto ban', async () => {
 const {relay,failures,outcomes} = await fixture({upstreamError:new UpstreamError(504,false)}); await assert.rejects(relay.handle(structuredClone(request),new ResponseBoundary(),true),error=>error.getStatus?.()===504); assert.equal(outcomes[0][1],'uncertain'); assert.deepEqual(failures,[]);
});
/** 明确收到401的路径仍应保留真实auto-ban及失败退款。 */
test('confirmed upstream HTTP rejection still reaches channel failure policy', async () => {
 const {relay,failures,outcomes} = await fixture({upstreamError:new UpstreamError(401,true)}); await assert.rejects(relay.handle(structuredClone(request),new ResponseBoundary(),true)); assert.equal(outcomes[0][1],'failure'); assert.deepEqual(failures,[[1,401]]);
});
/** 适用的enabled实例没有已装配插件时必须停止，不能把配置故障解释为空计划。 */
test('an enabled unavailable request plugin fails closed before any reservation', async () => {
 const instance={id:'missing',name:'missing',plugin:'host-unavailable',enabled:true,global:true,groups:[],models:[],config:{}};const engine=new PluginEngineService();const service=new RequestProcessingService({registry:{options:async()=>({'request_plugin_setting.instances':JSON.stringify([instance])}),effective:async()=>({meta:{},hooks:['ingress']}),availableParts:()=>({transform:false}),parts:()=>({transform:true}),engine}},new ConfigValidationService(engine));const {relay,events}=await fixture({processing:service});await assert.rejects(relay.handle(structuredClone(request),new ResponseBoundary(),true),error=>error.getStatus?.()===503);assert.deepEqual(events,[]);
});

/** Go阶段顺序必须作用在真实HTTP内容/头，且Go计费输入快照与最终wire预算分开。 */
test('ordered global and channel hooks change the actual final wire JSON and business headers', async () => {
 const source=`export const meta={apiVersion:1,key:"stage-fixture",name:"Stages",version:"1.0.0",author:{name:"fixture"}};function patch(ctx,req,stage){const i=req.body.messages.findIndex(m=>m.role==="user");return {action:"continue",effects:[{type:"json.patch",ops:[{op:"replace",path:"/messages/"+i+"/content",value:req.body.messages[i].content+"|"+ctx.config.label+":"+stage},...(stage==="outbound"?[{op:"add",path:"/temperature",value:0.1}]:[])]},...(stage==="outbound"?[{type:"header.patch",set:{"X-Stages":ctx.config.label}}]:[])]};}export function ingress(ctx,req){return patch(ctx,req,"ingress");}export function request(ctx){return {action:"continue",effects:[{type:"reasoning.set",effort:ctx.config.label==="G"?"high":"low",override:true}]};}export function outbound(ctx,req){return patch(ctx,req,"outbound");}export function egress(ctx,req){return req.body.temperature===0.9?{action:"continue"}:{action:"reject",code:"override_order",message:"Wrong override priority"};}`;
 const engine=new PluginEngineService();const plugin={...await engine.inspect(source),source,key:'stage-fixture',version:'1.0.0',source_hash:'fixture',layer:'override'};const entries=['G','B'].map(label=>({instance:{id:label,name:label,plugin:'stage-fixture',enabled:true,global:label==='G',groups:[],models:[],config:{label}},plugin}));
 let received;const server=createServer(async(req,res)=>{const chunks=[];for await(const chunk of req)chunks.push(chunk);received={body:JSON.parse(Buffer.concat(chunks)),headers:req.headers};res.setHeader('content-type','application/json');res.end('{"choices":[{"message":{"content":"ok"}}],"usage":{"prompt_tokens":20,"completion_tokens":2}}');});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const old=process.env.CHANNEL_ALLOWED_HOSTS;process.env.CHANNEL_ALLOWED_HOSTS='127.0.0.1';
 try {const channel={id:1,type:1,name:'fixture',base_url:`http://127.0.0.1:${server.address().port}`,key:'host-only',model_mapping:{fixture:'upstream'},setting:{system_prompt:'Root system',request_plugins:['B']},param_override:{temperature:0.9}};const {relay,quotes,plans}=await fixture({entries,provider:new ProviderService(),channel});const original=structuredClone(request);await relay.handle(original,new ResponseBoundary(),true);assert.equal(received.body.messages.find(m=>m.role==='user').content,'classified text|G:ingress|B:ingress|G:outbound|B:outbound');assert.equal(received.body.messages.filter(m=>m.content==='Root system').length,1);assert.equal(received.body.model,'upstream');assert.equal(received.body.reasoning_effort,'low');assert.equal(received.headers['x-stages'],'B');assert.equal(received.headers.authorization,'Bearer host-only');assert.equal(received.body.temperature,0.9);assert.equal(quotes[0].request.body.model,'fixture');assert.equal(quotes[0].request.body.messages[0].content,'classified text|G:ingress');assert.equal(quotes[0].request.body.temperature,undefined);assert.ok(quotes[0].promptTokens>=Buffer.byteLength(JSON.stringify(received.body)));assert.deepEqual(original,request);assert.deepEqual(plans[0].result().steps.map(s=>[s.stage,s.instance]),[['ingress','G'],['request','G'],['request','B'],['ingress','B'],['outbound','G'],['outbound','B'],['egress','G'],['egress','B']]);}
 finally {if(old===undefined)delete process.env.CHANNEL_ALLOWED_HOSTS;else process.env.CHANNEL_ALLOWED_HOSTS=old;await new Promise(resolve=>server.close(resolve));}
});
/** 原生字段不能成为提升输出上限或注入未实现付费模态的旁路。 */
test('native Gemini plugin budget and modality changes fail before reservation and dispatch', async () => {
 let calls=0;const server=createServer((req,res)=>{calls++;res.setHeader('content-type','application/json');res.end('{"candidates":[{"content":{"parts":[{"text":"ok"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":4,"candidatesTokenCount":2}}');});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const old=process.env.CHANNEL_ALLOWED_HOSTS;process.env.CHANNEL_ALLOWED_HOSTS='127.0.0.1';
 try{for(const op of [{op:'replace',path:'/generationConfig/maxOutputTokens',value:8192},{op:'add',path:'/contents/0/parts/0/inlineData',value:{mimeType:'image/png',data:'untrusted'}}]){const source=`export const meta={apiVersion:1,key:"unsafe-native",name:"Unsafe",version:"1.0.0",author:{name:"fixture"}};export function outbound(){return {action:"continue",effects:[{type:"json.patch",ops:[${JSON.stringify(op)}]}]};}`;const engine=new PluginEngineService();const plugin={...await engine.inspect(source),source,key:'unsafe-native',version:'1.0.0',source_hash:'fixture',layer:'override'};const entries=[{instance:{id:'unsafe',name:'unsafe',plugin:'unsafe-native',enabled:true,global:true,groups:[],models:[],config:{}},plugin}];const {relay,events}=await fixture({entries,provider:new ProviderService(),channel:{id:1,type:24,name:'fixture',base_url:`http://127.0.0.1:${server.address().port}`,key:'host-only'}});await assert.rejects(relay.handle(structuredClone(request),new ResponseBoundary(),true));assert.deepEqual(events,[]);assert.equal(calls,0);}}
 finally{if(old===undefined)delete process.env.CHANNEL_ALLOWED_HOSTS;else process.env.CHANNEL_ALLOWED_HOSTS=old;await new Promise(resolve=>server.close(resolve));}
});

/** 完整非stream已产生的真实usage必须按原数扣费，遮盖不能修改usage或费用。 */
test('nonstream reply redaction masks actual delivery while preserving raw billable usage',async()=>{
 const source=await readFile(new URL('../../src/modules/plugins/builtin/request-redact/plugin.js',import.meta.url),'utf8');const engine=new PluginEngineService();const plugin={...await engine.inspect(source),source,key:'request-redact',version:'1.0.0',source_hash:'fixture',layer:'factory'};const entries=[{instance:{id:'redact',name:'redact',plugin:'request-redact',enabled:true,global:true,groups:[],models:[],config:{categories:['email'],replies:true}},plugin}];const {relay,outcomes}=await fixture({entries,answer:'Contact user@example.com'});const response=new ResponseBoundary();await relay.handle(structuredClone(request),response,true);assert.equal(response.sent[0].choices[0].message.content,'Contact ***');assert.deepEqual(response.sent[0].usage,{prompt_tokens:3,completion_tokens:2});assert.equal(outcomes[0][1],'success');assert.equal(outcomes[0][2].completion_tokens,2);
});
/** 已读完整模型回复后策略拒绝仍应收费，不能以用户拿不到文本为由退款。 */
test('nonstream reply policy rejection returns Go error but charges completed upstream usage',async()=>{
 const source=await readFile(new URL('../../src/modules/plugins/builtin/request-filter/plugin.js',import.meta.url),'utf8');const engine=new PluginEngineService();const plugin={...await engine.inspect(source),source,key:'request-filter',version:'1.0.0',source_hash:'fixture',layer:'factory'};const entries=[{instance:{id:'filter',name:'filter',plugin:'request-filter',enabled:true,global:true,groups:[],models:[],config:{rules:[{pattern:'forbidden',type:'keyword'}],replies:true}},plugin}];const {relay,outcomes,failures}=await fixture({entries,answer:'forbidden output'});const response=new ResponseBoundary();await assert.rejects(relay.handle(structuredClone(request),response,true),error=>error.getStatus?.()===400&&error.getResponse?.().code==='response_rejected');assert.equal(outcomes[0][1],'success');assert.equal(outcomes[0][2].completion_tokens,2);assert.deepEqual(failures,[]);assert.deepEqual(response.sent,[]);
});

/** 原Go删除/显式禁用插件的实例不执行；不能误判为本节点启用插件失载而全站503。 */
test('instances of deleted or disabled plugins follow Go skip semantics',async()=>{
 const instance={id:'deleted',name:'deleted',plugin:'deleted',enabled:true,global:true,groups:[],models:[],config:{}};const engine=new PluginEngineService();const service=new RequestProcessingService({registry:{options:async()=>({'request_plugin_setting.instances':JSON.stringify([instance])}),effective:async()=>undefined,engine}},new ConfigValidationService(engine));const {relay,events}=await fixture({processing:service});await relay.handle(structuredClone(request),new ResponseBoundary(),true);assert.deepEqual(events,['reserve','dispatch']);
});

/** 历史消费日志固定入场认证名称，任意body/header或之后重命名都不能替代它。 */
test('relay reserves authenticated admission names for SDK and Playground log identity',async()=>{
 for(const playground of [false,true]){const {relay,reservations}=await fixture();const user={id:1,username:'admission-user',group:'default'};relay.auth={requireUser:async()=>({user,sessionId:'session'})};relay.keys={authenticate:async()=>({user,keyId:7,keyName:'admission-key',group:'default'})};await relay.handle({...structuredClone(request),headers:{'x-token-name':'untrusted'}},new ResponseBoundary(),playground);assert.deepEqual(reservations[0].logIdentity,{source_username:'admission-user',source_token_name:playground?'':'admission-key'});user.username='renamed';assert.equal(reservations[0].logIdentity.source_username,'admission-user');}
});
/** JS的String coercion不得把数组/对象当成合法reasoning字段送给上游。 */
test('reasoning effort accepts only an explicit supported string',async()=>{
 const {parseChat}=await import(`${root}/modules/relay/chat.input.js`);for(const invalid of [['high'],{toString:()=> 'high'},null,1])assert.throws(()=>parseChat({...request.body,reasoning_effort:invalid}));assert.equal(parseChat({...request.body,reasoning_effort:'high'}).body.reasoning_effort,'high');
});
