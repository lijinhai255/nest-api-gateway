import assert from 'node:assert/strict';
import test from 'node:test';
const root=process.env.CHANNEL_AUTHZ_DIST??'../../dist';
const {RequestProcessingService}=await import(`${root}/modules/request-processing/request-processing.service.js`);
test('Go typed instance projection drops unknown outer fields while only Root receives private config',async()=>{
 const instance={id:'fixture',name:'Fixture',plugin:'missing',enabled:false,global:false,groups:[],models:[],config:{secret:'config-marker'},unknownSecret:'outside-config-marker'};
 const service=new RequestProcessingService({registry:{options:async()=>({'request_plugin_setting.instances':JSON.stringify([instance])})}},{});
 const limited=await service.list(10);assert.equal(JSON.stringify(limited).includes('outside-config-marker'),false);assert.equal(JSON.stringify(limited).includes('config-marker'),false);assert.equal(limited.instances[0].config,null);
 const full=await service.list(100);assert.equal(full.instances[0].config.secret,'config-marker');assert.equal(Object.hasOwn(full.instances[0],'unknownSecret'),false);
});
