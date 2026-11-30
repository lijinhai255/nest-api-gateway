import assert from 'node:assert/strict';
import test from 'node:test';
const root=process.env.CHANNEL_AUTHZ_DIST??'../../dist';
const api=await import(`${root}/modules/channels/channel-operation-admission.js`).catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return{};throw error;});
test('exports server-only once admissions and configuration fingerprinting',()=>{for(const name of ['channelOperationFingerprint','createChannelOperation','consumeChannelOperation'])assert.equal(typeof api[name],'function',name);});
if(api.createChannelOperation){
 test('diagnostic private capability is once only, detached from caller mutation and cannot be forged with JSON',()=>{
  const channel={type:1,base_url:'https://example.invalid',key:'server-only-marker',setting:{system_prompt:'before'}},command=api.createChannelOperation(channel,'fingerprint',1);channel.key='changed';channel.setting.system_prompt='after';
  assert.equal(JSON.stringify(command).includes('server-only-marker'),false);assert.throws(()=>api.consumeChannelOperation(JSON.parse(JSON.stringify(command))),/invalid/);
  const consumed=api.consumeChannelOperation(command);assert.equal(consumed.channel.key,'server-only-marker');assert.equal(consumed.channel.setting.system_prompt,'before');assert.throws(()=>api.consumeChannelOperation(command),/invalid/);
  const aborted=new AbortController();aborted.abort();assert.equal(api.consumeChannelOperation(api.createChannelOperation(channel,''),aborted.signal).signal.aborted,true);
 });
 test('operation fingerprint includes dispatch credentials and options but ignores unrelated health and routing priority',()=>{
  const row={type:1,key_ciphertext:'a',base_url:'https://example.invalid',models:['fixture'],payload:{setting:{system_prompt:'a'},model_mapping:{fixture:'upstream'}}},before=api.channelOperationFingerprint(row);
  assert.equal(api.channelOperationFingerprint({...row,status:2,priority:9,test_time:8,payload:{...row.payload,remark:'x',tag:'x',used_quota:900}}),before);
  for(const next of [{...row,key_ciphertext:'b'},{...row,type:24},{...row,models:['other']},{...row,payload:{...row.payload,model_mapping:{fixture:'changed'}}}])assert.notEqual(api.channelOperationFingerprint(next),before);
 });
 test('diagnostic deadline uses a monotonic lifetime with a fixed upper bound',()=>{
  const now=performance.now(),admitted=api.consumeChannelOperation(api.createChannelOperation({base_url:'https://example.invalid',key:'fixture'},''));assert.ok(admitted.deadline>=now&&admitted.deadline<=performance.now()+60000);
 });
}
