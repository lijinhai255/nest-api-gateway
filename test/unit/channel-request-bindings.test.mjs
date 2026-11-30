import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
const root=process.env.RELAY_PLUGIN_DIST??'../../dist';
const {settingsSupported}=await import(`${root}/modules/channels/channel.input.js`);
/** 与Go表单一样拒绝重复/类型错误绑定，其它未实现setting仍不能借此放行。 */
test('channel settings admit validated request instance bindings without permitting other plugin capabilities',()=>{
 assert.doesNotThrow(()=>settingsSupported({request_plugins:['first','second']},{},1));assert.doesNotThrow(()=>settingsSupported({request_plugins:null},{},1));for(const value of [['duplicate','duplicate'],[''],[3],'first',Array.from({length:1001},(_,index)=>'id'+index)])assert.throws(()=>settingsSupported({request_plugins:value},{},1),error=>error.getStatus?.()===400);assert.throws(()=>settingsSupported({request_plugins:['valid'],proxy:'http://unknown.invalid'},{},1),error=>error.getStatus?.()===501);
});
