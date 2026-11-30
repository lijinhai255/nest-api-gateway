import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {Pool} from 'pg';
const compiled=process.env.SIGNED_WALLET_DIST??'../../dist';
const {DatabaseService}=await import(`${compiled}/infrastructure/database/database.service.js`);
const {BillingService}=await import(`${compiled}/modules/billing/billing.service.js`);
const {SecretsService,keyHash}=await import(`${compiled}/common/secrets.service.js`);
const {AuthService}=await import(`${compiled}/modules/auth/auth.service.js`);
const {ApiKeysService}=await import(`${compiled}/modules/api-keys/api-keys.service.js`);
const {snapshotFromOptions}=await import(`${compiled}/modules/pricing/pricing.engine.js`);
const {quoteTaskFromOptions}=await import(`${compiled}/modules/pricing/task-pricing.engine.js`);
const {writeGoOptions}=await import(`${compiled}/infrastructure/settings/go-options.js`);

/** @param suite 合成PG父套件。 @returns 所有资金操作仅在本套件随机schema，不访问真实厂商。 */
test('signed wallets preserve free admission, repayments, task reconciliation and all Key auth flavors',async suite=>{
 const original=process.env.DATABASE_URL;assert.ok(original);const admin=new Pool({connectionString:original}),schema=`signed_${randomUUID().replaceAll('-','')}`;await admin.query(`CREATE SCHEMA "${schema}"`);
 const scoped=new URL(original);scoped.searchParams.set('options',`-c search_path=${schema}`);process.env.DATABASE_URL=scoped.href;
 const db=new DatabaseService(),secrets=new SecretsService();await db.onModuleInit();const billing=new BillingService(db),auth=new AuthService(db,secrets),keys=new ApiKeysService(db,auth,secrets);
 try{
  const userId=Number((await db.query("INSERT INTO users(username,password_hash,quota,aff_quota,aff_history_quota,aff_count)VALUES('signed-user','fixture',1000,500000,700000,2)RETURNING id")).rows[0].id);
  const secret=`sk-${'A'.repeat(48)}`,keyId=Number((await db.query("INSERT INTO api_keys(user_id,name,key_hash,key_ciphertext,remain_quota,created_time)VALUES($1,'signed-key',$2,'fixture',1000,0)RETURNING id",[userId,keyHash(secret)])).rows[0].id);
  const input={userId,keyId,channelId:1,model:'signed-fixture',stream:false},options={ModelPrice:'{"signed-fixture":0}',GroupRatio:'{"default":1}'};
  const balance=async()=>Number((await db.query('SELECT quota FROM users WHERE id=$1',[userId])).rows[0].quota);
  const wallet=async value=>db.query('UPDATE users SET quota=$1 WHERE id=$2',[value,userId]);
  const authenticate=(flavor='normal')=>keys.authenticate({headers:{authorization:`Bearer ${secret}`},ip:'127.0.0.1'},'',flavor);
  await suite.test('default Go zero-cost still needs positive wallet; actual FreeModel skips wallet for debt',async()=>{
   await wallet(-100);
   await assert.rejects(billing.reserve({...input,amount:0,priceSnapshot:snapshotFromOptions(options,'signed-fixture')}),error=>error.getStatus()===402);
   await wallet(0);await assert.rejects(billing.reserve({...input,amount:0,priceSnapshot:snapshotFromOptions(options,'signed-fixture')}),error=>error.getStatus()===402);
   await wallet(-100);
   const snapshot=snapshotFromOptions({...options,'quota_setting.enable_free_model_pre_consume':'false'},'signed-fixture'),entry=await billing.reserve({...input,amount:0,priceSnapshot:snapshot});
   assert.deepEqual(await billing.finalize(entry.requestId,'success',{prompt_tokens:2,completion_tokens:1},1),{state:'settled',quota:0});assert.equal(await balance(),-100);
   const expression=snapshotFromOptions({...options,'quota_setting.enable_free_model_pre_consume':'false','billing_setting.billing_mode':'{"signed-fixture":"tiered_expr"}','billing_setting.billing_expr':JSON.stringify({'signed-fixture':'tier("zero", fixed(0))'})},'signed-fixture');
   await assert.rejects(billing.reserve({...input,amount:0,priceSnapshot:{...expression,expressionBound:true}}),error=>error.getStatus()===402);
   await wallet(1);const positive=await billing.reserve({...input,amount:0,priceSnapshot:snapshotFromOptions(options,'signed-fixture')});await billing.finalize(positive.requestId,'failure',undefined,1);
   await wallet(-1);await assert.rejects(billing.reserve({...input,amount:1,inputRate:1,outputRate:1}),error=>error.getStatus()===402);
  });
  await suite.test('corrupt admission facts cannot mark positive prices or pre-consume=true as a free model',async()=>{
   await wallet(-100);const good=snapshotFromOptions({...options,'quota_setting.enable_free_model_pre_consume':'false'},'signed-fixture');
   const before=(await db.query('SELECT count(*) FROM billing_ledger')).rows[0].count;
   const invalid=[{...good,modelPrice:'1'},...[
    null,{}, {...good.admission,source:'legacy'}, {...good.admission,freeModelPreConsume:true}, {...good.admission,freeModel:false}, {...good.admission,requirePositiveWallet:true}, {...good.admission,freeModel:'true'}, {...good.admission,api_key:'must-not-store'},
   ].map(admission=>({...good,admission}))];
   for(const priceSnapshot of invalid)await assert.rejects(billing.reserve({...input,amount:0,priceSnapshot}),error=>error.getStatus()===400);
   assert.equal((await db.query('SELECT count(*) FROM billing_ledger')).rows[0].count,before);assert.equal(await balance(),-100);
  });
  await suite.test('settle and refund preserve manual negative wallets without modifying affiliate counters',async()=>{
   for(const [outcome,expected]of [['success',-85],['failure',-80]]){
    await wallet(1000);const entry=await billing.reserve({...input,amount:20,inputRate:1,outputRate:1});await wallet(-100);
    const result=await billing.finalize(entry.requestId,outcome,{prompt_tokens:3,completion_tokens:2},1);assert.equal(result.state,outcome==='success'?'settled':'refunded');assert.equal(await balance(),expected);
    await billing.finalize(entry.requestId,outcome,{prompt_tokens:3,completion_tokens:2},1);assert.equal(await balance(),expected);
   }
   await wallet(Number.MAX_SAFE_INTEGER);const entry=await billing.reserve({...input,amount:1,inputRate:1,outputRate:1});await wallet(Number.MAX_SAFE_INTEGER);
   assert.equal((await billing.finalize(entry.requestId,'failure',undefined,1)).state,'pending');assert.equal(await balance(),Number.MAX_SAFE_INTEGER);
  });
  await suite.test('task pending reconciliation refunds into debt and preserves the original reservation',async()=>{
   const plugin={key:'signed-task',name:'Signed',version:'1.0.0',sourceHash:'a'.repeat(64),models:['signed-fixture'],enabled:true,usageSchema:{requests:{type:'number',unit:'count'}}};
   const quote=quoteTaskFromOptions({ModelPrice:'{"signed-fixture":0.00004}'},{model:'signed-fixture',group:'default',userGroup:'default',pluginKey:plugin.key,pluginVersion:plugin.version,sourceHash:plugin.sourceHash,facts:{requests:1}},plugin);
   assert.equal(quote.amount,20);
   await wallet(100);const requestId=randomUUID();await billing.reserveTask({...input,requestId,amount:20,priceSnapshot:quote.snapshot});await wallet(-100);
   assert.equal((await billing.finalizeTask(requestId,'uncertain',undefined,1)).state,'pending');
   const evidence={kind:'provider-terminal',pluginKey:plugin.key,pluginVersion:plugin.version,sourceHash:plugin.sourceHash,providerTaskIdHash:'b'.repeat(64),responseHash:'c'.repeat(64),terminalStatus:'FAILURE',httpStatus:200,observedAt:Date.now()};
   assert.deepEqual(await billing.reconcileTask(requestId,'failure',undefined,2,evidence),{state:'refunded',quota:0});assert.equal(await balance(),-80);
   await billing.reconcileTask(requestId,'failure',undefined,2,evidence);assert.equal(await balance(),-80);assert.equal((await db.query('SELECT 1 FROM usage_logs WHERE request_id=$1',[requestId])).rowCount,1);
  });
  await suite.test('redemption and affiliate transfer can repay only part of wallet debt',async()=>{
   await db.transaction(client=>writeGoOptions(client,secrets,{'payment_setting.compliance_confirmed':'true','payment_setting.compliance_terms_version':'v1'}));
   await wallet(-600000);
   const code=keyHash('synthetic-debt-code');await db.query("INSERT INTO redemptions(user_id,name,key_hash,key_ciphertext,quota,created_time)VALUES(0,'debt',$1,'fixture',30,0)",[code]);
   assert.equal(await billing.redeemWalletCode(userId,code,secrets),30);assert.equal(await balance(),-599970);
   await billing.transferAffiliateQuota(userId,500000,secrets);assert.equal(await balance(),-99970);
   const events=(await db.query('SELECT balance_before,balance_after,amount FROM wallet_transactions WHERE user_id=$1 ORDER BY created_at',[userId])).rows;assert.equal(events.length,2);assert.equal(events[0].balance_after,'-599970');assert.equal(events[1].balance_after,'-99970');
  });
  await suite.test('repayment UPDATE suppression or rewriting rolls back voucher and affiliate events',async()=>{
   for(const statement of ['RETURN NULL;','NEW.quota=OLD.quota;RETURN NEW;']){
    await wallet(-100);await db.query('UPDATE users SET aff_quota=500000 WHERE id=$1',[userId]);
    const code=keyHash(randomUUID());await db.query("INSERT INTO redemptions(user_id,name,key_hash,key_ciphertext,quota,created_time)VALUES(0,'fault',$1,'fixture',30,0)",[code]);
    const before=(await db.query('SELECT count(*) FROM wallet_transactions')).rows[0].count;
    await db.query(`CREATE FUNCTION suppress_repayment()RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ${statement} END $$`);await db.query('CREATE TRIGGER suppress_repayment BEFORE UPDATE OF quota ON users FOR EACH ROW EXECUTE FUNCTION suppress_repayment()');
    try{await assert.rejects(billing.redeemWalletCode(userId,code,secrets));await assert.rejects(billing.transferAffiliateQuota(userId,500000,secrets));}
    finally{await db.query('DROP TRIGGER suppress_repayment ON users');await db.query('DROP FUNCTION suppress_repayment()');}
    assert.equal(await balance(),-100);assert.equal((await db.query('SELECT aff_quota FROM users WHERE id=$1',[userId])).rows[0].aff_quota,'500000');assert.equal((await db.query('SELECT status FROM redemptions WHERE key_hash=$1',[code])).rows[0].status,1);assert.equal((await db.query('SELECT count(*) FROM wallet_transactions')).rows[0].count,before);
   }
   await db.query('UPDATE users SET aff_quota=0 WHERE id=$1',[userId]);
  });
  await suite.test('affiliate creation reward allows inviter wallet debt and preserves receipt/RETURNING guarantees',async()=>{
   await wallet(-100);await db.transaction(async client=>{
    await writeGoOptions(client,secrets,{QuotaForInviter:'7',QuotaForInvitee:'0',QuotaForNewUser:'0'});
    await billing.readAccountCreationPolicy(client,secrets);
    const child=Number((await client.query("INSERT INTO users(username,password_hash,quota,inviter_id)VALUES('signed-child','fixture',0,$1)RETURNING id",[userId])).rows[0].id);
    await billing.applyAccountCreationCredits({creationId:randomUUID(),userId:child,entrypoint:'password_signup',inviterId:userId},client,secrets);
   });
   const current=(await db.query('SELECT quota,aff_quota,aff_history_quota,aff_count FROM users WHERE id=$1',[userId])).rows[0];assert.deepEqual(current,{quota:'-100',aff_quota:'7',aff_history_quota:'700007',aff_count:'3'});
  });
  await suite.test('normal auth rejects exhausted keys even for empty model GET, while discovery never mutates status',async()=>{
   await db.query('UPDATE api_keys SET status=1,remain_quota=0 WHERE id=$1',[keyId]);
   await assert.rejects(authenticate(),error=>error.getStatus()===401);assert.equal((await db.query('SELECT status FROM api_keys WHERE id=$1',[keyId])).rows[0].status,4);
   await db.query('UPDATE api_keys SET status=1 WHERE id=$1',[keyId]);await assert.rejects(authenticate('discovery'),error=>error.getStatus()===401);assert.equal((await db.query('SELECT status FROM api_keys WHERE id=$1',[keyId])).rows[0].status,1);
   await assert.rejects(billing.reserve({...input,amount:0,priceSnapshot:snapshotFromOptions({...options,'quota_setting.enable_free_model_pre_consume':'false'},'signed-fixture')}),error=>error.getStatus()===401);
   await db.query('UPDATE api_keys SET status=1,unlimited_quota=true WHERE id=$1',[keyId]);assert.equal((await authenticate()).keyId,keyId);
  });
  await suite.test('exact expiry second remains valid for both normal auth and Billing reservation',async()=>{
   const originalNow=Date.now,now=2000000000;Date.now=()=>now*1000;
   try{
    await db.query('UPDATE api_keys SET status=1,unlimited_quota=false,remain_quota=100,expired_time=$1 WHERE id=$2',[now,keyId]);
    assert.equal((await authenticate()).keyId,keyId);
    const entry=await billing.reserve({...input,amount:0,priceSnapshot:snapshotFromOptions({...options,'quota_setting.enable_free_model_pre_consume':'false'},'signed-fixture')});await billing.finalize(entry.requestId,'failure',undefined,1);
    Date.now=()=>(now+1)*1000;await assert.rejects(authenticate(),error=>error.getStatus()===401);
   }finally{Date.now=originalNow;}
  });
  await suite.test('readonly alone allows expired/exhausted states; normal expiry uses strict less-than and safe CAS',async()=>{
   for(const status of [3,4]){await db.query('UPDATE api_keys SET status=$1,expired_time=0,unlimited_quota=false,remain_quota=0 WHERE id=$2',[status,keyId]);assert.equal((await authenticate('readonly')).keyId,keyId);await assert.rejects(authenticate(),error=>error.getStatus()===401);}
   await db.query('UPDATE api_keys SET status=1,expired_time=0,remain_quota=100 WHERE id=$1',[keyId]);await assert.rejects(authenticate('discovery'));assert.equal((await db.query('SELECT status FROM api_keys WHERE id=$1',[keyId])).rows[0].status,1);await assert.rejects(authenticate());assert.equal((await db.query('SELECT status FROM api_keys WHERE id=$1',[keyId])).rows[0].status,3);
   await db.query('UPDATE api_keys SET status=2 WHERE id=$1',[keyId]);await assert.rejects(authenticate('readonly'),error=>error.getStatus()===401);
   await db.query('UPDATE api_keys SET status=1,expired_time=-1,remain_quota=100,allow_ips=$1 WHERE id=$2',['10.0.0.0/8',keyId]);await assert.rejects(authenticate('readonly'),error=>error.getStatus()===403);
   await db.query("UPDATE api_keys SET allow_ips='' WHERE id=$1",[keyId]);await db.query('UPDATE users SET status=2 WHERE id=$1',[userId]);await assert.rejects(authenticate('readonly'),error=>error.getStatus()===403);
  });
 }finally{await db.onModuleDestroy();process.env.DATABASE_URL=original;await admin.query(`DROP SCHEMA "${schema}" CASCADE`);await admin.end();}
});
