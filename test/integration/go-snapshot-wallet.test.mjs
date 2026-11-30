import 'reflect-metadata';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {Pool} from 'pg';
// compiledRoot允许独立编译，不覆盖并行任务的运行输出。
const compiledRoot=process.env.IMPORT_TEST_DIST??'../../dist';
const {DatabaseService}=await import(`${compiledRoot}/infrastructure/database/database.service.js`);
const {SecretsService,keyHash}=await import(`${compiledRoot}/common/secrets.service.js`);
const {GoSnapshotImporter}=await import(`${compiledRoot}/infrastructure/database/go-snapshot-importer.js`);

/** @returns 包含非空钱包历史、0历史owner、软删码与小数实付金额的去敏Go样本。 */
function snapshot(){
 return{
  users:[{id:8,username:'wallet-import-root',password:'fixture-not-a-password',role:100,status:1,quota:7654321,used_quota:1234,request_count:9,aff_quota:700000,aff_history:900000,created_at:1700000000}],
  channels:[],tokens:[],logs:[],options:[{key:'ModelRatio',value:'{}'},{key:'FixtureWalletSecret',value:'fixture-wallet-option-secret'}],quota_data:[],perf_metrics:[],two_fas:[],passkey_credentials:[],
  redemptions:[
   {id:21,user_id:8,key:'a'.repeat(32),status:1,name:'历史启用码',quota:500000,created_time:1700000001,redeemed_time:0,used_user_id:0,expired_time:0,deleted_at:null},
   {id:23,user_id:0,key:'b'.repeat(32),status:3,name:'历史已用码',quota:250000,created_time:1700000002,redeemed_time:1700000003,used_user_id:999,expired_time:1800000000,deleted_at:'2024-01-01T00:00:00.000Z'},
   {id:24,user_id:8,key:'c'.repeat(32),status:2,name:'历史停用码',quota:1,created_time:1700000004,redeemed_time:0,used_user_id:0,expired_time:1700000005,deleted_at:null},
  ],
  top_ups:['pending','success','failed','expired'].map((status,index)=>({id:31+index,user_id:index===3?0:index===2?999:8,amount:10+index,money:[9.99,0.35,0,1e-7][index],trade_no:`fixture-history-order-${index}`,payment_method:['epay','stripe','creem','waffo_pancake'][index],payment_provider:index===0?'':'fixture-provider',create_time:1700000010+index,complete_time:status==='success'?1700000020:0,status})),
 };
}

