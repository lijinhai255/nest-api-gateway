import assert from 'node:assert/strict';
import test from 'node:test';
const root=process.env.CHANNEL_AUTHZ_DIST??'../../dist';
const {ChannelOperationsService}=await import(`${root}/modules/channels/channel-operations.service.js`),{SecretsService}=await import(`${root}/common/secrets.service.js`);
process.env.ENCRYPTION_KEY='a'.repeat(64);
test('ops reads the actual global disable gate and source query intersection without inventing relay retries',async()=>{
 let rows=[];const secrets=new SecretsService(),service=new ChannelOperationsService({query:async()=>({rows})},secrets,{});
 assert.deepEqual(await service.ops({}),{retry_times:0,request_policy:{automatic_disable:false,source:'global'}});
 rows=[{key:'go.option.AutomaticDisableChannelEnabled',value:{ciphertext:secrets.encrypt('true')}}];
 assert.deepEqual(await service.ops({auto_ban:'true'}),{retry_times:0,request_policy:{automatic_disable:true,source:'global_and_channel'}});
 assert.deepEqual(await service.ops({auto_ban:'0'}),{retry_times:0,request_policy:{automatic_disable:false,source:'channel'}});
});
