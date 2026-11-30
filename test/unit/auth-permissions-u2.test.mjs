import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
const root=process.env.AUTH_U2_TEST_DIST??'../../dist';
const {AuthService}=await import(`${root}/modules/auth/auth.service.js`);
const {AuthorizationService}=await import(`${root}/modules/authorization/authorization.service.js`);
const {accessTokenCatalog,accessTokenScopeDictionary,normalizeTokenScopes}=await import(`${root}/modules/security/access-token-policy.js`);
process.env.PUBLIC_ORIGIN='http://127.0.0.1:5173';
// 合成用户不对应实际账号，内部哨兵不准进入公开权限资料。
const row={id:7,username:'admin',display_name:'Admin',role:10,status:1,quota:0,used_quota:0,request_count:0,aff_count:0,aff_quota:0,aff_history_quota:0,group_name:'default',setting:'{}',remark:'private-marker',password_hash:'private-secret'};
const rule=(resource,action,effect='allow')=>({ptype:'p',subject:'user:7',resource,action,effect,legacyScope:'',legacyExtra:'',sourceOrdinal:null});
/** 同步基础序列化不伪造Root能力；异步投影只从真实规则快照构造安全矩阵。 */
test('async self projection observes each policy snapshot and preserves the synchronous whitelist',async()=>{
 let rules=[rule('audit','read'),rule('channel','write','deny')],reads=0;
 const db={query:async()=>{reads++;return{rows:rules};}};
 const auth=new AuthService(db,{},{},{},{},{},new AuthorizationService(db));
 assert.deepEqual(auth.serializeUser({...row,role:100}).permissions.admin_permissions,{});
 assert.equal(typeof auth.projectSelfUser,'function');
 const first=await auth.projectSelfUser(row);
 assert.equal(first.permissions.admin_permissions.audit.read,true);assert.equal(first.permissions.admin_permissions.channel.write,false);
 rules=[rule('task_plugin','bind')];const second=await auth.projectSelfUser(row);
 assert.equal(second.permissions.admin_permissions.audit.read,false);assert.equal(second.permissions.admin_permissions.task_plugin.bind,true);assert.equal(reads,2);
 assert.equal(first.remark,undefined);assert.equal(first.password_hash,undefined);assert.equal(JSON.stringify(first).includes('user:7'),false);
});
/** catalog按实时有效矩阵过滤，字典独立完整；不能把当前矩阵变成token原grant。 */
test('PAT dynamic resource catalog uses current matrix and keeps source order and errors',()=>{
 const matrix={audit:{read:true},channel:{read:false,operate:true,write:false,sensitive_write:true,secret_view:true},task_plugin:{bind:true}};
 const groups=accessTokenCatalog(10,matrix),admin=groups.find(g=>g.group==='admin');
 assert.deepEqual(admin.resources.slice(-3).map(r=>r.resource),['audit','channel','task_plugin']);
 assert.deepEqual(admin.resources.find(r=>r.resource==='channel').actions.map(a=>a.action),['operate','sensitive_write','secret_view']);
 assert.deepEqual(normalizeTokenScopes(['task_plugin:bind','audit:read','channel:secret_view'],10,matrix),['audit:read','channel:secret_view','task_plugin:bind']);
 assert.throws(()=>normalizeTokenScopes(['channel:write'],10,matrix),e=>e.getResponse().code==='ACCESS_TOKEN_SCOPE_FORBIDDEN');
 assert.throws(()=>normalizeTokenScopes(['future:read'],10,matrix),e=>e.getResponse().code==='ACCESS_TOKEN_SCOPE_INVALID');
 assert.equal(accessTokenScopeDictionary().find(r=>r.resource==='channel').actions.length,5);
 assert.equal(accessTokenCatalog(1,matrix).some(g=>g.group==='admin'),false);
});
/** Root同期Reader仅声明Go精确GET入口，scope声明不伪造宿主或放开未实现子路由。 */
test('Audit PAT declarations distinguish global audit-read from owned usage-read',async()=>{
 const {accessTokenRouteRule}=await import(`${root}/modules/security/access-token-policy.js`);
 assert.deepEqual(accessTokenRouteRule({method:'GET',path:'/api/audit'}),{kind:'scope',scope:'audit:read'});
 assert.deepEqual(accessTokenRouteRule({method:'GET',path:'/api/audit/self'}),{kind:'scope',scope:'usage:read'});
 assert.equal(accessTokenRouteRule({method:'POST',path:'/api/audit'}),undefined);
 assert.equal(accessTokenRouteRule({method:'GET',path:'/api/audit/export'}),undefined);
});
