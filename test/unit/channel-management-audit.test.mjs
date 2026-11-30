import assert from 'node:assert/strict';
import test from 'node:test';
const root=process.env.CHANNEL_AUTHZ_DIST??'../../dist';
const {ChannelManagementAuditService,channelAuditResult}=await import(`${root}/modules/channels/channel-management-audit.service.js`),{ChannelBusinessRejected}=await import(`${root}/modules/channels/channel-business-error.js`);
const identity=()=>({user:{id:7,username:'admission-name',role:10},sessionId:'fixture-session',credentialKind:'access_token'}),request=()=>({ip:'127.0.0.1',method:'PUT',params:{id:'41'},headers:{'user-agent':'fixture-agent',authorization:'credential-marker'},originalUrl:'/api/channel?secret=must-not-copy'});
test('management audit freezes admission actor and records safe source facts without adding DTO fields',async()=>{
 const events=[],service=new ChannelManagementAuditService({recordAfterCommit:async event=>events.push(event)}),actor=identity(),result={key:'private-return-marker'};
 assert.equal(await service.run(request(),'/api/channel/:id',actor,async()=>{actor.user.username='changed-after-admission';return channelAuditResult(result,'channel.key_view',{id:41,name:'channel-name'});}),result);
 assert.deepEqual(Object.keys(result),['key']);assert.equal(events.length,1);assert.equal(events[0].other.admin_info.admin_username,'admission-name');assert.equal(events[0].actor.authMethod,'access_token');assert.equal(events[0].tokenRef,undefined);assert.equal(Object.hasOwn(events[0].other,'audit_info'),false);
 for(const marker of ['private-return-marker','credential-marker','must-not-copy'])assert.equal(JSON.stringify(events).includes(marker),false);
});
test('source generic fallback keeps HTTP200 business false and original thrown error identity without copying it',async()=>{
 const events=[],service=new ChannelManagementAuditService({recordAfterCommit:async event=>events.push(event)}),error=new ChannelBusinessRejected('bind');
 await assert.rejects(service.run(request(),'/api/channel/',identity(),async()=>{throw error;}),value=>value===error);assert.equal(events[0].status,200);assert.equal(events[0].success,false);assert.equal(events[0].action,'generic');assert.deepEqual(events[0].other.op.params,{method:'PUT',route:'/api/channel/'});
 await service.run(request(),'/api/plugin/task/:id',identity(),async()=>({success:false,message:'private-error-marker'}));assert.equal(events[1].success,false);assert.equal(events[1].status,200);assert.equal(JSON.stringify(events).includes('private-error-marker'),false);
});
test('neither writer failure nor optional postcommit fact construction can turn one committed action into a retryable failure',async()=>{
 let calls=0;const service=new ChannelManagementAuditService({recordAfterCommit:async()=>{throw new Error('private-driver-marker');}}),result={id:41};
 assert.equal(await service.run(request(),'/api/channel/',identity(),async()=>{calls++;return result;}),result);
 assert.equal(await service.run(request(),'/api/channel/',identity(),async()=>{calls++;return result;},()=>{throw new Error('postcommit fact failure');}),result);assert.equal(calls,2);
});
