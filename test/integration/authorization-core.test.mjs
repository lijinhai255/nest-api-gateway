import 'reflect-metadata';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {Pool} from 'pg';
import {DataSource} from 'typeorm';
const root=process.env.AUTHORIZATION_TEST_DIST??'../../dist';
const {AuthorizationService,AUTHORIZATION_POLICY_LOCK}=await import(`${root}/modules/authorization/authorization.service.js`);
const {DatabaseService}=await import(`${root}/infrastructure/database/database.service.js`);
/** 验证Go RequirePermission的403消息；内部前置条件错误不得伪装成用户无权。 */
function denied(error){assert.equal(error.getStatus(),403);assert.deepEqual(error.getResponse(),{success:false,message:'Unauthorized, insufficient privileges'});return true;}
/** 轮询PG真正等待状态作为并发屏障，避免用固定延时猜测锁生效。 */
async function waiting(db){const deadline=Date.now()+5000;while(true){if((await db.query("SELECT 1 FROM pg_locks WHERE locktype='advisory' AND classid=0 AND objid=$1::oid AND objsubid=1 AND NOT granted",[AUTHORIZATION_POLICY_LOCK])).rows.length)return;if(Date.now()>deadline)throw Error('policy lock waiter not observed');await new Promise(resolve=>setTimeout(resolve,10));}}
/** 只使用合成PG随机schema，完整迁移来自当前固定源码，不连接Go/私有policy。 */
test('protected authorization core uses real locks and current same-pool policy',async suite=>{
 const source=process.env.DATABASE_URL;assert.ok(source);
 const admin=new Pool({connectionString:source,max:2}),schema='authorization_core_'+randomUUID().replaceAll('-','');await admin.query(`CREATE SCHEMA "${schema}"`);
 const scoped=new URL(source);scoped.searchParams.set('options',`-c search_path=${schema}`);process.env.DATABASE_URL=scoped.href;
 const db=new DatabaseService();
 try{
  await db.onModuleInit();const service=new AuthorizationService(db),actor={id:7,role:10},write={resource:'channel',action:'write'};
  await suite.test('real shared and exclusive locks both return the full current matrix',async()=>{
   assert.equal(typeof service.assertPermissions,'function');
   for(const mode of ['shared','exclusive'])await db.transaction(async client=>{
    await service.lockPolicy(client,mode);
    assert.deepEqual(await service.assertPermissions(client,actor,[write]),await service.capabilities(actor.id,actor.role,client));
   });
  });
  await suite.test('missing lock is rejected without acquiring one even for root or empty requirements',async()=>{
   for(const fact of [actor,{id:1,role:100}])await db.transaction(async client=>{
    await assert.rejects(service.assertPermissions(client,fact,[]),/authorization policy lock/iu);
    assert.equal((await client.query("SELECT count(*) FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='advisory'")).rows[0].count,'0');
   });
  });
  await suite.test('another backend lock and the two-integer advisory namespace cannot substitute',async()=>{
   const owner=db.dataSource.createQueryRunner();await owner.startTransaction();await owner.query('SELECT pg_advisory_xact_lock_shared($1)',[AUTHORIZATION_POLICY_LOCK]);
   try{await db.transaction(async client=>{
    await client.query('SELECT pg_advisory_xact_lock_shared(0,$1)',[AUTHORIZATION_POLICY_LOCK]);
    await assert.rejects(service.assertPermissions(client,actor,[write]),/authorization policy lock/iu);
   });}finally{await owner.rollbackTransaction();await owner.release();}
  });
  await suite.test('inactive and foreign same-server transactions are rejected',async()=>{
   await assert.rejects(service.assertPermissions(db,actor,[write]),/same-pool active transaction/iu);
   const runner=db.dataSource.createQueryRunner();await runner.connect();
   try{await assert.rejects(service.assertPermissions({manager:runner.manager,query:async()=>{throw Error('must not query');}},actor,[write]),/same-pool active transaction/iu);}finally{await runner.release();}
   const foreign=new DataSource({type:'postgres',url:scoped.href,entities:[],synchronize:false});await foreign.initialize();const other=foreign.createQueryRunner();await other.startTransaction();
   try{await other.query('SELECT pg_advisory_xact_lock_shared($1)',[AUTHORIZATION_POLICY_LOCK]);await assert.rejects(service.assertPermissions({manager:other.manager,query:async()=>{throw Error('must not query');}},actor,[write]),/same-pool active transaction/iu);}finally{await other.rollbackTransaction();await other.release();await foreign.destroy();}
  });
  await suite.test('deny is source 403 and root versus member fastpaths preserve thresholds',async()=>{
   await db.transaction(async client=>{await service.lockPolicy(client,'shared');
    await assert.rejects(service.assertPermissions(client,actor,[{resource:'audit',action:'read'}]),denied);
    await assert.rejects(service.assertPermissions(client,{id:7,role:1},[write]),denied);
    await assert.rejects(service.assertPermissions(client,actor,[{resource:'unknown',action:'read'}]),denied);
    for(const role of [100,101])assert.equal((await service.assertPermissions(client,{id:1,role},[{resource:'unknown',action:'read'}])).channel.write,true);
    assert.equal((await service.assertPermissions(client,{id:7,role:1},[])).channel.write,false);
   });
  });
  await suite.test('actor and permission descriptors are frozen before the first awaited lock inspection',async()=>{
   await db.transaction(async client=>{
    await service.lockPolicy(client,'exclusive');await service.replaceUserPermissions(client,7,{channel:{write:false}});
   });
   await db.transaction(async client=>{
    await service.lockPolicy(client,'shared');let entered,release;
    const reached=new Promise(resolve=>{entered=resolve;}),barrier=new Promise(resolve=>{release=resolve;});
    const wrapped={manager:client.manager,query:async(sql,params)=>{if(sql.includes('FROM pg_locks')){entered();await barrier;}return client.query(sql,params);}};
    const fact={id:7,role:10},permission={resource:'channel',action:'write'},required=[permission];
    const result=service.assertPermissions(wrapped,fact,required);await reached;
    fact.id=1;fact.role=100;permission.action='read';required.length=0;release();await assert.rejects(result,denied);
   });
  });
  await suite.test('readback is current and a committed revocation denies the next protected transaction',async()=>{
   for(const allowed of [true,false,true]){
    await db.transaction(async client=>{await service.lockPolicy(client,'exclusive');await service.replaceUserPermissions(client,8,{channel:{write:allowed}});});
    await db.transaction(async client=>{await service.lockPolicy(client,'shared');
     if(allowed)assert.equal((await service.assertPermissions(client,{id:8,role:10},[write])).channel.write,true);
     else await assert.rejects(service.assertPermissions(client,{id:8,role:10},[write]),denied);
    });
   }
  });
  await suite.test('an old repeatable-read snapshot cannot authorize after a revocation commits',async()=>{
   const runner=db.dataSource.createQueryRunner();await runner.startTransaction('REPEATABLE READ');
   const client={manager:runner.manager,query:async(sql,params)=>({rows:await runner.query(sql,params)})};
   try{
    // 先固定旧grant快照；后续真实另一事务完成撤权，当前RR仍能读取旧值。
    await runner.query('SELECT count(*) FROM authorization_policy_rules');
    await db.transaction(async transaction=>{await service.lockPolicy(transaction,'exclusive');await service.replaceUserPermissions(transaction,17,{channel:{write:false}});});
    await service.lockPolicy(client,'shared');
    assert.equal(await service.can(17,10,write,client),true);
    assert.equal(await service.can(17,10,write),false);
    await assert.rejects(service.assertPermissions(client,{id:17,role:10},[write]),/read committed/iu);
   }finally{await runner.rollbackTransaction();await runner.release();}
  });
  await suite.test('a protected transaction holds its shared lock until commit before revocation can finish',async()=>{
   const runner=db.dataSource.createQueryRunner();await runner.startTransaction();
   const client={manager:runner.manager,query:async(sql,params)=>({rows:await runner.query(sql,params)})};
   let writer;
   try{
    await service.lockPolicy(client,'shared');assert.equal((await service.assertPermissions(client,{id:8,role:10},[write])).channel.write,true);
    writer=db.transaction(async transaction=>{await service.lockPolicy(transaction,'exclusive');await service.replaceUserPermissions(transaction,8,{channel:{write:false}});});
    await waiting(db);await runner.commitTransaction();await writer;
    await db.transaction(async transaction=>{await service.lockPolicy(transaction,'shared');await assert.rejects(service.assertPermissions(transaction,{id:8,role:10},[write]),denied);});
   }finally{if(runner.isTransactionActive)await runner.rollbackTransaction();await runner.release();if(writer)await writer;}
  });
 }finally{await db.onModuleDestroy();await admin.query(`DROP SCHEMA "${schema}" CASCADE`);await admin.end();process.env.DATABASE_URL=source;}
});
