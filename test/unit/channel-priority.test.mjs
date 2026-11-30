import assert from 'node:assert/strict';
import test from 'node:test';
// root 指向本次隔离构建；缺少实现由首个断言报告。
const root = process.env.CHANNEL_PARITY_DIST ?? '../../dist';
const { planPriorityMove } = await import(`${root}/modules/channels/channel-priority.js`).catch(error=>{ if(error.code==='ERR_MODULE_NOT_FOUND')return {}; throw error; });
test('exports the Go-compatible priority planner',()=>assert.equal(typeof planPriorityMove,'function'));
// cases 对照Go model/channel_priority_test.go，覆盖最小位移、同层和安全边界。
const cases = [
  ['midpoint',[100,80,0],3,2,'before',{3:90}],
  ['top preserves peers',[0,0,0],3,1,'before',{3:10}],
  ['bottom',[0,0,0],1,3,'after',{1:-10}],
  ['same tier',[100,80,0],3,2,'same',{3:80}],
  ['same slot',[100,80,0],2,1,'after',{}],
  ['same tier no op',[0,0],1,2,'same',{}],
  ['shift smaller upper tier',[100,99,99,0],4,2,'before',{1:101,4:100}],
  ['shift smaller lower tier',[100,100,99,0],4,3,'before',{3:98,4:99}],
  ['shift adjacent tiers',[102,101,100,99,0],5,3,'after',{4:98,5:99}],
  ['upper safe bound',[Number.MAX_SAFE_INTEGER,0],2,1,'before',{1:Number.MAX_SAFE_INTEGER-1,2:Number.MAX_SAFE_INTEGER}],
  ['lower safe bound',[-Number.MAX_SAFE_INTEGER,0],2,1,'after',{1:-Number.MAX_SAFE_INTEGER+1,2:-Number.MAX_SAFE_INTEGER}],
];
for(const [name,priorities,id,target_id,position,want] of cases)test(name,{skip:!planPriorityMove},()=>{
  const result=planPriorityMove(priorities.map((priority,i)=>({id:i+1,priority})),{id,target_id,position});
  assert.deepEqual(Object.fromEntries(result.map(change=>[change.id,change.priority])),want);
});
test('undo preserves null and rejects stale previous values',{skip:!planPriorityMove},()=>{
  assert.deepEqual(planPriorityMove([{id:1,priority:10}],{restore:[{id:1,previous:10,priority:null}]}),[{id:1,previous:10,priority:null}]);
  assert.throws(()=>planPriorityMove([{id:1,priority:10}],{restore:[{id:1,previous:9,priority:null}]}),error=>error.getStatus()===409);
});
