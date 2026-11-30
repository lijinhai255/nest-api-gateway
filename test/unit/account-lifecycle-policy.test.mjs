import test from 'node:test';
import assert from 'node:assert/strict';
/** 独立dist允许base+owned冻结编译，不读取其它agent的dist。 */
const root=process.env.ACCOUNT_LIFECYCLE_TEST_DIST??'../../dist';
let policy;
try{policy=await import(`${root}/modules/account-lifecycle/account-lifecycle.policy.js`);}catch(error){if(error.code!=='ERR_MODULE_NOT_FOUND')throw error;}
/** 来源形状只含授权事实，不含钱包、密码或凭证。 */
const actor={id:1,role:100},member={id:7,role:1,deletedAt:null,purgedAt:null},admin={...member,role:10},rootTarget={...member,role:100};
const ready=()=>{assert.ok(policy,'AccountLifecycle policy is not implemented');return policy;};
test('source deletion policy separates manage soft, strict scoped hard and self proof-only preflight',()=>{
 const {preflightAccountDeletion:decide}=ready();
 assert.deepEqual(decide('admin_manage',actor,7,member),{action:'soft_delete',scope:'admin.user.delete',context:{user_id:7}});
 assert.deepEqual(decide('admin_manage',actor,7,{...member,deletedAt:'2026-01-01T00:00:00Z'}),{action:'soft_delete',scope:'admin.user.delete',context:{user_id:7}});
 assert.deepEqual(decide('admin_delete',actor,7,member),{action:'hard_delete',scope:'admin.user.delete',context:{user_id:7}});
 // self Root在宿主proof方法403处理，纯预声明不能抢先变成业务200。
 assert.deepEqual(decide('self',actor,1,{...rootTarget,id:1}),{action:'soft_delete',scope:'account.delete',context:{}});
 assert.throws(()=>decide('admin_manage',actor,7,rootTarget),/Cannot delete super administrator account/);
 assert.throws(()=>decide('admin_delete',actor,7,rootTarget),/No permission to update users of same or higher permission level/);
 assert.throws(()=>decide('admin_delete',actor,7,{...member,deletedAt:'2026-01-01'}),/record not found/);
 assert.throws(()=>decide('admin_delete',actor,7,undefined),/record not found/);
 assert.throws(()=>decide('admin_manage',{id:2,role:10},7,admin),/No permission to update/);
});
test('source missing manage keeps role0 preflight, purged targets are absent, and ID0 never selects first row',()=>{
 const {preflightAccountDeletion:decide,AccountLifecycleBusinessError:BusinessError}=ready();
 assert.equal(decide('admin_manage',actor,7,undefined).action,'soft_delete');
 for(const id of [0,-1,1.5,Number.MAX_SAFE_INTEGER+1,'7'])assert.throws(()=>decide('admin_manage',actor,id,member),BusinessError);
 assert.throws(()=>decide('admin_delete',actor,7,{...member,purgedAt:'2026-01-01'}),/record not found/);
 const translated=new BusinessError('Source text'),plain=new BusinessError('record not found',false);assert.equal(translated.messageKey,'Source text');assert.equal(plain.messageKey,undefined);
});
test('public preflight returns independent frozen proof facts rather than caller references',()=>{
 const {preflightAccountDeletion:decide}=ready(),mutable={...member},decision=decide('admin_manage',actor,7,mutable);mutable.id=99;mutable.role=100;assert.deepEqual(decision.context,{user_id:7});assert.ok(Object.isFrozen(decision));assert.ok(Object.isFrozen(decision.context));
});