/** @param suite node:test父套件。 @returns 在真实PG随机schema验证历史只复制、不计费、失败回滚和全字段核对。 */
test('Go wallet history import preserves complete source fields without replaying credits',async suite=>{
 const sourceURL=process.env.DATABASE_URL;assert.ok(sourceURL);
 // schema/admin仅用于本测试独立命名空间，finally删除，不接触既有对照库。
 const schema=`go_wallet_history_${randomUUID().replaceAll('-','')}`,admin=new Pool({connectionString:sourceURL,connectionTimeoutMillis:5000});await admin.query(`CREATE SCHEMA "${schema}"`);
 const scoped=new URL(sourceURL);scoped.searchParams.set('options',`-c search_path=${schema}`);process.env.DATABASE_URL=scoped.href;
 const database=new DatabaseService();await database.onModuleInit();const secrets=new SecretsService(),importer=new GoSnapshotImporter(database,secrets),source=snapshot();
 // count只接受本文件固定表名，测试来源不能控制SQL标识符。
 const count=async table=>Number((await database.query(`SELECT count(*)AS count FROM ${table}`)).rows[0].count);
 try{
  await suite.test('orphan historical rows make the target nonempty and cannot be overwritten',async()=>{
   await database.query("INSERT INTO top_ups(user_id,amount,money,trade_no,payment_method,payment_provider,create_time,complete_time,status,is_historical)VALUES(0,0,0,'preexisting','','',0,0,'pending',true)");
   try{await assert.rejects(importer.import(source),/empty/iu);assert.equal(await count('users'),0);assert.equal(await count('top_ups'),1);}finally{await database.query('DELETE FROM top_ups');}
   await database.query('INSERT INTO redemptions(user_id,name,key_hash,key_ciphertext,quota,created_time)VALUES(0,$1,$2,$3,1,0)',['preexisting',keyHash('fixture-existing-code'),secrets.encrypt('fixture-existing-code')]);
   try{await assert.rejects(importer.import(source),/empty/iu);assert.equal(await count('users'),0);assert.equal(await count('redemptions'),1);}finally{await database.query('DELETE FROM redemptions');}
  });
  await suite.test('invalid and duplicate source history roll back users, codes, options and archives',async()=>{
   for(const mutate of [value=>{value.top_ups[0].money=-1;},value=>{value.top_ups[0].money='9.99';},value=>{value.top_ups[1].trade_no=value.top_ups[0].trade_no;},value=>{value.redemptions[0].quota=Number.MAX_SAFE_INTEGER+1;},value=>{value.redemptions[1].key=value.redemptions[0].key;},value=>{value.redemptions[0].key='';}]){
    const invalid=structuredClone(source);mutate(invalid);await assert.rejects(importer.import(invalid));
    for(const table of ['users','redemptions','top_ups','go_source_rows','go_imports','wallet_transactions','usage_logs','billing_ledger'])assert.equal(await count(table),0,table);
   }
  });
  await suite.test('end-of-import comparison failure rolls back native rows, encrypted settings and complete archive',async()=>{
   await database.query('CREATE FUNCTION corrupt_history_amount()RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.amount=NEW.amount+1; RETURN NEW; END $$');
   await database.query('CREATE TRIGGER corrupt_history_amount BEFORE INSERT ON top_ups FOR EACH ROW EXECUTE FUNCTION corrupt_history_amount()');
   try{
    await assert.rejects(importer.import(source),/verification failed.*top_ups\.amount/iu);
    for(const table of ['users','redemptions','top_ups','gateway_settings','go_source_rows','go_imports','wallet_transactions','billing_ledger'])assert.equal(await count(table),0,table);
   }finally{await database.query('DROP TRIGGER corrupt_history_amount ON top_ups');await database.query('DROP FUNCTION corrupt_history_amount()');}
  });
  await suite.test('native history maps every Go field and encrypts redemption bearer secrets',async()=>{
   const report=await importer.import(source);assert.equal(report.counts.redemptions,3);assert.equal(report.counts.top_ups,4);assert.deepEqual(report.comparison,{ok:true,differences:[]});
   const codes=(await database.query('SELECT * FROM redemptions ORDER BY id')).rows,orders=(await database.query('SELECT * FROM top_ups ORDER BY id')).rows;
   assert.equal(codes.length,3,'redemptions must be native rows, not archive-only');assert.equal(orders.length,4,'top-up history must be native rows');
   for(const [index,code]of codes.entries()){
    const original=source.redemptions[index];for(const key of ['id','user_id','status','quota','created_time','redeemed_time','expired_time','used_user_id'])assert.equal(Number(code[key]),original[key],key);
    assert.equal(code.name,original.name);assert.equal(code.key_hash,keyHash(original.key));assert.equal(secrets.decrypt(code.key_ciphertext),original.key);assert.equal(JSON.stringify(code).includes(original.key),false);assert.equal(Number(code.use_generation),0);assert.equal(code.deleted_at?.toISOString()??null,original.deleted_at);
   }
   for(const [index,order]of orders.entries()){
    const original=source.top_ups[index];for(const key of ['id','user_id','amount','money','create_time','complete_time'])assert.equal(Number(order[key]),original[key],key);
    for(const key of ['trade_no','payment_method','payment_provider','status'])assert.equal(order[key],original[key],key);assert.equal(order.is_historical,true);
   }
   const user=(await database.query('SELECT quota,used_quota,request_count,aff_quota,aff_history_quota FROM users WHERE id=8')).rows[0];assert.deepEqual(Object.fromEntries(Object.entries(user).map(([key,value])=>[key,Number(value)])),{quota:7654321,used_quota:1234,request_count:9,aff_quota:700000,aff_history_quota:900000});
   for(const table of ['wallet_transactions','billing_ledger','usage_logs','auth_sessions'])assert.equal(await count(table),0,table);
   const archived=(await database.query("SELECT row_ciphertext FROM go_source_rows WHERE source_table='redemptions'AND ordinal=0")).rows[0];assert.equal(archived.row_ciphertext.includes(source.redemptions[0].key),false);
  });
  await suite.test('read-only verification detects every mapped history field without leaking original values',async()=>{
   for(const [table,sourceTable,id,changes]of [
    ['redemptions','redemptions',21,{user_id:0,name:'changed',status:2,quota:9,created_time:1,redeemed_time:2,expired_time:3,used_user_id:4,use_generation:1,deleted_at:'2025-01-01T00:00:00.000Z',key_hash:keyHash('different-code'),key_ciphertext:secrets.encrypt('different-secret')}],
    ['top_ups','top_ups',31,{user_id:0,amount:99,money:2.34,trade_no:'changed-order',payment_method:'changed-method',payment_provider:'changed-provider',create_time:1,complete_time:2,status:'expired',is_historical:false}],
   ]){
    for(const [column,value]of Object.entries(changes)){
     const original=(await database.query(`SELECT * FROM ${table} WHERE id=$1`,[id])).rows[0][column];await database.query(`UPDATE ${table} SET ${column}=$1 WHERE id=$2`,[value,id]);
     const changed=await importer.verify(source);assert.equal(changed.ok,false,`${table}.${column}`);assert.ok(changed.differences.includes(`${sourceTable}.${column}:${id}`),JSON.stringify(changed));assert.equal(JSON.stringify(changed).includes(source.redemptions[0].key),false);
     await database.query(`UPDATE ${table} SET ${column}=$1 WHERE id=$2`,[original,id]);
    }
   }
   assert.deepEqual(await importer.verify(source),{ok:true,differences:[]});
  });
  await suite.test('NUMERIC money comparison detects drift smaller than JavaScript float precision',async()=>{
   const original=(await database.query('SELECT money FROM top_ups WHERE id=31')).rows[0].money;
   await database.query("UPDATE top_ups SET money='9.99000000000000000001'WHERE id=31");
   try{const changed=await importer.verify(source);assert.equal(changed.ok,false);assert.ok(changed.differences.includes('top_ups.money:31'));}finally{await database.query('UPDATE top_ups SET money=$1 WHERE id=31',[original]);}
   assert.deepEqual(await importer.verify(source),{ok:true,differences:[]});
  });
  await suite.test('reimport refuses existing histories and both native sequences advance beyond source IDs',async()=>{
   await assert.rejects(importer.import(source),/empty/iu);
   assert.equal(Number((await database.query("SELECT nextval(pg_get_serial_sequence('redemptions','id'))AS id")).rows[0].id),25);
   assert.equal(Number((await database.query("SELECT nextval(pg_get_serial_sequence('top_ups','id'))AS id")).rows[0].id),35);
  });
 }finally{await database.onModuleDestroy();process.env.DATABASE_URL=sourceURL;await admin.query(`DROP SCHEMA "${schema}"CASCADE`);await admin.end();}
});
