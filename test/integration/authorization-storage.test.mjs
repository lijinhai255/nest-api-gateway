import 'reflect-metadata';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {Pool} from 'pg';
import {DataSource} from 'typeorm';
const root=process.env.AUTHORIZATION_TEST_DIST??'../../dist';
const {AuthorizationService,AUTHORIZATION_POLICY_LOCK}=await import(`${root}/modules/authorization/authorization.service.js`);
const {DatabaseService}=await import(`${root}/infrastructure/database/database.service.js`);
const {AuthorizationPolicyEntity}=await import(`${root}/modules/authorization/authorization.entities.js`);
const {AuthorizationModule}=await import(`${root}/modules/authorization/authorization.module.js`);
/** 新模块只做内部规则存储，不挂任何HTTP controller或更改实际用户权限入口。 */
test('authorization module has no HTTP controllers',()=>assert.deepEqual(Reflect.getMetadata('controllers',AuthorizationModule)??[],[]));
/** 真实PG随机schema；不创建/读取Go私有casbin，不接Auth/Users业务。 */
test('authorization storage keeps source overrides atomic and isolates mutation locks',async suite=>{
 const source=process.env.DATABASE_URL;assert.ok(source);const admin=new Pool({connectionString:source,max:2}),schema='authorization_'+randomUUID().replaceAll('-','');await admin.query(`CREATE SCHEMA "${schema}"`);
 const scoped=new URL(source);scoped.searchParams.set('options',`-c search_path=${schema}`);process.env.DATABASE_URL=scoped.href;const db=new DatabaseService();
 // 只在测试自身DataSource显式注册新实体；Root index保持不动。
 db.dataSource.setOptions({entities:[...db.dataSource.options.entities,AuthorizationPolicyEntity]});
 try{
  await db.onModuleInit();const service=new AuthorizationService(db);const change=(id,matrix)=>db.transaction(async client=>{await service.lockPolicy(client,'exclusive');await service.replaceUserPermissions(client,id,matrix);});
  await suite.test('migration seeds exactly source admin defaults and standalone metadata',async()=>{
   assert.equal((await service.capabilities(7,10)).channel.read,true);assert.equal((await service.capabilities(7,10)).audit.read,false);
   assert.equal((await db.query('SELECT count(*) FROM authorization_policy_rules')).rows[0].count,'3');
   assert.equal(db.dataSource.getMetadata(AuthorizationPolicyEntity).tableName,'authorization_policy_rules');
  });
  await suite.test('exclusive active same-pool transaction is mandatory even when the matrix is empty',async()=>{
   await assert.rejects(service.replaceUserPermissions(db,7,{}));
   await assert.rejects(db.transaction(async client=>service.replaceUserPermissions(client,7,{})),/lock/iu);
   await assert.rejects(db.transaction(async client=>{await service.lockPolicy(client,'shared');await service.replaceUserPermissions(client,7,{});}),/lock/iu);
   // 一个真正的外部DataSource事务也不能冒充业务唯一池。
   const foreign=new DataSource({type:'postgres',url:scoped.href,entities:[],synchronize:false});await foreign.initialize();const runner=foreign.createQueryRunner();await runner.startTransaction();
   try{await assert.rejects(service.lockPolicy({manager:runner.manager,query:async()=>{throw Error('must not execute');}},'exclusive'),/transaction/iu);}finally{await runner.rollbackTransaction();await runner.release();await foreign.destroy();}
  });
  await suite.test('resource replacements ignore unknowns preserve other resources and never freeze the whole matrix',async()=>{
   await change(7,{channel:{read:true,write:false,sensitive_write:true,unknown:true},audit:{read:true},unknown:{read:true}});
   const rows=await service.readRules();assert.equal(rows.filter(row=>row.subject==='user:7').length,3);assert.equal((await service.capabilities(8,10)).channel.sensitive_write,false);
   await change(7,{});assert.equal((await service.capabilities(7,10)).audit.read,true);
   await change(7,{channel:{read:false}});const caps=await service.capabilities(7,10);assert.equal(caps.channel.read,false);assert.equal(caps.channel.write,true);assert.equal(caps.channel.sensitive_write,false);assert.equal(caps.audit.read,true);
   await change(7,{channel:null});assert.equal((await service.capabilities(7,10)).channel.read,true);assert.equal((await service.capabilities(7,10)).audit.read,true);
   await db.transaction(async client=>{await service.lockPolicy(client,'exclusive');await service.clearUserPermissions(client,7);});assert.equal((await service.capabilities(7,10)).audit.read,false);
  });
  await suite.test('legacy scoped rules remain stored verbatim but deny instead of restoring role grants',async()=>{
   await db.query("INSERT INTO authorization_policy_rules(ptype,subject,resource,action,effect,legacy_scope,source_ordinal)VALUES('p','user:9','channel','read','allow','own',4)");
   assert.equal((await service.capabilities(9,10)).channel.read,false);const rows=await service.readRules();assert.equal(rows.find(row=>row.subject==='user:9').legacyScope,'own');
   await change(9,{channel:{read:true}});assert.equal((await service.capabilities(9,10)).channel.read,true);
  });
  await suite.test('permission input is frozen before the first asynchronous transaction assertion',async()=>{
   const matrix={channel:{write:false}};
   await db.transaction(async client=>{
    await service.lockPolicy(client,'exclusive');let entered,release;const reached=new Promise(resolve=>{entered=resolve;}),barrier=new Promise(resolve=>{release=resolve;});
    const wrapped={manager:client.manager,query:async(sql,params)=>{if(sql.includes('FROM pg_locks')){entered();await barrier;}return client.query(sql,params);}};
    const pending=service.replaceUserPermissions(wrapped,15,matrix);await reached;matrix.channel.write=true;release();await pending;
   });
   assert.equal((await service.capabilities(15,10)).channel.write,false);
  });
  await suite.test('requested permission cannot change while its database snapshot is pending',async()=>{
   await change(13,{channel:{write:false}});const permission={resource:'channel',action:'write'};
   await db.transaction(async client=>{
    let entered,release;const reached=new Promise(resolve=>{entered=resolve;}),barrier=new Promise(resolve=>{release=resolve;});
    const wrapped={manager:client.manager,query:async(sql,params)=>{if(sql.includes('FROM authorization_policy_rules')){entered();await barrier;}return client.query(sql,params);}};
    const pending=service.can(13,10,permission,wrapped);await reached;permission.action='read';release();assert.equal(await pending,false);
   });
  });
  await suite.test('rollback and DB trigger suppression or rewrite cannot commit a fabricated grant set',async()=>{
   await change(10,{channel:{write:false}});
   await assert.rejects(db.transaction(async client=>{await service.lockPolicy(client,'exclusive');await service.replaceUserPermissions(client,10,{channel:{write:true}});throw Error('synthetic rollback');}));assert.equal((await service.capabilities(10,10)).channel.write,false);
   for(const statement of ['RETURN NULL;','NEW.effect=\'allow\';RETURN NEW;']){
    await db.query(`CREATE FUNCTION corrupt_authorization()RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ${statement} END $$`);await db.query('CREATE TRIGGER corrupt_authorization BEFORE INSERT ON authorization_policy_rules FOR EACH ROW EXECUTE FUNCTION corrupt_authorization()');
    try{await assert.rejects(change(11,{channel:{write:false}}));assert.equal((await service.readRules()).filter(row=>row.subject==='user:11').length,0);}finally{await db.query('DROP TRIGGER corrupt_authorization ON authorization_policy_rules');await db.query('DROP FUNCTION corrupt_authorization()');}
   }
   await db.query("CREATE FUNCTION suppress_authorization_delete()RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$");await db.query('CREATE TRIGGER suppress_authorization_delete BEFORE DELETE ON authorization_policy_rules FOR EACH ROW EXECUTE FUNCTION suppress_authorization_delete()');
   try{await assert.rejects(change(10,{channel:null}));assert.equal((await service.capabilities(10,10)).channel.write,false);}finally{await db.query('DROP TRIGGER suppress_authorization_delete ON authorization_policy_rules');await db.query('DROP FUNCTION suppress_authorization_delete()');}
  });
  await suite.test('shared mutation policy lock linearizes revocation until the actual transaction commits',async()=>{
   const reader=await db.dataSource.createQueryRunner();await reader.startTransaction();await reader.query('SELECT pg_advisory_xact_lock_shared($1)',[AUTHORIZATION_POLICY_LOCK]);
   const writer=change(12,{channel:{read:false}});let released=false;
   try{
    // PG真实advisory等待是屏障；不靠固定sleep断言授权锁生效。
    const deadline=Date.now()+5000;while(true){const waiting=(await db.query("SELECT EXISTS(SELECT 1 FROM pg_locks WHERE locktype='advisory' AND objid=$1::oid AND NOT granted) AS waiting",[AUTHORIZATION_POLICY_LOCK])).rows[0].waiting;if(waiting)break;if(Date.now()>deadline)throw Error('writer never waited for policy lock');await new Promise(resolve=>setTimeout(resolve,10));}
    assert.equal((await service.capabilities(12,10)).channel.read,true);await reader.commitTransaction();released=true;await writer;assert.equal((await service.capabilities(12,10)).channel.read,false);
   }finally{if(!released)await reader.rollbackTransaction();await reader.release();await writer;}
  });
 }finally{await db.onModuleDestroy();await admin.query(`DROP SCHEMA "${schema}" CASCADE`);await admin.end();process.env.DATABASE_URL=source;}
});
