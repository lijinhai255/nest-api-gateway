import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Pool } from 'pg';
import { NestFactory } from '@nestjs/core';

// compiledRoot 使用独立目录，测试结束只清理本次随机schema。
const compiledRoot=process.env.CHANNEL_PARITY_DIST??'../../dist';
test('channel Go parity preserves imported config and implements console operations',async suite=>{
  const sourceURL=process.env.DATABASE_URL; assert.ok(sourceURL);
  const schema=`channel_parity_${randomUUID().replaceAll('-','')}`;
  const admin=new Pool({connectionString:sourceURL}); await admin.query(`CREATE SCHEMA "${schema}"`);
  const scoped=new URL(sourceURL);scoped.searchParams.set('options',`-c search_path=${schema}`);process.env.DATABASE_URL=scoped.href;
  process.env.PUBLIC_ORIGIN='http://127.0.0.1:5173';process.env.CHANNEL_ALLOWED_HOSTS='127.0.0.1';process.env.ENCRYPTION_KEY??='cd'.repeat(32);
  const fixture=createServer(async(req,res)=>{if(req.url.endsWith('/models'))return res.end(JSON.stringify(req.url.startsWith('/v1beta')?{models:[{name:'models/gemini-fixture'}]}:{data:[{id:'fixture'}]}));res.end(JSON.stringify({choices:[{message:{content:'OK'}}],usage:{prompt_tokens:1,completion_tokens:1}}));});
  await new Promise(resolve=>fixture.listen(0,'127.0.0.1',resolve));
  const upstream=`http://127.0.0.1:${fixture.address().port}`;
  const {ChannelsModule}=await import(`${compiledRoot}/modules/channels/channels.module.js`);
  const {ApiErrorFilter}=await import(`${compiledRoot}/common/api-error.filter.js`);
  const app=await NestFactory.create(ChannelsModule,{logger:false});app.useGlobalFilters(new ApiErrorFilter());
  try{
    await app.listen(0,'127.0.0.1');const base=await app.getUrl();let token;
    const password='Go parity root passphrase!';
    const request=async(url,{method='GET',body}={})=>{const r=await fetch(base+url,{method,headers:{'content-type':'application/json',...(token?{authorization:`Bearer ${token}`}:{})},body:body===undefined?undefined:JSON.stringify(body)});return{status:r.status,body:await r.json()};};
    await request('/api/setup',{method:'POST',body:{username:'root',password,confirmPassword:password}});
    token=(await request('/api/user/login',{method:'POST',body:{username:'root',password}})).body.data.access_token;
    const channel={type:1,name:'base',base_url:upstream+'/v1',key:'fixture-secret',models:'fixture',group:'default',priority:0};
    const baseIds=[];for(let i=0;i<3;i++)baseIds.push((await request('/api/channel',{method:'POST',body:{mode:'single',channel:{...channel,name:'base-'+i}}})).body.data.ids[0]);
    const {ChannelService}=await import(`${compiledRoot}/modules/channels/channel.service.js`);const channels=app.get(ChannelService);
    await suite.test('preserves four imported types, non-default group and applied overrides',async()=>{
      for(const type of [1,24,26,45]){
        const input={...channel,type,name:`vendor-${type}`,base_url:upstream,group:'aiflow-seed-lite-test',model_mapping:'{"fixture":"mapped"}',setting:'{"thinking_to_content":false,"proxy":"","system_prompt":""}',settings:'{"upstream_model_update_check_enabled":false,"upstream_model_update_last_detected_models":[]}',param_override:type===1?' {"operations":[{"mode":"delete","path":"temperature"}]}':'{"thinking":{"type":"disabled"}}'};
        const response=await request('/api/channel',{method:'POST',body:{mode:'single',channel:input}});assert.equal(response.status,200,JSON.stringify(response.body));
        const saved=(await request(`/api/channel/${response.body.data.ids[0]}`)).body.data;
        assert.equal(saved.type,type);assert.equal(saved.group,input.group);assert.deepEqual(JSON.parse(saved.setting),JSON.parse(input.setting));assert.deepEqual(JSON.parse(saved.param_override),JSON.parse(input.param_override));
      }
      const selected=await channels.select('fixture','aiflow-seed-lite-test');assert.equal(selected.groups[0],'aiflow-seed-lite-test');assert.ok([1,24,26,45].includes(selected.type));
      await assert.rejects(channels.select('fixture','nonexistent'),error=>error.getStatus()===503);
    });
    await suite.test('ops and unsaved model discovery use actual adapter contracts',async()=>{
      const ops=await request('/api/channel/ops');assert.equal(ops.status,200);assert.equal(ops.body.data.retry_times,0);assert.equal(typeof ops.body.data.request_policy.automatic_disable,'boolean');
      const models=await request('/api/channel/fetch_models',{method:'POST',body:{type:24,base_url:upstream,key:'fixture-secret'}});assert.equal(models.status,200,JSON.stringify(models.body));assert.deepEqual(models.body.data,['gemini-fixture']);
      const saved=await request('/api/channel/fetch_models',{method:'POST',body:{type:1,base_url:upstream+'/v1',channel_id:baseIds[0]}});assert.deepEqual(saved.body.data,['fixture']);
    });
    await suite.test('priority preview commit stale conflict and undo match Go',async()=>{
      const original=await request('/api/channel/priority/order');assert.equal(original.status,200,JSON.stringify(original.body));
      const move={revision:original.body.data.revision,id:baseIds[2],target_id:baseIds[0],position:'before'};
      const preview=await request('/api/channel/priority/reorder',{method:'POST',body:{...move,preview:true}});assert.equal(preview.status,200);assert.equal((await channels.get(baseIds[2])).priority,0);
      const applied=await request('/api/channel/priority/reorder',{method:'POST',body:move});assert.equal(applied.status,200);assert.deepEqual(applied.body.data,preview.body.data);assert.equal((await request('/api/channel/priority/reorder',{method:'POST',body:move})).status,409);
      const undo={revision:applied.body.data.revision,restore:applied.body.data.changes.map(c=>({id:c.id,previous:c.priority,priority:c.previous}))};
      const restored=await request('/api/channel/priority/reorder',{method:'POST',body:undo});assert.equal(restored.status,200);assert.equal(restored.body.data.revision,original.body.data.revision);
    });
    await suite.test('batch status tag filtering copy delete and disabled cleanup are real writes',async()=>{
      const tagged=await request('/api/channel/batch/tag',{method:'POST',body:{ids:baseIds,tag:'group-tag'}});assert.equal(tagged.status,200);assert.equal(tagged.body.data,3);
      const grouped=await request('/api/channel?tag_mode=true');assert.equal(grouped.body.data.total,1);assert.equal(grouped.body.data.items.length,3);
      assert.equal((await request('/api/channel/search?tag=group-tag')).body.data.total,3);
      assert.equal((await request('/api/channel/tag/models?tag=group-tag')).body.data,'fixture');
      assert.equal((await request('/api/channel/tag/disabled',{method:'POST',body:{tag:'group-tag'}})).body.data,3);
      assert.equal((await request('/api/channel/tag/enabled',{method:'POST',body:{tag:'group-tag'}})).body.data,3);
      const edited=await request('/api/channel/tag',{method:'PUT',body:{tag:'group-tag',new_tag:'new-tag',priority:7,weight:20,model_mapping:'{"fixture":"mapped"}'}});assert.equal(edited.status,200,JSON.stringify(edited.body));
      assert.equal((await channels.get(baseIds[0])).tag,'new-tag');assert.equal((await channels.get(baseIds[0])).priority,7);
      const copied=await request(`/api/channel/copy/${baseIds[0]}?suffix=_copy`,{method:'POST'});assert.equal(copied.status,200);assert.equal((await channels.get(copied.body.data.id)).name,'base-0_copy');
      const disabled=await request('/api/channel/status/batch',{method:'POST',body:{ids:baseIds,status:0}});assert.equal(disabled.status,200);assert.equal(disabled.body.data,3);
      const cleanup=await request('/api/channel/disabled',{method:'DELETE'});assert.equal(cleanup.status,200);assert.equal(cleanup.body.data,3);
      assert.equal((await request('/api/channel/batch',{method:'POST',body:{ids:[copied.body.data.id]}})).body.data,1);
    });
  }finally{await app.close();fixture.closeAllConnections();await new Promise(resolve=>fixture.close(resolve));process.env.DATABASE_URL=sourceURL;await admin.query(`DROP SCHEMA "${schema}" CASCADE`);await admin.end();}
});
