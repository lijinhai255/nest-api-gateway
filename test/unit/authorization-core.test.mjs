import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
const root=process.env.AUTHORIZATION_TEST_DIST??'../../dist';
const {AuthorizationService,AuthorizationPermissionDenied}=await import(`${root}/modules/authorization/authorization.service.js`);
const {canPermission,effectivePermissions}=await import(`${root}/modules/authorization/permission.policy.js`);
// damaged表示不可解释的p规则；Go角色fastpath无需接触这些事实。
const damaged=[{ptype:'p',subject:'',resource:'channel',action:'read',effect:'broken'}];
/** Go角色阈值先于规则解析：普通用户无论override如何都不能成为管理员。 */
test('source role fastpaths ignore malformed rules for root and members',()=>{
 for(const role of [0,1,9,100,101]){
  assert.equal(canPermission(7,role,{resource:'unknown',action:'unknown'},damaged),role>=100);
  const matrix=effectivePermissions(7,role,damaged);
  assert.ok(Object.values(matrix).flatMap(Object.values).every(value=>value===(role>=100)));
 }
 assert.throws(()=>effectivePermissions(7,10,damaged),/policy/iu);
});
/** service包装层也不能先查询存储再进入纯角色fastpath。 */
test('service root and member capabilities work with unavailable policy storage',async()=>{
 let queries=0;
 const database={dataSource:{},query:async()=>{queries++;throw Error('synthetic policy storage unavailable');}};
 const service=new AuthorizationService(database);
 for(const role of [1,9,100,101]){
  assert.equal(await service.can(7,role,{resource:'unknown',action:'unknown'}),role>=100);
  const matrix=await service.capabilities(7,role);
  assert.ok(Object.values(matrix).flatMap(Object.values).every(value=>value===(role>=100)));
 }
 assert.equal(queries,0);
 await assert.rejects(service.capabilities(7,10),/storage unavailable/iu);
});
/** fastpath不把调用方伪造或已关闭的事务变成合法同池能力。 */
test('fastpaths still reject foreign or inactive optional transactions',async()=>{
 const dataSource={},database={dataSource,query:async()=>{throw Error('must not query');}},service=new AuthorizationService(database);
 for(const runner of [{connection:{},isTransactionActive:true},{connection:dataSource,isTransactionActive:false}]){
  const client={manager:{queryRunner:runner},query:database.query};
  await assert.rejects(service.capabilities(7,100,client),/same-pool active transaction/iu);
  await assert.rejects(service.can(7,1,{resource:'channel',action:'read'},client),/same-pool active transaction/iu);
 }
});
/** 即使空required或Root，protectedTx接口仍不能越过活动事务前置条件。 */
test('protected permission assertion requires an active same-pool transaction',async()=>{
 const service=new AuthorizationService({dataSource:{}});
 assert.equal(typeof service.assertPermissions,'function');
 await assert.rejects(service.assertPermissions({}, {id:7,role:100}, []),/same-pool active transaction/iu);
});
/** 专用错误供未来管理HTTP过滤器按类型识别，不能靠消息字符串误改其它403。 */
test('permission denial has a stable dedicated error without invented codes',()=>{
 assert.equal(typeof AuthorizationPermissionDenied,'function');
 const error=new AuthorizationPermissionDenied();
 assert.equal(error.getStatus(),403);
 assert.deepEqual(error.getResponse(),{success:false,message:'Unauthorized, insufficient privileges'});
});
