import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture,ResponseBoundary } from './relay-test-fixture.mjs';
const source='export const meta={apiVersion:1,key:"transport",name:"Transport",version:"1.0.0",author:{name:"fixture"}};export function reply(){return {action:"continue"};}';
const plugin={meta:{apiVersion:1,key:'transport',name:'Transport',version:'1.0.0',author:{name:'fixture'}},hooks:['reply'],members:{},source,key:'transport',version:'1.0.0',source_hash:'fixture',layer:'override'};
const entries=[{instance:{id:'transport',name:'transport',plugin:'transport',enabled:true,global:true,groups:[],models:[],config:{}},plugin}];
const request={path:'/pg/chat/completions',headers:{},body:{model:'fixture',messages:[{role:'user',content:'input'}],max_tokens:8192,stream:true}};
/** 真实Relay多帧回复必须只有一个解释器进程，结束时不保留占用槽。 */
test('actual Relay reuses one bounded child across hundreds of reply hooks and waits for cleanup',async()=>{
 const text='safe '.repeat(8);const bytes=Array.from({length:200},()=>`data: ${JSON.stringify({choices:[{index:0,delta:{content:text},finish_reason:null}]})}\n\n`).join('')+'data: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":2000}}\n\ndata: [DONE]\n\n';const {relay,engine,outcomes}=await fixture({entries,upstreamResponse:()=>new Response(bytes,{headers:{'content-type':'text/event-stream'}})});let opened=0;let calls=0;const pids=new Set();const original=engine.openSession.bind(engine);engine.openSession=(...args)=>{opened++;const session=original(...args);const execute=session.execute.bind(session);session.execute=async(...call)=>{calls++;const value=await execute(...call);pids.add(session.child.pid);return value;};return session;};const response=new ResponseBoundary();await relay.handle(structuredClone(request),response,true);assert.equal(opened,1);assert.ok(calls>=200);assert.equal(pids.size,1);assert.equal(engine.running,0);assert.equal(outcomes[0][1],'success');assert.equal(outcomes[0][2].completion_tokens,2000);assert.ok(response.sent.at(-1).includes('[DONE]'));
});
/** 完整JSON之后取消hook执行仍按已知usage收费，取消必须传播并等待子进程退出。 */
test('client cancellation during reply hook kills child without leaking its slot or refunding known usage',async()=>{
 const slow={...plugin,source:source.replace('return {action:"continue"};','while(true){}')};const {relay,engine,outcomes}=await fixture({entries:[{...entries[0],plugin:slow}]});const response=new ResponseBoundary();const original=engine.openSession.bind(engine);engine.openSession=(...args)=>{const session=original(...args);const execute=session.execute.bind(session);session.execute=(...call)=>{const pending=execute(...call);response.destroyed=true;response.emit('close');return pending;};return session;};await relay.handle({...structuredClone(request),body:{...request.body,stream:false}},response,true);assert.equal(engine.running,0);assert.equal(outcomes[0][1],'success');assert.deepEqual(response.sent,[]);
});
