import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const {parseUserManage,decideUserManage,projectManagedUser}=await import(process.env.USER_MANAGE_PROTOCOL_DIST??'../../dist/modules/users/user-manage.protocol.js');
const golden=JSON.parse(readFileSync(new URL('../fixtures/go-user-manage-golden.json',import.meta.url),'utf8'));
test('manage projection is the genuine production Go zero User, not the target profile',()=>{for(const c of golden.cases)assert.deepEqual(projectManagedUser(c.role,c.status),c.data);});
test('manage input freezes action and positive id, checks Go known types and ignores spoof fields',()=>{const source={id:4,action:'promote',role:100,status:2,quota:999};const parsed=parseUserManage(source);source.id=8;assert.deepEqual(parsed,{userId:4,action:'promote'});for(const input of [{id:0,action:'enable'},{id:-1,action:'enable'},{id:'4',action:'enable'},{id:4,action:3},{id:4,action:'enable',value:'bad'}])assert.throws(()=>parseUserManage(input));});
test('Go target gates distinguish Root protection, hierarchy and action errors before proofs',()=>{
 assert.deepEqual(decideUserManage(100,100,'enable'),{status:1});
 assert.throws(()=>decideUserManage(100,100,'disable'),/Cannot disable super administrator user/);
 assert.throws(()=>decideUserManage(100,100,'demote'),/Cannot demote super administrator user/);
 assert.throws(()=>decideUserManage(10,10,'enable'),/No permission to update/);
 assert.throws(()=>decideUserManage(10,1,'promote'),/Regular administrators/);
 assert.throws(()=>decideUserManage(100,10,'promote'),/already an administrator/);
 assert.throws(()=>decideUserManage(100,1,'demote'),/already a common user/);
 assert.deepEqual(decideUserManage(100,0,'promote'),{role:10});
});
test('whole user-state verification preserves every protected field and rejects silent writes or version drift',async()=>{
 const {assertManagedUserState}=await import(process.env.USER_MANAGE_PROTOCOL_DIST??'../../dist/modules/users/user-manage.protocol.js');
 const before={id:'4',role:10,status:1,auth_version:'7',quota:'211',email:'preserved@example.invalid',setting:'{}',deleted_at:null,created_at:new Date('2026-01-01T00:00:00Z'),updated_at:new Date('2026-01-01T00:00:00Z')};
 const good={...before,role:1,auth_version:'8',updated_at:new Date('2026-02-01T00:00:00Z')};assertManagedUserState(before,good,1,1,8);
 for(const bad of [undefined,{...good,quota:'212'},{...good,setting:'changed'},{...good,auth_version:'9'},{...good,role:100},{...good,deleted_at:new Date()},{...good,extra:'unplanned'}])assert.throws(()=>assertManagedUserState(before,bad,1,1,8));
});
