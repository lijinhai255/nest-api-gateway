import assert from 'node:assert/strict';
import test from 'node:test';
const root=process.env.AUTHORIZATION_TEST_DIST??'../../dist';
const {effectivePermissions,canPermission,userOverridePolicies}=await import(`${root}/modules/authorization/permission.policy.js`);
const {permissionCatalog,authorizationRoles}=await import(`${root}/modules/authorization/permission.catalog.js`);
const row=(subject,resource,action,effect='allow',extra={})=>({ptype:'p',subject,resource,action,effect,legacyScope:'',legacyExtra:'',sourceOrdinal:0,...extra});
const baseline=[row('role:admin','channel','read'),row('role:admin','channel','operate'),row('role:admin','channel','write')];
/** 合同目录与缺省能力来自Go，不创造user CRUD资源或自定义角色。 */
test('catalog and roles preserve the source seven actions and return independent data',()=>{
 assert.equal(permissionCatalog().flatMap(resource=>resource.actions).length,7);
 assert.deepEqual(authorizationRoles().map(role=>role.key),['root','admin']);
 const catalog=permissionCatalog();catalog[0].actions.length=0;assert.equal(permissionCatalog().flatMap(resource=>resource.actions).length,7);
 assert.deepEqual(effectivePermissions(7,10,baseline),{audit:{read:false},channel:{read:true,operate:true,write:true,sensitive_write:false,secret_view:false},task_plugin:{bind:false}});
 assert.equal(canPermission(7,1,{resource:'channel',action:'read'},[...baseline,row('user:7','channel','read')]),false);
 assert.equal(canPermission(7,100,{resource:'unknown',action:'unknown'},[]),true);
 assert.equal(canPermission(7,10,{resource:'unknown',action:'unknown'},baseline),false);
});
/** 用户规则优先，同subject deny胜allow；无关用户和旧scope不可扩大权限。 */
test('deny precedence and legacy rules never fall through to permissive admin defaults',()=>{
 const rows=[...baseline,row('user:8','channel','sensitive_write'),row('user:7','channel','write','deny'),row('user:7','channel','write'),row('user:7','channel','read','allow',{legacyScope:'own'}),row('role:admin','channel','operate','allow',{legacyExtra:'legacy'})];
 const caps=effectivePermissions(7,10,rows);assert.equal(caps.channel.write,false);assert.equal(caps.channel.read,false);assert.equal(caps.channel.operate,false);assert.equal(caps.channel.sensitive_write,false);
 assert.equal(canPermission(7,100,{resource:'channel',action:'write'},rows),true);
 assert.equal(canPermission(7,10,{resource:'channel',action:'read'},[...baseline,row('user:7','channel','read','',{legacyScope:'all'})]),true);
 assert.throws(()=>effectivePermissions(7,10,[...baseline,row('user:7','channel','read','bogus')]),/policy/iu);
 assert.throws(()=>effectivePermissions(7,10,[row('','channel','read')]),/policy/iu);
});
/** 每resource替换只保存偏离当前Admin role baseline的项，不把完整矩阵固化为grant。 */
test('override preparation ignores unknown fields preserves false denies and handles resource null',()=>{
 assert.deepEqual(userOverridePolicies('channel',{read:true,write:false,sensitive_write:true,unknown:true},baseline),[{resource:'channel',action:'sensitive_write',effect:'allow'},{resource:'channel',action:'write',effect:'deny'}]);
 assert.deepEqual(userOverridePolicies('channel',null,baseline),[]);
 assert.deepEqual(userOverridePolicies('unknown',{read:true},baseline),[]);
 assert.deepEqual(userOverridePolicies('channel',{read:true},[...baseline,row('role:admin','channel','read','deny')]),[{resource:'channel',action:'read',effect:'allow'}]);
});
