import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
// root仅指独立源码构建，避免覆盖其它域dist。
const root=process.env.CHANNEL_AUTHZ_DIST??'../../dist';
const policy=await import(`${root}/modules/channels/channel-permission.policy.js`).catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return{};throw error;});
test('exports source-presence classifier and task-only binding permission helpers',()=>{
 for(const name of ['captureChannelMutation','channelSensitiveChanges','channelTaskBindings','channelRequiresBind','channelTagSensitive'])assert.equal(typeof policy[name],'function',name);
});
if(policy.captureChannelMutation){
 process.env.ENCRYPTION_KEY='a'.repeat(64);
 const form=await import(`${root}/common/channel-source-form.js`),{SecretsService}=await import(`${root}/common/secrets.service.js`),cipher=new SecretsService();
 const projection=form.projectChannelSource({base_url:'https://example.invalid',payload:{setting:{system_prompt:'fixed'}}}),identity={channelId:1,createdTime:0},old={base_url:{value:'https://example.invalid'},openai_organization:{value:null},header_override:{value:null},param_override:{value:'{}'},setting:{value:' {"system_prompt":"fixed"} '},other:{value:''},settings:{value:'{}'}},known=form.decodeChannelSourceForm(form.encodeChannelSourceForm(identity,projection,old,cipher),identity,projection,cipher),unknown=form.decodeChannelSourceForm(null,identity,projection,cipher);
 const changed=(body,knowledge=known)=>policy.channelSensitiveChanges(policy.captureChannelMutation(body),1,'old-fixture-key',knowledge);
 test('raw source equality is exact and own presence cannot be discarded by disabled option cleanup',()=>{
  assert.equal(changed({models:'next',group:'other',priority:4}),false);
  for(const body of [{key:''},{key:null},{key:'old-fixture-key'},{setting:' {"system_prompt":"fixed"} '},{openai_organization:null},{key_mode:null},{multi_key_mode:'random'},{response_time:4,balance:2.5}])assert.equal(changed(body),false,JSON.stringify(body));
  for(const body of [{type:0},{type:null},{key:'********'},{key:'new-fixture-key'},{key:' '},{setting:'{"system_prompt":"fixed"}'},{setting:null},{openai_organization:''},{settings:null},{key_mode:''},{unknown:null},{unknown:false},{unknown:0},{unknown:''}])assert.equal(changed(body),true,JSON.stringify(body));
  assert.equal(changed({setting:' {"system_prompt":"fixed"} '},unknown),true);
  const input={name:'before',unknown:{a:1}},snapshot=policy.captureChannelMutation(input);input.name='after';input.unknown.a=2;assert.equal(snapshot.input.name,'before');assert.equal(snapshot.input.unknown.a,1);assert.equal(Object.isFrozen(snapshot.input.unknown),true);
  for(const status of [null,1])assert.throws(()=>policy.captureChannelMutation({status}),error=>error.response?.success===false&&error.response?.message==='Invalid parameters');
 });
 test('task bindings use set equality and never request_plugins; explicit null still compares empty requested set',()=>{
  const settings={task_plugin_key:'a',task_extend_plugin_keys:['b','a'],request_plugins:['never-bind']};assert.deepEqual(policy.channelTaskBindings(settings),['a','b']);assert.deepEqual(settings.task_extend_plugin_keys,['b','a']);
  assert.equal(policy.channelRequiresBind(policy.captureChannelMutation({name:'only'}),settings),false);
  assert.equal(policy.channelRequiresBind(policy.captureChannelMutation({setting:'{"task_extend_plugin_keys":["b","a"]}'}),settings),false);
  assert.equal(policy.channelRequiresBind(policy.captureChannelMutation({setting:null}),settings),true);
  assert.equal(policy.channelRequiresBind(policy.captureChannelMutation({setting:'{"request_plugins":["changed"]}'}),{}),false);
  assert.equal(policy.channelRequiresBind(policy.captureChannelMutation({type:61}),{}),true);
  assert.equal(policy.channelTagSensitive({param_override:''}),true);assert.equal(policy.channelTagSensitive({header_override:'{}'}),true);assert.equal(policy.channelTagSensitive({header_override:null}),false);
 });
 test('known DTO fields reject invalid types and cyclic non-JSON objects before conditions',()=>{
  for(const body of [{key:12},{type:'1'},{key_mode:[]},{models:[]},{response_time:'4'}])assert.throws(()=>policy.captureChannelMutation(body),error=>error.getStatus?.()===400,JSON.stringify(body));
  const cycle={};cycle.unknown=cycle;assert.throws(()=>policy.captureChannelMutation(cycle),error=>error.getStatus?.()===400);
 });
}

if(policy.captureChannelMutation){
 const fixture=JSON.parse(await readFile(new URL('../fixtures/go-channel-permissions-golden.json',import.meta.url),'utf8'));
 const form=await import(`${root}/common/channel-source-form.js`),{SecretsService}=await import(`${root}/common/secrets.service.js`),{ChannelBusinessRejected}=await import(`${root}/modules/channels/channel-business-error.js`),cipher=new SecretsService(),origin=fixture.origin,identity={channelId:1,createdTime:0},projection=form.projectChannelSource({base_url:origin.base_url,payload:{setting:JSON.parse(origin.setting),param_override:JSON.parse(origin.param_override),settings:JSON.parse(origin.settings)}}),raw=Object.fromEntries(form.CHANNEL_SOURCE_FIELDS.map(field=>[field,{value:origin[field]}])),known=form.decodeChannelSourceForm(form.encodeChannelSourceForm(identity,projection,raw,cipher),identity,projection,cipher);
 test('32 actual fixed Go classifier observations match original presence/null/raw values',()=>{
  assert.equal(fixture.source,'f7561205e2b0da1ce72b885cd917b8baf07ffac0');assert.equal(fixture.cases.length,32);
  for(const sample of fixture.cases){if(sample.status_present){assert.throws(()=>policy.captureChannelMutation(sample.input),error=>error.response?.message==='Invalid parameters',sample.name);continue;}
   if(sample.decode_error){assert.throws(()=>policy.captureChannelMutation(sample.input),error=>error.getStatus?.()===400,sample.name);continue;}
   assert.equal(policy.channelSensitiveChanges(policy.captureChannelMutation(sample.input),origin.type,origin.key,known),sample.sensitive,sample.name);
  }
 });
 test('four actual Go UpdateChannel business rejections keep HTTP200 and ApiErrorT message_key only',()=>{
  for(const sample of fixture.handlers){const reason=sample.name==='bind-denied'?'bind':sample.name==='sensitive-denied'?'sensitive':'status';assert.equal(sample.status,200);assert.equal(sample.stored_unchanged,true);assert.deepEqual(new ChannelBusinessRejected(reason).response,sample.body,sample.name);}
 });
}
