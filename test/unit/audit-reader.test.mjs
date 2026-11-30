import assert from 'node:assert/strict';
import test from 'node:test';
const root=process.env.AUDIT_READER_TEST_DIST??'../../dist';
// 缺模块阶段只让合同断言RED，不把未找到文件冒称运行环境故障。
const api=await import(`${root}/modules/audit-reader/audit-reader.query.js`).catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return{};throw error;});
test('audit reader exports single-statement query and page projection contracts',()=>{
 assert.equal(typeof api.buildAuditReadQuery,'function');assert.equal(typeof api.projectAuditPage,'function');
});
if(api.buildAuditReadQuery){
 const {parseAuditFilter}=await import(`${root}/modules/audit-storage/audit.protocol.js`);
 const filter=parseAuditFilter({},null);
 // 仅Go公开列；私有导入标识与多余驱动列不能被spread到DTO。
 const row={id:'1',event_id:'event-a',user_id:'7',username:'member',actor_role:'1',created_at:'100',category:'operation',action:'user.update',token_ref:'',auth_method:'session',ip:'127.0.0.1',user_agent:'fixture',method:'PUT',route:'/api/user',status:200,success:true,request_id:'request-a',content:'safe',other_json:'{"op":{"action":"user.update"}}',source_fingerprint:'private-marker',source_ordinal:7};
 test('query is parameterized with fixed public columns and no current-owner join',()=>{
  const submitted=parseAuditFilter({username:"x' OR TRUE--",category:'operation',token_ref:'a'.repeat(64),exclude_token_ref:'b'.repeat(64),request_id:'request-id',start_timestamp:'1',end_timestamp:'2',success:'false',p:'2',page_size:'3'},7);
  const plan=api.buildAuditReadQuery(submitted,10);
  assert.match(plan.sql,/filtered AS NOT MATERIALIZED/iu);assert.match(plan.sql,/LEFT JOIN/iu);
  assert.match(plan.sql,/other::text AS other_json/iu);assert.match(plan.sql,/actor_role IN\s*\(1,10\)/iu);
  assert.match(plan.sql,/ORDER BY created_at DESC,event_id DESC/iu);
  assert.doesNotMatch(plan.sql,/source_fingerprint|source_ordinal|JOIN users|SELECT\s+\*/iu);
  assert.ok(!plan.sql.includes('request-id'));assert.ok(!plan.sql.includes("x' OR TRUE"));
  assert.deepEqual(plan.params,[7,'operation','a'.repeat(64),'b'.repeat(64),'request-id','1','2',false,3,3]);
  const rootPlan=api.buildAuditReadQuery(parseAuditFilter({username:"x' OR TRUE--"},null),100);
  assert.doesNotMatch(rootPlan.sql,/actor_role IN/iu);assert.equal(rootPlan.params[0],"x' OR TRUE--");
 });
 test('page projection keeps empty-page totals and lossless Go int64 numbers',()=>{
  const empty=api.projectAuditPage([{total:'99',id:null}],filter,{viewerRole:100,selfUserId:null});
  assert.deepEqual(empty,{items:[],total:99,page:1,page_size:10});
  assert.equal(JSON.stringify(api.projectAuditPage([{total:'9223372036854775807',id:null}],filter,{viewerRole:100,selfUserId:null})), '{"items":[],"total":9223372036854775807,"page":1,"page_size":10}');
  const output=api.projectAuditPage([{...row,total:'1'}],filter,{viewerRole:10,selfUserId:null});
  assert.equal(Object.keys(output.items[0]).length,19);assert.ok(!JSON.stringify(output).includes('private-marker'));
  for(const rows of [[],[{...row,total:'NaN'}],[{...row,total:'0'}],[{...row,total:'1'},{...row,total:'2'}]])assert.throws(()=>api.projectAuditPage(rows,filter,{viewerRole:10,selfUserId:null}));
 });
 test('page metadata failure rejects the entire result and self never trusts a different owner',()=>{
  assert.throws(()=>api.projectAuditPage([{...row,total:'1',other_json:'{"admin_info":{"admin_id":"private-marker"}}'}],filter,{viewerRole:100,selfUserId:null}));
  assert.throws(()=>api.projectAuditPage([{...row,total:'1'}],filter,{viewerRole:100,selfUserId:8}));
 });
 test('even empty pages reject a member global view or a mismatched server owner context',()=>{
  assert.throws(()=>api.buildAuditReadQuery(filter,1));
  assert.throws(()=>api.projectAuditPage([{total:'99',id:null}],filter,{viewerRole:1,selfUserId:null}));
  assert.throws(()=>api.projectAuditPage([{total:'99',id:null}],parseAuditFilter({},7),{viewerRole:100,selfUserId:8}));
 });
}
