import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
const base=process.env.PLUGINS_TEST_DIST??'../../dist';
const {PluginRegistryService}=await import(`${base}/modules/plugins/plugin-registry.service.js`);
/** Go boolValue仅字面true开启；全局task开关不应把'0'/空串当作启用。 */
test('task capability honors literal Go flags while request transforms remain independent',async()=>{
 const registry=new PluginRegistryService({query:async()=>({rows:[]})},{},{}),task={key:'seed3d',version:'1.0.0',source_hash:'a'.repeat(64),layer:'factory',meta:{key:'seed3d',name:'Seed',models:['fixture'],fetchMode:'per_task'},hooks:[]};registry.registerTaskHost(()=>true);registry.factories.set('seed3d',task);
 assert.equal(registry.availableParts(task).task,true);assert.equal(registry.availableParts(task,{TaskPluginEnabled:'true'}).task,true);
 for(const value of ['false','0','','FALSE'])assert.equal(registry.availableParts(task,{TaskPluginEnabled:value}).task,false);
 assert.equal(registry.availableParts({...task,key:'custom',meta:{},hooks:['ingress']},{TaskPluginEnabled:'false'}).transform,true);
 registry.options=async()=>({TaskPluginEnabled:'false'});assert.equal((await registry.list())[0].runtime_status,'disabled');
});
