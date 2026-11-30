import assert from 'node:assert/strict';
import test from 'node:test';
const root=process.env.CHANNEL_AUTHZ_DIST??'../../dist';
const helper=await import(`${root}/modules/plugins/plugin-write-integrity.js`).catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return{};throw error;});
test('plugin planned rows reject suppression, mutated source or nullable/invalid integer coercion',()=>{
 assert.equal(typeof helper.assertPluginStored,'function');
 const expected={id:1,api_version:1,created_at:0,key:'fixture',source:'safe source',source_hash:'fixed',active:true,enabled:true,meta:{a:1},hooks:['ingress']};
 assert.doesNotThrow(()=>helper.assertPluginStored(expected,{...expected,id:'1',created_at:'0'}));
 for(const changed of [undefined,{...expected,source:'secret-corruption-marker'},{...expected,created_at:null},{...expected,id:''},{...expected,enabled:null},{...expected,meta:{a:2}},{...expected,hooks:[]}])assert.throws(()=>helper.assertPluginStored(expected,changed));
});
