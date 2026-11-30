import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
// root必须是本域编译目录，RED时旧实现没有解析合同模块。
const root=process.env.USER_ADMIN_TEST_DIST??'../../dist';
const {ordinaryAccountPreferencesJSON}=await import(`${root}/common/account-preferences.js`);
const {parseAdminUserForm,parseAdminUserQuery,UserAdministrationError}=await import(`${root}/modules/users/user-admin.input.js`);

test('Go ordinary user forms trim names normalize create role0 and preserve map update empty values',()=>{
 const created=parseAdminUserForm({username:'  单字  ',password:'12345678',quota:999,status:2,group:'ignored',email:'ignored@example.invalid'},'create');
 assert.equal(created.username,'单字');assert.equal(created.role,0);assert.equal(created.group,'default');assert.equal(created.displayName,'单字');assert.equal(created.password,'12345678');assert.equal(created.matrixPresent,false);
 const updated=parseAdminUserForm({id:7,username:'  单字  ',role:0,quota:-99,group:null,password:''},'update');
 assert.equal(updated.userId,7);assert.equal(updated.group,'');assert.equal(updated.displayName,'');assert.equal(updated.remark,'');assert.equal(updated.role,0);assert.equal(updated.password,'');
 assert.equal(parseAdminUserForm({id:7,username:'name',admin_permissions:{}},'update').matrixPresent,true);
 assert.equal(parseAdminUserForm({id:7,username:'name',admin_permissions:null},'update').matrixPresent,false);
});

test('Go user form limits count code points and reject typed known-field failures without accepting client money',()=>{
 assert.equal(parseAdminUserForm({username:'😀'.repeat(20),password:'密码'.repeat(4)},'create').username,'😀'.repeat(20));
 for(const body of [{username:'',password:'12345678'},{username:'x'.repeat(21),password:'12345678'},{username:'ok',password:'short'},{username:'ok',password:'12345678',role:'1'},{username:'ok',password:'12345678',quota:'100'},{username:'ok',password:'12345678',display_name:'x'.repeat(21)},{username:'ok',password:'12345678',email:'x'.repeat(51)},{username:'ok',password:'12345678',admin_permissions:{channel:{write:'true'}}}])assert.throws(()=>parseAdminUserForm(body,'create'),UserAdministrationError);
 assert.throws(()=>parseAdminUserForm({id:1,display_name:'x'},'update'),UserAdministrationError);
});

test('Go search parsing ignores invalid numeric filters and sorts safely before bounded pagination',()=>{
 const parsed=parseAdminUserQuery({p:'0',ps:'2',role:'bad',status:'-1',sort_by:' quota ',sort_order:'ASC',keyword:'+7'},true);
 assert.deepEqual(parsed,{page:1,pageSize:2,offset:0,sortColumn:'quota',sortDirection:'ASC',keyword:'+7',keywordId:7,group:'',role:undefined,status:-1});
 assert.equal(parseAdminUserQuery({role:'99',status:'bad'},true).role,99);
 assert.equal(parseAdminUserQuery({sort_by:'id;drop',sort_order:'asc'},false).sortDirection,'DESC');
 assert.equal(parseAdminUserQuery({page_size:'1000'},false).pageSize,100);
 assert.equal(parseAdminUserQuery({p:'2',page_size:'2',ps:'3',size:'4'},false).offset,2);
 assert.equal(parseAdminUserQuery({keyword:'1 OR 1=1'},true).keywordId,undefined);
 assert.equal(parseAdminUserQuery({keyword:'1',group:'custom',role:'10'},false).keyword,'');
});


test('ordinary new-account preferences equal the actual Go FinishInsert golden',()=>{
 const expected=JSON.parse(readFileSync(new URL('../fixtures/go-ordinary-user-setting.json',import.meta.url),'utf8'));
 assert.deepEqual(JSON.parse(ordinaryAccountPreferencesJSON()),expected);
 assert.equal(ordinaryAccountPreferencesJSON(),JSON.stringify(expected));
 assert.ok(!Object.hasOwn(JSON.parse(expected.sidebar_modules),'admin'));
});
