import assert from 'node:assert/strict';
import test from 'node:test';
const root=process.env.SNAPSHOT_JSON_TEST_DIST??'../../dist';
const {parseGoSnapshotJSON}=await import(`${root}/infrastructure/database/go-snapshot-json.js`);

test('private source decoder preserves legacy business number contracts and exact ordinary audit numeric lexemes',()=>{
 const source=parseGoSnapshotJSON('{"top_ups":[{"money":1.2300}],"audit_logs":[{"id":7,"other":{"op":{"params":{"number":0.1,"count":17}}}}]}');
 assert.equal(source.top_ups[0].money,1.23);assert.equal(typeof source.audit_logs[0].id,'number');assert.equal(source.audit_logs[0].other.op.params.number,0.1);assert.equal(JSON.stringify(source.audit_logs[0].other),'{"op":{"params":{"number":0.1,"count":17}}}');
});

test('source boundary rejects audit numbers before a rounded value can obtain a matching but corrupted import receipt',()=>{
 for(const number of ['0.1234567890123456789','9223372036854775807','9007199254740992','1e400','1.00','1e3','-0']){
  const input='{"audit_logs":[{"id":7,"other":{"op":{"params":{"number":'+number+'}}}}]}';assert.throws(()=>parseGoSnapshotJSON(input),{message:'Go audit snapshot requires an exact numeric representation'});
 }
 assert.throws(()=>parseGoSnapshotJSON('{"audit_logs":[{"id":9223372036854775807}]}'));
});

test('metadata supplied as original JSON text retains decimal and signed-int64 digits without changing other source tables',()=>{
 const metadata='{"op":{"params":{"decimal":0.1234567890123456789,"integer":9223372036854775807}}}',source=parseGoSnapshotJSON(JSON.stringify({audit_logs:[{id:7,other:metadata}],channels:[{id:9,priority:0}]}));
 assert.equal(source.audit_logs[0].other,metadata);assert.equal(source.channels[0].id,9);assert.equal(typeof source.channels[0].id,'number');
 assert.throws(()=>parseGoSnapshotJSON('bad-private-source'),{message:'Invalid Go snapshot JSON'});
});
