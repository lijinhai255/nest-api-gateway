import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {Pool} from 'pg';
const compiled=process.env.LIFECYCLE_VIEWS_DIST??'../../dist';
const {DatabaseService}=await import(`${compiled}/infrastructure/database/database.service.js`),{SecretsService}=await import(`${compiled}/common/secrets.service.js`),{UsageService}=await import(`${compiled}/modules/usage/usage.service.js`),{KeyUsageService}=await import(`${compiled}/modules/key-usage/key-usage.service.js`),{TaskHistoryService}=await import(`${compiled}/modules/task-runtime/task-history.service.js`);
/** 随机schema验证删除后的真实SQL展示：历史仍在，实时关联不能显示私有金融空壳名称。 */
test('deleted account projections preserve financial snapshots and hide private tombstone lookups',async suite=>{
 const original=process.env.DATABASE_URL;assert.ok(original);const admin=new Pool({connectionString:original,max:1}),schema='lifecycle_views_'+randomUUID().replaceAll('-','');await admin.query(`CREATE SCHEMA "${schema}"`);const scoped=new URL(original);scoped.searchParams.set('options',`-c search_path=${schema}`);process.env.DATABASE_URL=scoped.href;const db=new DatabaseService();
 try{
  await db.onModuleInit();const secrets=new SecretsService(),usage=new UsageService(db,secrets),tasks=new TaskHistoryService(db,secrets),hour=Math.floor(Date.now()/3600000)*3600;
  const soft=Number((await db.query("INSERT INTO users(username,password_hash,deleted_at)VALUES('soft-view','synthetic',now())RETURNING id")).rows[0].id),hard=Number((await db.query("INSERT INTO users(username,password_hash,status,group_name,deleted_at,purged_at)VALUES('','',2,'',now(),now())RETURNING id")).rows[0].id);
  const softKey=Number((await db.query("INSERT INTO api_keys(user_id,name,key_hash,key_ciphertext,created_time)VALUES($1,'soft-key',repeat('a',64),'synthetic',0)RETURNING id",[soft])).rows[0].id),hardKey=Number((await db.query("INSERT INTO api_keys(user_id,name,key_hash,key_ciphertext,status,group_name,created_time,deleted_at,purged_at)VALUES($1,'[deleted]',NULL,NULL,2,'',0,now(),now())RETURNING id",[hard])).rows[0].id);
  for(const [owner,key,model]of[[soft,softKey,'soft-live'],[hard,hardKey,'hard-live']]){
   const request=randomUUID();await db.query("INSERT INTO billing_ledger(request_id,user_id,key_id,channel_id,model_name,state,reserved,input_rate,output_rate,is_stream)VALUES($1,$2,$3,0,$4,'settled',7,1,1,false)",[request,owner,key,model]);await db.query("INSERT INTO usage_logs(request_id,user_id,token_id,channel,model_name,type,quota,prompt_tokens,completion_tokens,use_time,is_stream,created_at)VALUES($1,$2,$3,0,$4,2,7,2,3,1,false,$5)",[request,owner,key,model,hour]);
   await db.query("INSERT INTO task_history(created_at,updated_at,task_id,platform,user_id,quota,status)VALUES($1,$1,$2,'seed3d',$3,7,'SUCCESS')",[hour,model,owner]);
  }
  await db.query("INSERT INTO usage_logs(user_id,token_id,channel,model_name,type,quota,prompt_tokens,completion_tokens,use_time,is_stream,created_at,is_historical,source_username,source_token_name)VALUES($1,$2,0,'hard-history',2,13,1,2,1,false,$3,true,'original-owner','original-key')",[hard,hardKey,hour]);await db.query("INSERT INTO go_quota_data(id,user_id,username,model_name,created_at,token_used,count,quota)VALUES(1,$1,'original-owner','hard-history',$2,3,1,13)",[hard,hour]);
  await suite.test('admin log list and export hide shredded key markers while preserving soft and frozen names',async()=>{
   const logs=await usage.logs({page_size:'100'});assert.equal(logs.total,3);const hardLog=logs.items.find(row=>row.model_name==='hard-live'),softLog=logs.items.find(row=>row.model_name==='soft-live'),old=logs.items.find(row=>row.model_name==='hard-history');assert.equal(hardLog.username,'');assert.equal(hardLog.token_name,'');assert.equal(softLog.username,'soft-view');assert.equal(softLog.token_name,'soft-key');assert.equal(old.username,'original-owner');assert.equal(old.token_name,'original-key');assert.equal((await usage.logs({token_name:'[deleted]'})).total,0);
   const exported=[];assert.equal(await usage.exportLogs({actorId:999,role:100,query:{},signal:new AbortController().signal,onStart(){},async write(row){exported.push(row);}}),3);assert.equal(exported.find(row=>row.model_name==='hard-live').token_name,'');assert.ok(!JSON.stringify(exported).includes('purged_at'));
  });
  await suite.test('ordinary key log SQL shares the safe name fallback for retained history',async()=>{
   // readOnlyView只固定内部已选择ID；这里验证SQL投影，不绕过真实HTTP认证去访问已销毁的Key。
   const service=new KeyUsageService(db,{async readOnlyView(){return{keyId:hardKey};}}),result=await service.logs({});assert.equal(result.data.length,2);assert.equal(result.data.find(row=>row.model_name==='hard-live').token_name,'');assert.equal(result.data.find(row=>row.model_name==='hard-history').token_name,'original-key');
  });
  await suite.test('task usernames follow source scoped user lookup for soft and hard deletion',async()=>{
   const result=await tasks.list({page_size:'100'},{id:999,role:100},false);assert.equal(result.total,2);assert.ok(result.items.every(row=>!Object.hasOwn(row,'username')));assert.equal(result.items.reduce((sum,row)=>sum+row.quota,0),14);
  });
  await suite.test('dashboard history and native usage keep all totals without resurrecting hard identities',async()=>{
   const rows=await usage.data({},undefined,false,true);assert.equal(rows.reduce((sum,row)=>sum+row.quota,0),27);assert.equal(rows.reduce((sum,row)=>sum+row.count,0),3);assert.ok(rows.some(row=>row.username==='original-owner'));assert.ok(rows.some(row=>row.username==='soft-view'));assert.ok(rows.some(row=>row.username===''));assert.equal((await db.query('SELECT count(*) FROM billing_ledger')).rows[0].count,'2');
  });
 }finally{await db.onModuleDestroy();await admin.query(`DROP SCHEMA "${schema}" CASCADE`);await admin.end();process.env.DATABASE_URL=original;}
});
