import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Pool } from 'pg';
import 'reflect-metadata';

const root=process.env.PRICING_DIST??'../../dist';
test('billing freezes Go prices, free requests and complete metering facts',async suite=>{
  const original=process.env.DATABASE_URL;assert.ok(original);const schema=`billing_pricing_${randomUUID().replaceAll('-','')}`,admin=new Pool({connectionString:original});await admin.query(`CREATE SCHEMA "${schema}"`);
  const url=new URL(original);url.searchParams.set('options',`-c search_path=${schema}`);process.env.DATABASE_URL=url.href;
  const {DatabaseService}=await import(`${root}/infrastructure/database/database.service.js`),{BillingService}=await import(`${root}/modules/billing/billing.service.js`),{snapshotFromOptions}=await import(`${root}/modules/pricing/pricing.engine.js`);
  const database=new DatabaseService();
  try{
    await database.onModuleInit();const billing=new BillingService(database);
    const userId=Number((await database.query("INSERT INTO users(username,password_hash,quota)VALUES('price-user','fixture',1000000)RETURNING id")).rows[0].id);
    const keyId=Number((await database.query("INSERT INTO api_keys(user_id,name,key_hash,key_ciphertext,remain_quota,created_time)VALUES($1,'price-key',$2,'fixture',1000000,0)RETURNING id",[userId,'f'.repeat(64)])).rows[0].id);
    const options={ModelRatio:'{"fixture":1}',CompletionRatio:'{"fixture":1}',CacheRatio:'{"fixture":0.1}',CreateCacheRatio:'{"fixture":1.25}',GroupRatio:'{"discount":0.5}'};
    const input={userId,keyId,channelId:7,model:'fixture',stream:false};
    const balance=async()=>{const user=(await database.query('SELECT quota,used_quota,request_count FROM users WHERE id=$1',[userId])).rows[0];return Object.fromEntries(Object.entries(user).map(([k,v])=>[k,Number(v)]));};
    await suite.test('true FreeModel succeeds with zero wallet and an unlimited key and still records one real request',async()=>{
      await database.query('UPDATE users SET quota=0 WHERE id=$1',[userId]);await database.query('UPDATE api_keys SET remain_quota=0,unlimited_quota=true WHERE id=$1',[keyId]);
      const priceSnapshot=snapshotFromOptions({...options,ModelPrice:'{"fixture":0}','quota_setting.enable_free_model_pre_consume':'false'},'fixture','discount');
      const {requestId}=await billing.reserve({...input,amount:0,priceSnapshot,groupName:'discount'});
      assert.deepEqual(await billing.finalize(requestId,'success',{prompt_tokens:8,completion_tokens:2,total_tokens:10},12),{state:'settled',quota:0});
      assert.deepEqual(await balance(),{quota:0,used_quota:0,request_count:1});
      const row=(await database.query('SELECT group_name,other FROM usage_logs WHERE request_id=$1',[requestId])).rows[0];assert.equal(row.group_name,'discount');assert.equal(JSON.parse(row.other).usage.total_tokens,10);
      await assert.rejects(billing.reserve({...input,amount:1,inputRate:1,outputRate:1}),error=>error.getStatus()===402);
      await database.query('UPDATE users SET quota=1000000 WHERE id=$1',[userId]);await database.query('UPDATE api_keys SET remain_quota=1000000,unlimited_quota=false WHERE id=$1',[keyId]);
    });
    await suite.test('cached fractional charge uses immutable ledger snapshot and carries group/counters',async()=>{
      const priceSnapshot={...snapshotFromOptions(options,'fixture','discount')};
      const {requestId}=await billing.reserve({...input,amount:500,priceSnapshot,groupName:'discount'});priceSnapshot.modelRatio='999';
      const usage={prompt_tokens:100,completion_tokens:2,total_tokens:102,prompt_tokens_details:{cached_tokens:50,cache_creation_tokens:20},completion_tokens_details:{reasoning_tokens:1,accepted_prediction_tokens:2}};
      assert.deepEqual(await billing.finalize(requestId,'success',usage,13),{state:'settled',quota:31});
      const row=(await database.query('SELECT price_snapshot,usage,group_name FROM billing_ledger WHERE request_id=$1',[requestId])).rows[0];assert.equal(row.price_snapshot.modelRatio,'1');assert.deepEqual(row.usage,usage);assert.equal(row.group_name,'discount');
      const log=(await database.query('SELECT other FROM usage_logs WHERE request_id=$1',[requestId])).rows[0];assert.equal(JSON.parse(log.other).usage.completion_tokens_details.accepted_prediction_tokens,2);
      assert.equal((await balance()).used_quota,31);
    });
    await suite.test('unknown upstream secret and fractional cost are dropped before ledger/log persistence',async()=>{
      const {requestId}=await billing.reserve({...input,amount:50,priceSnapshot:snapshotFromOptions(options,'fixture','discount')});
      const usage={prompt_tokens:10,completion_tokens:2,cost:.000031,api_key:'unknown-secret-marker-43',prompt_tokens_details:{cached_tokens:2,vendor_key:'unknown-secret-marker-43'}};
      assert.deepEqual(await billing.finalize(requestId,'success',usage,2),{state:'settled',quota:5});
      const entry=(await database.query('SELECT usage FROM billing_ledger WHERE request_id=$1',[requestId])).rows[0],log=(await database.query('SELECT other FROM usage_logs WHERE request_id=$1',[requestId])).rows[0];
      assert.deepEqual(entry.usage,{prompt_tokens:10,completion_tokens:2,prompt_tokens_details:{cached_tokens:2}});assert.ok(!JSON.stringify([entry,log]).includes('unknown-secret-marker-43'));
    });
    await suite.test('missing or malformed usage and budget overrun remain pending, including free calls',async()=>{
      for(const [amount,usage]of [[50,undefined],[50,{prompt_tokens:10,completion_tokens:2,prompt_tokens_details:{cached_tokens:-1}}],[0,undefined]]){
        const priceSnapshot=snapshotFromOptions(amount===0?{...options,ModelPrice:'{"fixture":0}'}:options,'fixture','discount');
        const before=await balance(),{requestId}=await billing.reserve({...input,amount,priceSnapshot});
        assert.equal((await billing.finalize(requestId,'success',usage,1)).state,'pending');assert.equal((await balance()).quota,before.quota-amount);
      }
      const {requestId}=await billing.reserve({...input,amount:1,priceSnapshot:snapshotFromOptions(options,'fixture','discount')});
      assert.equal((await billing.finalize(requestId,'success',{prompt_tokens:100,completion_tokens:10},1)).state,'pending');
    });
    await suite.test('failure refunds and concurrent finalizers settle once with legacy compatibility',async()=>{
      const before=await balance(),failed=await billing.reserve({...input,amount:30,inputRate:1,outputRate:2});assert.equal((await billing.finalize(failed.requestId,'failure',undefined,10)).state,'refunded');assert.equal((await balance()).quota,before.quota);
      const legacy=await billing.reserve({...input,amount:30,inputRate:1,outputRate:2});
      const results=await Promise.all([billing.finalize(legacy.requestId,'success',{prompt_tokens:10,completion_tokens:4},10),billing.finalize(legacy.requestId,'success',{prompt_tokens:10,completion_tokens:4},10)]);assert.deepEqual(results,[{state:'settled',quota:18},{state:'settled',quota:18}]);
      assert.equal(Number((await database.query('SELECT count(*)FROM usage_logs WHERE request_id=$1',[legacy.requestId])).rows[0].count),1);assert.equal((await balance()).used_quota,before.used_quota+18);
    });
    await suite.test('free reservations still enforce identity, key ownership and snapshot binding',async()=>{
      const priceSnapshot=snapshotFromOptions({...options,ModelPrice:'{"fixture":0}'},'fixture','discount');
      await assert.rejects(billing.reserve({...input,amount:0,priceSnapshot,groupName:'default'}));
      await database.query('UPDATE api_keys SET deleted_at=now()WHERE id=$1',[keyId]);await assert.rejects(billing.reserve({...input,amount:0,priceSnapshot}),error=>error.getStatus()===401);await database.query('UPDATE api_keys SET deleted_at=NULL WHERE id=$1',[keyId]);
      await database.query('UPDATE users SET status=2 WHERE id=$1',[userId]);await assert.rejects(billing.reserve({...input,amount:0,priceSnapshot}),error=>error.getStatus()===403);
    });
  }finally{await database.onModuleDestroy();process.env.DATABASE_URL=original;await admin.query(`DROP SCHEMA "${schema}"CASCADE`);await admin.end();}
});
