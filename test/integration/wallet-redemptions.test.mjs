import assert from'node:assert/strict';
import{randomUUID,createHash}from'node:crypto';
import{test}from'node:test';
import{Pool}from'pg';
import'reflect-metadata';
import{NestFactory}from'@nestjs/core';
const root=process.env.WALLET_DIST??'../../dist';
test('wallet and redemption console routes use real atomic credits and owner history',async suite=>{
 const{WalletModule}=await import(`${root}/modules/wallet/wallet.module.js`).catch(()=>({}));assert.equal(typeof WalletModule,'function','missing wallet/redemption module');
 const sourceURL=process.env.DATABASE_URL;assert.ok(sourceURL);const schema=`wallet_phase6_${randomUUID().replaceAll('-','')}`,admin=new Pool({connectionString:sourceURL});await admin.query(`CREATE SCHEMA "${schema}"`);
 const scoped=new URL(sourceURL);scoped.searchParams.set('options',`-c search_path=${schema}`);process.env.DATABASE_URL=scoped.href;process.env.PUBLIC_ORIGIN='http://127.0.0.1:5173';process.env.ENCRYPTION_KEY??='aa'.repeat(32);process.env.CRITICAL_RATE_LIMIT='100';
 const{ApiErrorFilter}=await import(`${root}/common/api-error.filter.js`),{DatabaseService}=await import(`${root}/infrastructure/database/database.service.js`),{SecretsService}=await import(`${root}/common/secrets.service.js`),{writeGoOptions}=await import(`${root}/infrastructure/settings/go-options.js`);
 const app=await NestFactory.create(WalletModule,{logger:false});app.useGlobalFilters(new ApiErrorFilter());
 try{
  await app.listen(0,'127.0.0.1');const base=await app.getUrl(),db=app.get(DatabaseService),secrets=app.get(SecretsService);let rootToken,userToken,otherToken,adminToken;
  const request=async(path,{method='GET',body,token=rootToken}={})=>{const response=await fetch(base+path,{method,headers:{'content-type':'application/json',...(token?{authorization:`Bearer ${token}`}:{})},body:body===undefined?undefined:JSON.stringify(body)});return{status:response.status,body:await response.json(),headers:response.headers};};
  const password='Wallet fixture root passphrase!';await request('/api/setup',{method:'POST',body:{username:'root',password,confirmPassword:password}});rootToken=(await request('/api/user/login',{method:'POST',body:{username:'root',password}})).body.data.access_token;
  const rootRow=(await db.query('SELECT * FROM users WHERE role=100')).rows[0];
  const addUser=async(username,role=1)=>Number((await db.query('INSERT INTO users(username,password_hash,role,quota)VALUES($1,$2,$3,0)RETURNING id',[username,rootRow.password_hash,role])).rows[0].id);
  const userId=await addUser('wallet-user'),otherId=await addUser('wallet-other');await addUser('wallet-admin',10);
  const login=async username=>(await request('/api/user/login',{method:'POST',body:{username,password}})).body.data.access_token;
  userToken=await login('wallet-user');otherToken=await login('wallet-other');adminToken=await login('wallet-admin');
  const gate=async(confirmed,version='v1')=>db.transaction(client=>writeGoOptions(client,secrets,{'payment_setting.compliance_confirmed':String(confirmed),'payment_setting.compliance_terms_version':version}));
  const create=async(name='voucher',quota=500000,count=1)=>request('/api/redemption/',{method:'POST',token:adminToken,body:{name,quota,count,expired_time:0}});
  const redeem=async key=>request('/api/user/topup',{method:'POST',token:userToken,body:{key}});
  const current=async()=>{const row=(await db.query('SELECT quota,used_quota,request_count,aff_quota,aff_history_quota FROM users WHERE id=$1',[userId])).rows[0];return Object.fromEntries(Object.entries(row).map(([k,v])=>[k,Number(v)]));};
  const codeRow=async key=>(await db.query('SELECT * FROM redemptions WHERE key_hash=$1',[createHash('sha256').update(key).digest('hex')])).rows[0];
  let usedKey,usedId;
  await suite.test('auth and source compliance gate are effective; no online provider is advertised',async()=>{
   assert.equal((await request('/api/redemption/',{token:null})).status,401);
   assert.equal((await request('/api/redemption/',{token:userToken})).status,403);
   assert.equal((await create()).status,403);assert.equal((await redeem('invalid')).status,403);
   const info=(await request('/api/user/topup/info',{token:userToken})).body.data;assert.equal(info.enable_redemption,false);assert.equal(info.enable_online_topup,false);assert.equal(info.enable_stripe_topup,false);assert.deepEqual(info.pay_methods,[]);
   await gate(true,'wrong');assert.equal((await create()).status,403);await gate(true);assert.equal((await request('/api/user/topup/info',{token:userToken})).body.data.enable_redemption,true);
  });
  await suite.test('admin CRUD returns Go shape and code secrets are encrypted at rest',async()=>{
   const created=await create('兑换😀',500000,2);assert.equal(created.status,200,created.body.message);assert.equal(created.body.data.length,2);usedKey=created.body.data[0];assert.match(usedKey,/^[a-f0-9]{32}$/u);
   const stored=await codeRow(usedKey);usedId=Number(stored.id);assert.ok(stored.key_ciphertext);assert.ok(!JSON.stringify(stored).includes(usedKey));
   const get=await request(`/api/redemption/${usedId}`,{token:adminToken});assert.equal(get.body.data.key,usedKey);assert.equal(get.body.data.user_id,Number((await db.query("SELECT id FROM users WHERE username='wallet-admin'")).rows[0].id));
   for(const field of ['id','status','quota','created_time','redeemed_time','expired_time','used_user_id'])assert.equal(typeof get.body.data[field],'number');assert.equal(get.headers.get('cache-control'),'no-store');
   assert.equal((await request('/api/redemption/',{method:'PUT',body:{id:usedId,name:'updated',quota:500000,expired_time:0,count:1}})).status,200);
   assert.equal((await request(`/api/redemption/search?keyword=${usedId}`)).body.data.total,1);
   assert.equal((await create('invalid',0)).status,400);assert.equal((await create('invalid',1,101)).status,400);
  });
  await suite.test('concurrent redemption credits once and writes real wallet event/log without chat reservation',async()=>{
   const results=await Promise.all([redeem(usedKey),redeem(usedKey),redeem(usedKey),redeem(usedKey)]);assert.equal(results.filter(r=>r.status===200).length,1);assert.equal(results.find(r=>r.status===200).body.data,500000);
   assert.deepEqual(await current(),{quota:500000,used_quota:0,request_count:0,aff_quota:0,aff_history_quota:0});
   const code=await codeRow(usedKey);assert.equal(code.status,3);assert.equal(Number(code.used_user_id),userId);
   const event=(await db.query('SELECT * FROM wallet_transactions WHERE redemption_id=$1',[usedId])).rows;assert.equal(event.length,1);assert.equal(Number(event[0].amount),500000);
   const logs=(await db.query('SELECT * FROM usage_logs WHERE wallet_transaction_id=$1',[event[0].id])).rows;assert.equal(logs.length,1);assert.equal(logs[0].request_id,null);assert.equal(logs[0].type,1);assert.equal(Number(logs[0].quota),0);assert.equal(logs[0].content.includes(usedKey),false);
   assert.equal(Number((await db.query('SELECT count(*)FROM billing_ledger')).rows[0].count),0);
   const bad=await redeem('invalid');assert.equal(bad.body.message,results.find(r=>r.status!==200).body.message);
  });
  await suite.test('re-enable used voucher starts a new explicit generation, not a duplicate credit',async()=>{
   assert.equal((await request('/api/redemption/?status_only=true',{method:'PUT',body:{id:usedId,status:1}})).status,200);
   assert.equal((await redeem(usedKey)).status,200);assert.equal((await current()).quota,1000000);
   assert.equal(Number((await db.query('SELECT count(*)FROM wallet_transactions WHERE redemption_id=$1',[usedId])).rows[0].count),2);
  });
  await suite.test('overflow and rollback do not consume voucher; invalid status/expiry failures stay generic',async()=>{
   const key=(await create('capacity',1)).body.data[0],before=await current();await db.query('UPDATE users SET quota=$1 WHERE id=$2',[Number.MAX_SAFE_INTEGER,userId]);
   assert.equal((await redeem(key)).status,400);assert.equal((await codeRow(key)).status,1);assert.equal(Number((await db.query('SELECT count(*)FROM wallet_transactions WHERE redemption_id=$1',[Number((await codeRow(key)).id)])).rows[0].count),0);
   await db.query('UPDATE users SET quota=$1 WHERE id=$2',[before.quota,userId]);assert.equal((await redeem(key)).status,200);
   const expired=(await create('expired')).body.data[0],expiredId=Number((await codeRow(expired)).id);await db.query('UPDATE redemptions SET expired_time=$1 WHERE id=$2',[Math.floor(Date.now()/1000)-1,expiredId]);
   const disabled=(await create('disabled')).body.data[0],disabledId=Number((await codeRow(disabled)).id);await request('/api/redemption/?status_only=true',{method:'PUT',body:{id:disabledId,status:2}});
   assert.equal((await redeem(expired)).body.message,(await redeem(disabled)).body.message);
   const found=(await request('/api/redemption/search?status=expired')).body.data.items;assert.ok(found.some(row=>row.id===expiredId));
   assert.ok(!(await request('/api/redemption/search?status=1')).body.data.items.some(row=>row.id===expiredId));
   assert.equal((await request('/api/redemption/invalid',{method:'DELETE'})).body.data,4);
   assert.equal((await request(`/api/redemption/${expiredId}`)).status,404);
  });
  await suite.test('audit insertion failure rolls back voucher consumption, balance and wallet event together',async()=>{
   const key=(await create('atomic audit',7)).body.data[0],code=await codeRow(key),before=await current();
   await db.query("CREATE FUNCTION reject_wallet_log()RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.wallet_transaction_id IS NOT NULL THEN RAISE EXCEPTION 'fixture audit unavailable'; END IF; RETURN NEW; END $$");
   await db.query('CREATE TRIGGER reject_wallet_log BEFORE INSERT ON usage_logs FOR EACH ROW EXECUTE FUNCTION reject_wallet_log()');
   try{
    assert.equal((await redeem(key)).status,400);assert.deepEqual(await current(),before);assert.equal((await codeRow(key)).status,1);
    assert.equal(Number((await db.query('SELECT count(*)FROM wallet_transactions WHERE redemption_id=$1',[code.id])).rows[0].count),0);
   }finally{await db.query('DROP TRIGGER reject_wallet_log ON usage_logs');await db.query('DROP FUNCTION reject_wallet_log()');}
   assert.equal((await redeem(key)).status,200);assert.equal((await current()).quota,before.quota+7);
  });
  await suite.test('affiliate code is stable and concurrent quota transfer cannot overspend or overflow',async()=>{
   const codes=await Promise.all([request('/api/user/aff',{token:userToken}),request('/api/user/aff',{token:userToken})]);assert.equal(codes[0].body.data,codes[1].body.data);assert.match(codes[0].body.data,/^[A-Za-z0-9]{4}$/u);
   await db.query('UPDATE users SET quota=100,aff_quota=700000,aff_history_quota=900000 WHERE id=$1',[userId]);
   const transfer=quota=>request('/api/user/aff_transfer',{method:'POST',token:userToken,body:{quota}});
   assert.equal((await transfer(499999)).status,400);const results=await Promise.all([transfer(500000),transfer(500000)]);assert.equal(results.filter(r=>r.status===200).length,1);
   assert.deepEqual(await current(),{quota:500100,used_quota:0,request_count:0,aff_quota:200000,aff_history_quota:900000});
   await db.query('UPDATE users SET quota=$1,aff_quota=500000 WHERE id=$2',[Number.MAX_SAFE_INTEGER,userId]);assert.equal((await transfer(500000)).status,400);assert.equal((await current()).aff_quota,500000);
   await gate(false);assert.equal((await transfer(500000)).status,403);await gate(true);
  });
  await suite.test('topup history is owner-bound with source 30-day window and admin lifetime search',async()=>{
   const now=Math.floor(Date.now()/1000),rows=[[userId,'own_1',now],[userId,'old',now-31*86400],[otherId,'other',now]];
   for(const[owner,trade,created]of rows)await db.query("INSERT INTO top_ups(user_id,amount,money,trade_no,payment_method,payment_provider,create_time,complete_time,status,is_historical)VALUES($1,10,10,$2,'epay','epay',$3,$3,'success',true)",[owner,trade,created]);
   const self=(await request(`/api/user/topup/self?user_id=${otherId}`,{token:userToken})).body.data;assert.equal(self.total,1);assert.equal(self.items[0].trade_no,'own_1');assert.equal(self.items[0].user_id,userId);
   assert.equal((await request('/api/user/topup',{token:userToken})).status,403);assert.equal((await request('/api/user/topup',{token:adminToken})).body.data.total,3);
   assert.equal((await request('/api/user/topup?keyword=own_1',{token:adminToken})).body.data.total,1);assert.equal((await request('/api/user/topup?keyword=%%',{token:adminToken})).status,400);
   assert.equal((await request('/api/user/topup/self',{token:otherToken})).body.data.items[0].trade_no,'other');
  });
  await suite.test('batch and single soft deletion are real; consumed history and wallet events survive',async()=>{
   const keys=(await create('batch',1,2)).body.data,ids=await Promise.all(keys.map(async key=>Number((await codeRow(key)).id)));
   assert.equal((await request('/api/redemption/batch',{method:'POST',body:{ids}})).body.data,2);assert.equal((await request(`/api/redemption/${ids[0]}`)).status,404);
   const key=(await create('delete')).body.data[0],id=Number((await codeRow(key)).id);assert.equal((await request(`/api/redemption/${id}/`,{method:'DELETE'})).status,200);assert.equal((await request(`/api/redemption/${id}`)).status,404);
   assert.equal(Number((await db.query('SELECT count(*)FROM wallet_transactions WHERE redemption_id=$1',[usedId])).rows[0].count),2);
  });
 }finally{await app.close();process.env.DATABASE_URL=sourceURL;await admin.query(`DROP SCHEMA "${schema}"CASCADE`);await admin.end();}
});
