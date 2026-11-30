import assert from 'node:assert/strict';
import test from 'node:test';
const root=process.env.CHANNEL_AUTHZ_DIST??'../../dist';
const {assertChannelStored}=await import(`${root}/modules/channels/channel-write-integrity.js`);
test('nullable channel integer columns require an actual integer number or PG integer string without coercing null empty or booleans',()=>{
 for(const priority of [null,undefined,'',false,true,' ','0e0','0.0',{},[],Number.NaN,Number.POSITIVE_INFINITY])assert.throws(()=>assertChannelStored({priority:0},{priority}),/mismatch/,String(priority));
 for(const priority of [0,'0'])assert.doesNotThrow(()=>assertChannelStored({priority:0},{priority}));
 assert.doesNotThrow(()=>assertChannelStored({priority:-3},{priority:'-3'}));assert.doesNotThrow(()=>assertChannelStored({priority:null},{priority:null}));assert.throws(()=>assertChannelStored({priority:null},{priority:0}),/mismatch/);
 for(const priority of ['',false,true])assert.throws(()=>assertChannelStored({priority},{priority:0}),/mismatch/);
});
