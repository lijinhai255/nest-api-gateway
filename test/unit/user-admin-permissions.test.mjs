import assert from 'node:assert/strict';
import test from 'node:test';
const root=process.env.USER_U2_TEST_DIST??'../../dist';
const {parseAdminUserForm}=await import(`${root}/modules/users/user-admin.input.js`);
const {recordUserManagementAudit,userManagementActor}=await import(`${root}/modules/users/user-admin.audit.js`);
/** 期待值取Go common.Unmarshal真实model.User typed map黄金，不把null布尔当未提交。 */
test('management form snapshots distinguish nil, empty resources and Go null booleans',()=>{
 for(const permissions of [undefined,null])assert.equal(parseAdminUserForm({id:7,username:'target',admin_permissions:permissions},'update').matrixPresent,false);
 const original={channel:{read:null,write:false,secret_view:true},audit:null,future:{action:null}},form=parseAdminUserForm({id:7,username:'target',admin_permissions:original},'update');
 assert.equal(form.matrixPresent,true);assert.deepEqual(form.adminPermissions,{channel:{read:false,write:false,secret_view:true},audit:null,future:{action:false}});
 original.channel.write=true;original.future.action=true;assert.equal(form.adminPermissions.channel.write,false);assert.equal(form.adminPermissions.future.action,false);
 assert.deepEqual(parseAdminUserForm({id:7,username:'target',admin_permissions:{}},'update').adminPermissions,{});
});
/** Go Update StructExceptPassword后先消费proof，长度错误不能在此解析器提前吞掉proof。 */
test('update passwords preserve source post-proof length validation while create stays bounded',()=>{
 for(const password of ['short','x'.repeat(129)]){
  assert.equal(parseAdminUserForm({id:7,username:'target',password},'update').password,password);
  assert.throws(()=>parseAdminUserForm({username:'target',password},'create'));
 }
});
/** 数据库仅为此纯producer测试提供已消费proof元数据；真实提交/故障另由HTTP+PG覆盖。 */
test('modern user audit uses actor ownership and explicit proof flags without target username or credential spread',async()=>{
 const events=[],database={query:async sql=>sql.includes('FROM auth_proofs')?{rows:[{method:'password'}],rowCount:1}:{rows:[{id:1}],rowCount:1}};
 const actor=userManagementActor({user:{id:1,username:'entry-operator',role:100},credentialKind:'session'}),request={requestId:'request-fixture',ip:'127.0.0.1',userAgent:'fixture',method:'PUT',route:'/api/user/'};
 await recordUserManagementAudit(database,{actor,action:'user.update',targetUserId:7,username:'target-old-name',proofHash:'a'.repeat(64),passwordReset:false,adminPermissionsUpdated:true},{writer:{recordAfterCommit:async event=>events.push(event)},request});
 assert.equal(events.length,1);assert.equal(events[0].actor.id,1);assert.equal(events[0].username,undefined);
 assert.deepEqual(events[0].other.op.params,{username:'target-old-name',id:7,target_user_id:7,verification_method:'password',password_reset:false,admin_permissions_updated:true});
 assert.ok(!JSON.stringify(events).includes('a'.repeat(64)));assert.equal(events[0].other.admin_info.admin_username,'entry-operator');
});
