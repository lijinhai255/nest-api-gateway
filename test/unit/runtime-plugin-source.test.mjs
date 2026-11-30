import assert from 'node:assert/strict';
import test from 'node:test';
const base=process.env.RUNTIME_PLUGIN_SOURCE_DIST??'../../dist';
const {RuntimePluginSource}=await import(`${base}/modules/pricing/runtime-plugin-source.module.js`);
/** 定价宿主元数据必须使用当前有效pin，并严格受实际任务宿主与全局开关约束。 */
test('runtime pricing bridge exposes effective executable task pins and disabled records only',async()=>{
 let enabled=true,globalEnabled=true;
 const plugin={key:'seed3d',version:'1.0.0',source_hash:'a'.repeat(64),hooks:['extractUsageOnComplete'],meta:{name:'Seed3D',models:['fixture'],usageSchema:{requests:{type:'number'}}}};
 const registry={
  database:{query:async()=>({rows:[{key:'go.option.TaskPluginEnabled',value:{ciphertext:String(globalEnabled)}}]})},secrets:{decrypt:value=>value},
  list:async()=>[{meta:{key:'seed3d'}},{meta:{key:'unsupported'}}],effective:async key=>enabled&&key==='seed3d'?plugin:undefined,
  get:async key=>key==='seed3d'?plugin:{...plugin,key:'unsupported'},availableParts:(value,options)=>({task:value.key==='seed3d'&&options.TaskPluginEnabled!=='false'}),
 };
 const bridge=new RuntimePluginSource(registry),active=await bridge.list();assert.equal(active.length,1);assert.equal(active[0].enabled,true);assert.equal(active[0].sourceHash,plugin.source_hash);assert.equal(active[0].completionUsageRequired,true);assert.deepEqual(active[0].usageSchema,plugin.meta.usageSchema);
 globalEnabled=false;assert.equal((await bridge.list())[0].enabled,false);enabled=false;assert.equal((await bridge.list())[0].enabled,false);
});
