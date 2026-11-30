import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import {fixture,ResponseBoundary} from './relay-test-fixture.mjs';
const root=process.env.RELAY_PLUGIN_DIST??'../../dist';
let ToolStreamState,validateCompletionTools;
try{({ToolStreamState,validateCompletionTools}=await import(`${root}/modules/relay/completion-protocol.js`));}catch{}
const chunk=(delta,finish_reason=null,index=0)=>({choices:[{index,delta,finish_reason}]});
const tool=(arguments_,extra={})=>({index:0,...extra,function:{...extra.function,arguments:arguments_}});
const first=chunk({tool_calls:[tool('{"city":',{id:'call_a',type:'function',function:{name:'weather'}})]});
const usage={choices:[],usage:{prompt_tokens:4,completion_tokens:3}};
const wire=events=>events.map(value=>'data: '+JSON.stringify(value)+'\n\n').join('')+'data: [DONE]\n\n';
const request={path:'/v1/chat/completions',headers:{},body:{model:'fixture',messages:[{role:'user',content:'hello'}],max_tokens:32,stream:true}};
test('actual Relay does not settle a tool stream with DONE and usage but without a choice terminal',async()=>{
 const {relay,outcomes}=await fixture({upstreamResponse:()=>new Response(wire([first,usage]),{headers:{'content-type':'text/event-stream'}})});const response=new ResponseBoundary();await relay.handle(structuredClone(request),response,true);assert.equal(outcomes[0][1],'uncertain');assert.equal(outcomes[0][2],undefined);assert.ok(!response.sent.join('').includes('[DONE]'));
});
test('actual Relay rejects malformed nonstream tool shape without reporting successful usage',async()=>{
 const {relay,outcomes}=await fixture({upstreamResponse:()=>new Response(JSON.stringify({choices:[{index:0,message:{role:'assistant',content:null,tool_calls:[{id:'call_a',type:'function',function:{name:'weather',arguments:{secret:'do-not-echo'}}}]},finish_reason:'tool_calls'}],usage:usage.usage}))});const response=new ResponseBoundary();await assert.rejects(relay.handle({...structuredClone(request),body:{...request.body,stream:false}},response,true),error=>error.getStatus?.()===502&&!error.message.includes('do-not-echo'));assert.equal(outcomes[0][1],'uncertain');
});
test('tool state validates interleaved fragments without requiring truncated arguments to parse as JSON',()=>{
 assert.equal(typeof ToolStreamState,'function');const state=new ToolStreamState();const saved=structuredClone(first);state.observe(first);state.observe(chunk({tool_calls:[tool('"杭州"}'),{index:1,id:'call_b',type:'function',function:{name:'clock',arguments:'{'}}]}));state.observe(chunk({tool_calls:[{index:1,function:{arguments:'"zone":'}}]}));state.observe(chunk({},'length'));state.observe(usage);state.finalize();assert.deepEqual(first,saved);
 const legacy=new ToolStreamState();legacy.observe(chunk({function_call:{name:'weather',arguments:'{"city":'}}));legacy.observe(chunk({function_call:{arguments:'"杭州"}'}}));legacy.observe(chunk({},'function_call'));legacy.finalize();
});
test('tool state fails closed on conflicting identities, malformed fields, duplicate indexes, missing terminal and late arguments',()=>{
 assert.equal(typeof ToolStreamState,'function');for(const bad of [chunk({tool_calls:[{index:0,type:'custom',function:{arguments:'x'}}]}),chunk({tool_calls:[tool('x'),tool('y')]}),chunk({tool_calls:[{index:-1,function:{arguments:'x'}}]}),chunk({tool_calls:[{index:0,function:{arguments:{}}}]}),chunk({tool_calls:[{index:0,id:'x'.repeat(257),function:{arguments:''}}]})]){const state=new ToolStreamState();state.observe(first);assert.throws(()=>state.observe(bad));}
 const late=new ToolStreamState();late.observe(first);late.observe(chunk({},'tool_calls'));assert.throws(()=>late.observe(chunk({tool_calls:[tool('late')]})));
 const incomplete=new ToolStreamState();incomplete.observe(first);assert.throws(()=>incomplete.finalize());
 const identity=new ToolStreamState();identity.observe(chunk({tool_calls:[{index:0,function:{arguments:'{}'}}]}));identity.observe(chunk({},'tool_calls'));assert.throws(()=>identity.finalize());
 const duplicate=new ToolStreamState();duplicate.observe(first);duplicate.observe(chunk({tool_calls:[{index:1,id:'call_a',type:'function',function:{name:'clock',arguments:'{}'}}]}));duplicate.observe(chunk({},'tool_calls'));assert.throws(()=>duplicate.finalize());
 const bounded=new ToolStreamState();bounded.observe(first);assert.throws(()=>bounded.observe(chunk({tool_calls:[tool('x'.repeat(2*1024*1024))]})));
});
test('complete tool response validates identity and arguments but keeps refusal and truncation semantics',()=>{
 assert.equal(typeof validateCompletionTools,'function');const response={choices:[{index:0,message:{role:'assistant',content:null,refusal:null,tool_calls:[{id:'call_a',type:'function',function:{name:'weather',arguments:'{"city":'}}]},finish_reason:'length'}]};const saved=structuredClone(response);validateCompletionTools(response);assert.deepEqual(response,saved);assert.throws(()=>validateCompletionTools({choices:[{message:{tool_calls:[{id:'',type:'function',function:{name:'weather',arguments:'{}'}}]},finish_reason:'tool_calls'}]}));
});
test('nonstream tool terminal rejects JSON arrays objects and numbers instead of coercing a false success',async()=>{
 assert.equal(typeof validateCompletionTools,'function');for(const finish_reason of [['tool_calls'],['length'],{},0]){const body={choices:[{index:0,message:{role:'assistant',content:null,tool_calls:[{id:'call_a',type:'function',function:{name:'weather',arguments:'{}'}}]},finish_reason}],usage:usage.usage};assert.throws(()=>validateCompletionTools(body));const {relay,outcomes}=await fixture({upstreamResponse:()=>new Response(JSON.stringify(body))});await assert.rejects(relay.handle({...structuredClone(request),body:{...request.body,stream:false}},new ResponseBoundary(),true),error=>error.getStatus?.()===502);assert.equal(outcomes[0][1],'uncertain');assert.equal(outcomes[0][2],undefined);}
});
