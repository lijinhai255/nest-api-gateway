import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
const root=process.env.RELAY_PLUGIN_DIST??'../../dist';
const {parseChat}=await import(`${root}/modules/relay/chat.input.js`);
const {ProviderService}=await import(`${root}/modules/providers/provider.service.js`);
const {validateWireRequest}=await import(`${root}/modules/relay/request-policy.js`);
/** 合成工具schema包含nullable/数值/false，断言不被格式归一化丢失。 */
const schema={type:'object',properties:{city:{type:['string','null']},count:{type:'number',minimum:0.25},active:{const:false}},required:['city'],additionalProperties:false};
const tools=[{type:'function',function:{name:'weather',description:'local fixture only',parameters:schema,strict:true}}];
const messages=[{role:'user',content:'weather?'},{role:'assistant',content:null,tool_calls:[{id:'call_1',type:'function',function:{name:'weather',arguments:'{"city":"杭州"}'}}]},{role:'tool',tool_call_id:'call_1',content:'sunny'}];
const body={model:'fixture',messages,tools,tool_choice:{type:'function',function:{name:'weather'}},parallel_tool_calls:false,response_format:{type:'json_schema',json_schema:{name:'report',schema,strict:true}},max_tokens:32};
test('OpenAI tool loop preserves SDK messages and structured schemas in an independent budgeted body',()=>{
 const saved=structuredClone(body);const parsed=parseChat(body);assert.deepEqual(parsed.body.messages,messages);assert.deepEqual(parsed.body.tools,tools);assert.deepEqual(parsed.body.response_format,body.response_format);assert.ok(parsed.inputBudget>Buffer.byteLength(JSON.stringify({messages,tools,response_format:body.response_format})));parsed.body.tools[0].function.parameters.properties.active.const=true;assert.deepEqual(body,saved);
});
test('legacy functions and function results remain wire compatible and nullable assistant content is preserved',()=>{
 const legacy={model:'fixture',functions:[tools[0].function],function_call:{name:'weather'},messages:[{role:'user',name:'caller',content:'weather?'},{role:'assistant',content:null,function_call:{name:'weather',arguments:'{"city":'}},{role:'function',name:'weather',content:'sunny'}]};assert.deepEqual(parseChat(legacy).body.messages,legacy.messages);assert.deepEqual(parseChat(legacy).body.function_call,{name:'weather'});assert.equal(parseChat({...legacy,function_call:'none'}).body.function_call,'none');
});
test('response formats preserve JSON object, text, and nullable schema strict while rejecting malformed or unbounded extensions',()=>{
 for(const response_format of [{type:'json_object'},{type:'text'},{type:'json_schema',json_schema:{name:'test',schema:{type:'object',properties:{x:{enum:[null,false,1.25]}}},strict:null}}])assert.deepEqual(parseChat({model:'fixture',messages:[{role:'user',content:'json'}],response_format}).body.response_format,response_format);
 for(const invalid of [{tools:[{type:'web_search'}]},{tools,parallel_tool_calls:'false'},{tools,tool_choice:{type:'function',function:{name:'absent'}}},{tools:[{type:'function',function:{name:'bad name'}}]},{response_format:{type:'json_schema',json_schema:{name:'test',schema:[]}}},{response_format:{type:'json_object',json_schema:{}}},{messages:[{role:'assistant',content:null}]},{messages:[{role:'tool',content:'result'}]},{messages:[{role:'user',content:'x',tool_calls:messages[1].tool_calls}]}])assert.throws(()=>parseChat({...body,...invalid}));
 assert.throws(()=>parseChat({...body,tools:[{type:'function',function:{name:'large',description:'x'.repeat(65536),parameters:{}}}]}));
});
test('final wire validation includes tool and schema injection and leaves input routing fixed',()=>{
 const provider=new ProviderService();const prepared=provider.prepare({type:1,base_url:'https://api.openai.com',key:'fixture'},parseChat(body).body);const budget=validateWireRequest(prepared,32);assert.ok(budget.promptBudget>Buffer.byteLength(JSON.stringify(body)));assert.equal(budget.outputBudget,32);prepared.body.tools[0].function.description='x'.repeat(65536);assert.throws(()=>validateWireRequest(prepared,32));
});
test('schemas preserve prototype-like property names, nested booleans and reject excessive depth without mutating the caller',()=>{
 const parameters=JSON.parse('{"type":"object","properties":{"__proto__":{"const":false},"constructor":{"enum":[null,0.125,true]}},"additionalProperties":false}');const candidate={...body,tools:[{type:'function',function:{name:'__proto__',parameters}}],tool_choice:'auto'};assert.deepEqual(parseChat(candidate).body.tools[0].function.parameters,parameters);let deep={};for(let i=0;i<34;i++)deep={properties:{nested:deep}};assert.throws(()=>parseChat({...candidate,tools:[{type:'function',function:{name:'depth',parameters:deep}}]}));
});
test('schema unsafe integers fail closed instead of silently forwarding a rounded Go RawMessage number',()=>{
 for(const schema of [{type:'integer',const:9007199254740992},{type:'number',maximum:-9007199254740992}]){assert.throws(()=>parseChat({...body,tools:[{type:'function',function:{name:'weather',parameters:schema}}]}),error=>error.getStatus?.()===400);assert.throws(()=>parseChat({...body,response_format:{type:'json_schema',json_schema:{name:'bounded',schema}}}),error=>error.getStatus?.()===400);}
});
test('developer messages remain accepted with OpenAI tools and preserve original role',()=>{
 const candidate={...body,messages:[{role:'developer',content:'Return weather using a tool'},{role:'user',content:'weather?'}]};assert.equal(parseChat(candidate).body.messages[0].role,'developer');
});
test('roles formats and named choices reject JSON arrays instead of string-coercing invalid input',()=>{
 for(const candidate of [{...body,messages:[{role:['user'],content:'x'}]},{...body,response_format:{type:['json_object']}},{...body,tool_choice:{type:'function',function:{name:['weather']}}},{...body,functions:[tools[0].function],function_call:{name:['weather']}}])assert.throws(()=>parseChat(candidate));
});
test('Go modern function parameters null is omitted only in the outgoing clone while legacy nested and strict null remain',()=>{
 const candidate={...body,tools:[{type:'function',function:{name:'weather',parameters:null,strict:null}},{type:'function',function:{name:'nested',parameters:{type:'object',properties:{x:{const:null}}},strict:null}}],functions:[{name:'legacy',parameters:null,strict:null}]};const saved=structuredClone(candidate);const parsed=parseChat(candidate);assert.ok(!Object.hasOwn(parsed.body.tools[0].function,'parameters'));assert.equal(parsed.body.tools[0].function.strict,null);assert.equal(parsed.body.tools[1].function.parameters.properties.x.const,null);assert.equal(parsed.body.functions[0].parameters,null);assert.equal(parsed.body.functions[0].strict,null);assert.deepEqual(candidate,saved);
});
test('modern null normalization cannot delete legacy parameters through an internal shared object alias',()=>{
 const declaration={name:'weather',parameters:null,strict:null};const parsed=parseChat({...body,tools:[{type:'function',function:declaration}],functions:[declaration]});assert.ok(!Object.hasOwn(parsed.body.tools[0].function,'parameters'));assert.equal(parsed.body.functions[0].parameters,null);assert.equal(declaration.parameters,null);
});
test('real OpenAI HTTP forwards tools unchanged and other provider dialects reject extensions before network',async()=>{
 let calls=0,received;const server=createServer(async(req,res)=>{calls++;const parts=[];for await(const chunk of req)parts.push(chunk);received={body:JSON.parse(Buffer.concat(parts)),headers:req.headers};res.end('{"choices":[],"usage":{"prompt_tokens":1,"completion_tokens":1}}');});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const old=process.env.CHANNEL_ALLOWED_HOSTS;process.env.CHANNEL_ALLOWED_HOSTS='127.0.0.1';
 try{const provider=new ProviderService();const channel={type:1,base_url:`http://127.0.0.1:${server.address().port}`,key:'upstream-only'};await(await provider.complete(channel,body)).text();assert.deepEqual(received.body.tools,tools);assert.deepEqual(received.body.response_format,body.response_format);assert.equal(received.headers.authorization,'Bearer upstream-only');assert.equal(received.headers.cookie,undefined);
 for(const type of [24,26,45]){for(const extension of [{tools},{response_format:{type:'json_object'}},{messages},{messages:[{role:'assistant',content:null,refusal:'synthetic refusal'}]},{messages:[{role:'user',content:'x',name:'caller'}]}]){const candidate={model:'fixture',messages:[{role:'user',content:'x'}],max_tokens:32,...extension};assert.throws(()=>provider.prepare({...channel,type},candidate),error=>error.getStatus?.()===501);await assert.rejects(provider.completePrepared({channel:{...channel,type},body:candidate,model:'fixture',path:'/chat/completions',stream:false}),error=>error.getStatus?.()===501);}}assert.equal(calls,1);
 }finally{if(old===undefined)delete process.env.CHANNEL_ALLOWED_HOSTS;else process.env.CHANNEL_ALLOWED_HOSTS=old;server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
