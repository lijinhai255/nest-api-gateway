import assert from 'node:assert/strict';
import test from 'node:test';
// root 允许独立构建测试，避免覆盖其他代理产物。
const root=process.env.CHANNEL_PARITY_DIST??'../../dist';
const {chooseChannel}=await import(`${root}/modules/channels/channel-selection.js`).catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return{};throw error;});
test('exports Go weighted channel selection',()=>assert.equal(typeof chooseChannel,'function'));
test('selects only the highest priority tier and uses Go weight plus ten',{skip:!chooseChannel},()=>{
  const rows=[{id:1,priority:10,payload:{weight:0}},{id:2,priority:10,payload:{weight:20}},{id:3,priority:0,payload:{weight:999999}}];
  let total;
  assert.equal(chooseChannel(rows,bound=>{total=bound;return 0;}).id,1);assert.equal(total,40);
  assert.equal(chooseChannel(rows,()=>10).id,1);
  assert.equal(chooseChannel(rows,()=>11).id,2);
  assert.equal(chooseChannel(rows,()=>39).id,2);
});
test('null is effective zero and disabled rows must already be filtered by query',{skip:!chooseChannel},()=>{
  assert.equal(chooseChannel([{id:1,priority:-1,payload:{}},{id:2,priority:null,payload:{}}],()=>0).id,2);
  assert.throws(()=>chooseChannel([],()=>0),error=>error.getStatus()===503);
});
