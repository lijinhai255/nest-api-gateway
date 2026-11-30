import assert from'node:assert/strict';
import{randomUUID}from'node:crypto';
import{test}from'node:test';
import{Pool}from'pg';
import'reflect-metadata';
const root=process.env.PRICING_DIST??'../../dist';
test('task billing is atomic with job writes, idempotent and snapshot-metered',async suite=>{
 const{BillingService}=await import(`${root}/modules/billing/billing.service.js`);
 assert.equal(typeof BillingService.prototype.reserveTask,'function','missing atomic task reservation');
 assert.equal(typeof BillingService.prototype.reconcileTask,'function','missing trusted task reconciliation');
 const original=process.env.DATABASE_URL;assert.ok(original);const schema=`task_billing_${randomUUID().replaceAll('-','')}`,admin=new Pool({connectionString:original});await admin.query(`CREATE SCHEMA "${schema}"`);
 const url=new URL(original);url.searchParams.set('options',`-c search_path=${schema}`);process.env.DATABASE_URL=url.href;
 const{DatabaseService}=await import(`${root}/infrastructure/database/database.service.js`),{quoteTaskFromOptions}=await import(`${root}/modules/pricing/task-pricing.engine.js`);
 const db=new DatabaseService();
 try{
  await db.onModuleInit();const billing=new BillingService(db);await db.query('CREATE TABLE finance_job_fixture(id UUID PRIMARY KEY,request_id UUID NOT NULL UNIQUE,state TEXT NOT NULL)');
  const userId=Number((await db.query("INSERT INTO users(username,password_hash,quota)VALUES('task-finance','fixture',1000000)RETURNING id")).rows[0].id);
  const keyId=Number((await db.query("INSERT INTO api_keys(user_id,name,key_hash,key_ciphertext,remain_quota,created_time)VALUES($1,'task-key',$2,'fixture',1000000,0)RETURNING id",[userId,'a'.repeat(64)])).rows[0].id);
  const plugin={key:'task-fixture',name:'Task fixture',version:'1.0.0',sourceHash:'a'.repeat(64),models:['fixture'],enabled:true,completionUsageRequired:true,usageSchema:{requests:{type:'number',unit:'count'},seconds:{type:'number',unit:'second'}}};
  const quoteInput={model:'fixture',group:'default',userGroup:'default',pluginKey:plugin.key,pluginVersion:plugin.version,sourceHash:plugin.sourceHash,facts:{requests:1}};
  const fixed=price=>quoteTaskFromOptions({ModelPrice:JSON.stringify({fixture:price})},quoteInput,plugin);
  const input=quote=>({requestId:randomUUID(),userId,keyId,channelId:9,model:'fixture',amount:quote.amount,priceSnapshot:quote.snapshot,groupName:'default'});
  const balance=async()=>Number((await db.query('SELECT quota FROM users WHERE id=$1',[userId])).rows[0].quota);
  let accepted,unknownReservation;
  const evidence=status=>({kind:'provider-terminal',pluginKey:plugin.key,pluginVersion:plugin.version,sourceHash:plugin.sourceHash,providerTaskIdHash:'b'.repeat(64),responseHash:'c'.repeat(64),terminalStatus:status,httpStatus:200,observedAt:Date.now(),api_key:'must-not-persist'});
  await suite.test('reservation and job insert commit or rollback on the same QueryRunner',async()=>{
   const before=await balance(),failed=input(fixed(.35));
   await assert.rejects(db.transaction(async client=>{await billing.reserveTask(failed,client);await client.query("INSERT INTO finance_job_fixture VALUES($1,$1,'queued')",[failed.requestId]);throw new Error('fixture job write failed');}));
   assert.equal(await balance(),before);assert.equal((await db.query('SELECT 1 FROM billing_ledger WHERE request_id=$1',[failed.requestId])).rowCount,0);
   accepted=input(fixed(.35));await db.transaction(async client=>{await billing.reserveTask(accepted,client);await client.query("INSERT INTO finance_job_fixture VALUES($1,$1,'queued')",[accepted.requestId]);});assert.equal(await balance(),before-175000);
  });
  await suite.test('duplicate request UUID reserves once and conflicting snapshots reject',async()=>{
   const before=await balance();assert.deepEqual(await Promise.all([billing.reserveTask(accepted),billing.reserveTask(accepted)]),[{requestId:accepted.requestId},{requestId:accepted.requestId}]);assert.equal(await balance(),before);
   await assert.rejects(billing.reserveTask({...accepted,...{amount:0,priceSnapshot:fixed(0).snapshot}}),error=>error.getStatus()===409);
  });
  await suite.test('terminal fixed success settles with job state atomically and once without fake token usage',async()=>{
   await assert.rejects(db.transaction(async client=>{await billing.finalizeTask(accepted.requestId,'success',undefined,10,client);throw new Error('terminal fixture rollback');}));
   assert.equal((await db.query('SELECT state FROM billing_ledger WHERE request_id=$1',[accepted.requestId])).rows[0].state,'reserved');
   const result=await db.transaction(async client=>{const ended=await billing.finalizeTask(accepted.requestId,'success',{requests:7,api_key:'must-not-persist'},20,client);await client.query("UPDATE finance_job_fixture SET state='succeeded'WHERE id=$1",[accepted.requestId]);return ended;});assert.deepEqual(result,{state:'settled',quota:175000});
   await assert.rejects(billing.finalizeTask(accepted.requestId,'failure',undefined,21),error=>error.getStatus()===409);
   const log=(await db.query('SELECT quota,prompt_tokens,completion_tokens,other FROM usage_logs WHERE request_id=$1',[accepted.requestId])).rows[0];assert.equal(Number(log.quota),175000);assert.equal(log.prompt_tokens,0);assert.equal(JSON.parse(log.other).is_task,true);assert.ok(!JSON.stringify(log).includes('must-not-persist'));
   assert.equal((await db.query('SELECT 1 FROM usage_logs WHERE request_id=$1',[accepted.requestId])).rowCount,1);
  });
  await suite.test('explicit failed tasks refund but uncertain tasks retain funding',async()=>{
   const before=await balance(),failure=input(fixed(.35));await billing.reserveTask(failure);assert.equal((await billing.finalizeTask(failure.requestId,'failure',undefined,1)).state,'refunded');assert.equal(await balance(),before);
   const unknown=input(fixed(.35));unknownReservation=unknown;await billing.reserveTask(unknown);assert.equal((await billing.finalizeTask(unknown.requestId,'uncertain',undefined,1)).state,'pending');assert.equal(await balance(),before-175000);
  });
  await suite.test('trusted reconciliation updates original pending log atomically; conflicting terminal cannot refund',async()=>{
   const requestId=unknownReservation.requestId,old=(await db.query('SELECT id FROM usage_logs WHERE request_id=$1',[requestId])).rows[0],before=await balance();
   await assert.rejects(billing.reconcileTask(requestId,'success',undefined,30,{...evidence('SUCCESS'),httpStatus:503}));
   await assert.rejects(billing.reconcileTask(requestId,'success',undefined,30,{...evidence('SUCCESS'),sourceHash:'d'.repeat(64)}));
   await assert.rejects(db.transaction(async client=>{await billing.reconcileTask(requestId,'success',undefined,30,evidence('SUCCESS'),client);throw new Error('reconcile fixture transaction rollback');}));
   assert.equal((await db.query('SELECT state FROM billing_ledger WHERE request_id=$1',[requestId])).rows[0].state,'pending');
   assert.deepEqual(await billing.reconcileTask(requestId,'success',{requests:1},30,evidence('SUCCESS')),{state:'settled',quota:175000});assert.equal(await balance(),before);
   assert.deepEqual(await billing.reconcileTask(requestId,'success',{requests:2},31,evidence('SUCCESS')),{state:'settled',quota:175000});
   await assert.rejects(billing.reconcileTask(requestId,'failure',undefined,32,evidence('FAILURE')),error=>error.getStatus()===409);
   const logs=await db.query('SELECT id,type,other FROM usage_logs WHERE request_id=$1',[requestId]);assert.equal(logs.rowCount,1);assert.equal(logs.rows[0].id,old.id);assert.equal(logs.rows[0].type,2);assert.ok(!JSON.stringify(logs.rows).includes('must-not-persist'));
  });
  await suite.test('pending task may authoritatively refund once, but refunded task never charges',async()=>{
   const before=await balance(),pending=input(fixed(.35));await billing.reserveTask(pending);await billing.finalizeTask(pending.requestId,'uncertain',undefined,1);
   assert.deepEqual(await billing.reconcileTask(pending.requestId,'failure',undefined,2,evidence('FAILURE')),{state:'refunded',quota:0});assert.equal(await balance(),before);
   assert.deepEqual(await billing.reconcileTask(pending.requestId,'failure',undefined,3,evidence('FAILURE')),{state:'refunded',quota:0});assert.equal(await balance(),before);
   await assert.rejects(billing.reconcileTask(pending.requestId,'success',undefined,4,evidence('SUCCESS')),error=>error.getStatus()===409);
  });
  await suite.test('reconciliation balance overflow stays pending and first trusted terminal status cannot reverse',async()=>{
   const pending=input(fixed(.35));await billing.reserveTask(pending);await billing.finalizeTask(pending.requestId,'uncertain',undefined,1);
   const used=Number((await db.query('SELECT used_quota FROM users WHERE id=$1',[userId])).rows[0].used_quota);await db.query('UPDATE users SET used_quota=$1 WHERE id=$2',[Number.MAX_SAFE_INTEGER,userId]);
   assert.equal((await billing.reconcileTask(pending.requestId,'success',undefined,2,evidence('SUCCESS'))).state,'pending');
   await assert.rejects(billing.reconcileTask(pending.requestId,'failure',undefined,3,evidence('FAILURE')),error=>error.getStatus()===409);
   await db.query('UPDATE users SET used_quota=$1 WHERE id=$2',[used,userId]);assert.equal((await billing.reconcileTask(pending.requestId,'success',undefined,4,evidence('SUCCESS'))).state,'settled');
   assert.equal((await db.query('SELECT 1 FROM usage_logs WHERE request_id=$1',[pending.requestId])).rowCount,1);
  });
  await suite.test('bounded u() completion adjusts fee, overbound facts keep reservation and safe evidence',async()=>{
   const quote=quoteTaskFromOptions({'billing_setting.billing_mode':'{"fixture":"tiered_expr"}','billing_setting.billing_expr':'{"fixture":"u(\\"seconds\\") * 0.01"}'},{...quoteInput,facts:{seconds:10},bounds:{seconds:{min:0,max:10}}},plugin);
   const reservation=input(quote);await billing.reserveTask(reservation);assert.deepEqual(await billing.finalizeTask(reservation.requestId,'success',{seconds:5},10),{state:'settled',quota:25000});
   const exceeded=input(quote);await billing.reserveTask(exceeded);assert.equal((await billing.finalizeTask(exceeded.requestId,'success',{seconds:11},10)).state,'pending');assert.equal((await db.query('SELECT usage FROM billing_ledger WHERE request_id=$1',[exceeded.requestId])).rows[0].usage.facts.seconds,11);
  });
  await suite.test('true FreeModel task records zero with zero wallet and unlimited key and text API cannot consume task snapshots',async()=>{
   await db.query('UPDATE users SET quota=0 WHERE id=$1',[userId]);await db.query('UPDATE api_keys SET remain_quota=0,unlimited_quota=true WHERE id=$1',[keyId]);
   const free=input(quoteTaskFromOptions({ModelPrice:'{"fixture":0}','quota_setting.enable_free_model_pre_consume':'false'},quoteInput,plugin));await billing.reserveTask(free);assert.deepEqual(await billing.finalizeTask(free.requestId,'success',undefined,1),{state:'settled',quota:0});assert.equal(await balance(),0);
   await assert.rejects(billing.reserve({...free,stream:false}));await assert.rejects(billing.finalize(free.requestId,'success',{prompt_tokens:1,completion_tokens:1},1));
  });
 }finally{await db.onModuleDestroy();process.env.DATABASE_URL=original;await admin.query(`DROP SCHEMA "${schema}"CASCADE`);await admin.end();}
});
