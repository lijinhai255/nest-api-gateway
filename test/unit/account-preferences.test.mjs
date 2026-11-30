import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
const root=process.env.ACCOUNT_PREFERENCES_TEST_DIST??'../../dist';
const {administratorAccountPreferencesJSON,ordinaryAccountPreferencesJSON}=await import(`${root}/common/account-preferences.js`);
// 两份fixture均为固定Go真实新账号FinishInsert后的最终setting，不是前端手写菜单默认值。
const ordinary=JSON.parse(readFileSync(new URL('../fixtures/go-ordinary-user-setting.json',import.meta.url),'utf8'));
const administrator=JSON.parse(readFileSync(new URL('../fixtures/go-admin-user-setting.json',import.meta.url),'utf8'));
/** 缺导出先RED；双层JSON逐字比对保留Go admin块/子键顺序与gotify零值。 */
test('administrator defaults equal the exact stored Go role10 golden',()=>{
 assert.equal(typeof administratorAccountPreferencesJSON,'function');
 assert.equal(administratorAccountPreferencesJSON.length,0);
 assert.equal(administratorAccountPreferencesJSON(),JSON.stringify(administrator));
 assert.equal(JSON.parse(administratorAccountPreferencesJSON()).sidebar_modules,administrator.sidebar_modules);
 assert.deepEqual(Object.keys(JSON.parse(administrator.sidebar_modules)),['admin','chat','console','personal']);
 assert.deepEqual(JSON.parse(administrator.sidebar_modules).admin,{channel:true,enabled:true,models:true,redemption:true,setting:false,user:true});
 assert.equal(administrator.gotify_priority,0);
});
/** ordinary原无参签名/每字节输出不随新增Admin helper发生变化。 */
test('ordinary defaults retain their exact original output and have no admin block',()=>{
 assert.equal(ordinaryAccountPreferencesJSON.length,0);
 assert.equal(ordinaryAccountPreferencesJSON(),JSON.stringify(ordinary));
 assert.ok(!Object.hasOwn(JSON.parse(ordinary.sidebar_modules),'admin'));
});
/** 调用结果只逃逸字符串；解析并破坏某次结果不会污染下一账号或另一角色。 */
test('interleaved ordinary and administrator calls have no shared mutable preferences',()=>{
 assert.equal(typeof administratorAccountPreferencesJSON,'function');
 for(const helper of [ordinaryAccountPreferencesJSON,administratorAccountPreferencesJSON]){
  const parsed=JSON.parse(helper()),sidebar=JSON.parse(parsed.sidebar_modules);
  parsed.gotify_priority=99;sidebar.chat.enabled=false;sidebar.console={};sidebar.admin={setting:true};
  parsed.sidebar_modules=JSON.stringify(sidebar);
  assert.equal(ordinaryAccountPreferencesJSON(),JSON.stringify(ordinary));
  assert.equal(administratorAccountPreferencesJSON(),JSON.stringify(administrator));
 }
});
