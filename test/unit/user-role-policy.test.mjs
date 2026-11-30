import assert from 'node:assert/strict';
import test from 'node:test';
const root=process.env.AUTHORIZATION_TEST_DIST??'../../dist';
const {decideUserAction}=await import(`${root}/modules/authorization/user-role.policy.js`);
const facts=(id,role,extra={})=>({id,role,status:1,deletedAt:null,authVersion:1,...extra});
const superuser=facts(1,100),admin=facts(2,10),member=facts(3,1);
/** Go列表不逐项判断目标角色，详情才区分Root例外与普通Admin层级。 */
test('user role contracts separate admin reads target hierarchy and root hard deletion',()=>{
 assert.equal(decideUserAction(admin,undefined,'list').allowed,true);
 assert.equal(decideUserAction(member,undefined,'list').allowed,false);
 assert.equal(decideUserAction(admin,superuser,'detail').allowed,false);
 assert.equal(decideUserAction(admin,admin,'detail').allowed,false);
 assert.equal(decideUserAction(superuser,superuser,'detail').allowed,true);
 assert.equal(decideUserAction(superuser,superuser,'profile_update').allowed,true);
 assert.equal(decideUserAction(superuser,superuser,'hard_delete').allowed,false);
 for(const action of ['disable','demote','soft_delete'])assert.equal(decideUserAction(superuser,superuser,action).allowed,false,action);
});
/** 普通资料不需要proof，权限/凭证变更绑定精确目标；不在纯策略中消费proof。 */
test('profile and creation contracts preserve proof presence and strict creation hierarchy',()=>{
 assert.equal(decideUserAction(admin,member,'profile_update').proof,undefined);
 assert.deepEqual(decideUserAction(admin,member,'profile_update',{passwordChanged:true}).proof,{scope:'admin.user.update',context:{user_id:3}});
 assert.deepEqual(decideUserAction(superuser,admin,'profile_update',{matrixPresent:true}).proof,{scope:'admin.user.update',context:{user_id:2}});
 assert.equal(decideUserAction(admin,member,'profile_update',{matrixPresent:true}).allowed,false);
 assert.equal(decideUserAction(superuser,member,'profile_update',{requestedRole:10}).allowed,false);
 assert.equal(decideUserAction(superuser,member,'profile_update',{requestedRole:0}).allowed,true);
 assert.equal(decideUserAction(admin,undefined,'create',{requestedRole:1}).allowed,true);
 assert.equal(decideUserAction(admin,undefined,'create',{requestedRole:10}).allowed,false);
 assert.deepEqual(decideUserAction(superuser,undefined,'create',{requestedRole:10}).proof,{scope:'admin.user.create',context:{role:10}});
 for(const role of [-1,5,99,100])assert.equal(decideUserAction(superuser,undefined,'create',{requestedRole:role}).allowed,false);
 // role0通过源校验，但持久化default:1的结果留给U1 Go ORM golden；U0不假造nextRole=1。
 assert.equal(decideUserAction(admin,undefined,'create',{requestedRole:0}).allowed,true);
});

/** 安全重置与绑定不能复用错误scope；纯策略不替代尚未接线的业务能力。 */
test('security reset and binding proof contracts retain exact factor and exclusive binding selectors',()=>{
 assert.deepEqual(decideUserAction(admin,member,'factor_reset',{factor:'twofa'}).proof,{scope:'admin.user.2fa.disable',context:{user_id:3}});
 assert.deepEqual(decideUserAction(superuser,superuser,'factor_reset',{factor:'passkey'}).proof,{scope:'admin.user.passkey.reset',context:{user_id:1}});
 assert.equal(decideUserAction(admin,admin,'factor_reset',{factor:'twofa'}).allowed,false);
 assert.deepEqual(decideUserAction(admin,member,'binding_clear',{bindingType:' GitHub '}).proof,{scope:'admin.user.binding.clear',context:{user_id:3,binding_type:'github'}});
 assert.deepEqual(decideUserAction(admin,member,'binding_clear',{providerId:2}).proof,{scope:'admin.user.binding.clear',context:{user_id:3,provider_id:2}});
 assert.equal(decideUserAction(admin,member,'binding_clear',{providerId:2,bindingType:'github'}).allowed,false);
});
/** 四种manage动作和删除必须各自绑定scope，Root也不能触发被禁动作。 */
test('manage transitions bind action and reject already promoted demoted or deleted targets',()=>{
 assert.deepEqual(decideUserAction(superuser,member,'promote'),{allowed:true,reason:'allowed',nextRole:10,proof:{scope:'admin.user.manage',context:{user_id:3,action:'promote'}}});
 assert.equal(decideUserAction(admin,member,'promote').allowed,false);
 assert.equal(decideUserAction(superuser,admin,'promote').allowed,false);
 assert.equal(decideUserAction(superuser,member,'demote').allowed,false);
 assert.equal(decideUserAction(superuser,admin,'demote').nextRole,1);
 for(const action of ['enable','disable'])assert.deepEqual(decideUserAction(admin,member,action).proof,{scope:'admin.user.manage',context:{user_id:3,action}});
 assert.deepEqual(decideUserAction(admin,member,'soft_delete').proof,{scope:'admin.user.delete',context:{user_id:3}});
 assert.equal(decideUserAction(admin,facts(3,1,{deletedAt:'2026-11-30'}),'enable').allowed,false);
 assert.equal(decideUserAction(facts(2,10,{status:2}),member,'disable').allowed,false);
 assert.equal(decideUserAction(superuser,member,'unknown').allowed,false);
});
