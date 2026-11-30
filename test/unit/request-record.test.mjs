import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
const root=process.env.RELAY_PLUGIN_DIST??'../../dist';
const {RequestProcessingService}=await import(`${root}/modules/request-processing/request-processing.service.js`);
/** 日志只保存已验证去敏记录/步骤，绝不把plan.body、配置或header值带进PG。 */
test('request plugin log metadata contains bounded public records and administrator steps only',async()=>{
 assert.equal(typeof RequestProcessingService.prototype.record,'function');const queries=[];const service=new RequestProcessingService({registry:{database:{query:async(sql,params)=>{queries.push({sql,params});return{rows:[],rowCount:1};}}}},{});const plan={result:()=>({body:{messages:[{content:'original-private-input'}]},headers:{set:{'X-Secret':'private-business-header'}},record:[{plugin:'safe',name:{en:'Safe'},stage:'outbound',changes:[{op:'replace',path:'messages[0].content',type:'string',length:24}],headers:{set:['X-Secret'],remove:[]}}],steps:[{instance:'safe',name:'Safe',plugin:'safe',version:'1.0.0',stage:'outbound',action:'continue',effects:1,duration_ms:2}]})};assert.equal(await service.record('12345678-1234-1234-1234-123456789abc',plan),true);assert.equal(queries.length,1);const value=JSON.parse(queries[0].params[1]);assert.equal(value.request_plugins[0].changes[0].length,24);assert.equal(value.admin_info.request_plugins[0].effects,1);assert.ok(!JSON.stringify(queries).includes('original-private-input'));assert.ok(!JSON.stringify(queries).includes('private-business-header'));assert.ok(queries[0].sql.includes('usage_logs'));assert.ok(queries[0].sql.includes('request_id=$1'));
});
/** 不存在金融日志不伪称写入成功；错误输入也不能被当任意JSON更新器。 */
test('request plugin logging validates request identity and reports an absent usage log',async()=>{
 assert.equal(typeof RequestProcessingService.prototype.record,'function');const service=new RequestProcessingService({registry:{database:{query:async()=>({rows:[],rowCount:0})}}},{});await assert.rejects(service.record('not-a-uuid',{result:()=>({record:[],steps:[]})}));assert.equal(await service.record('12345678-1234-1234-1234-123456789abc',{result:()=>({record:[],steps:[]})}),false);
});
