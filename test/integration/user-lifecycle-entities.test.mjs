import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {Pool} from 'pg';
const root=process.env.LIFECYCLE_ENTITY_TEST_DIST??'../../dist';
const {DatabaseService}=await import(`${root}/infrastructure/database/database.service.js`),{UserEntity}=await import(`${root}/infrastructure/database/entities/identity.entities.js`),{ApiKeyEntity}=await import(`${root}/infrastructure/database/entities/key.entities.js`);
/** 只写随机schema中的合成财务身份，验证030与真实TypeORM元数据/仓储一致，不执行真实账户删除。 */
test('lifecycle private schema remains hidden and financial credential tombstones retain real identity relations',async suite=>{
 const original=process.env.DATABASE_URL;assert.ok(original);const pool=new Pool({connectionString:original,max:1}),schema='lifecycle_entity_'+randomUUID().replaceAll('-','');await pool.query(`CREATE SCHEMA "${schema}"`);const url=new URL(original);url.searchParams.set('options',`-c search_path=${schema}`);process.env.DATABASE_URL=url.href;const db=new DatabaseService();
 try{
  await db.onModuleInit();
  await suite.test('production EntitySchema reflects private markers nullable shredded credentials and only partial username uniqueness',()=>{
   const user=db.dataSource.getMetadata(UserEntity),key=db.dataSource.getMetadata(ApiKeyEntity),u=user.findColumnWithPropertyName('purged_at'),k=key.findColumnWithPropertyName('purged_at');assert.ok(u,'UserEntity private purge column missing');assert.ok(k,'ApiKeyEntity private purge column missing');assert.equal(u.isSelect,false);assert.equal(k.isSelect,false);assert.equal(u.isNullable,true);assert.equal(k.isNullable,true);
   assert.equal(key.findColumnWithPropertyName('key_hash').isNullable,true);assert.equal(key.findColumnWithPropertyName('key_ciphertext').isNullable,true);assert.equal(user.uniques.some(unique=>unique.columns.some(column=>column.propertyName==='username')),false);assert.ok(user.indices.some(index=>index.isUnique&&index.columns.length===1&&index.columns[0].propertyName==='username'&&/purged_at.*IS NULL/i.test(index.where??'')));
  });
  await suite.test('actual partial unique index preserves soft-name occupation but permits multiple scrubbed owners and a fresh independent identity',async()=>{
   const first=(await db.query("INSERT INTO users(username,password_hash,quota)VALUES('reusable-lifecycle','synthetic-hash',211)RETURNING id")).rows[0].id;
   await db.query("UPDATE users SET deleted_at=now() WHERE id=$1",[first]);await assert.rejects(db.query("INSERT INTO users(username,password_hash)VALUES('reusable-lifecycle','other-hash')"),error=>error.code==='23505');
   await db.query("UPDATE users SET purged_at=now(),status=2,username='',password_hash='',group_name='' WHERE id=$1",[first]);
   await db.query("INSERT INTO users(username,password_hash,role,status,group_name,deleted_at,purged_at)VALUES('','',1,2,'',now(),now())");
   const fresh=(await db.query("INSERT INTO users(username,password_hash)VALUES('reusable-lifecycle','fresh-hash')RETURNING id,quota")).rows[0];assert.notEqual(fresh.id,first);assert.equal(fresh.quota,'0');assert.equal(await db.repository(UserEntity).findOneBy({id:Number(first)}),null);const internal=await db.repository(UserEntity).findOne({where:{id:Number(first)},withDeleted:true});assert.equal(internal.quota,211);assert.equal(Object.hasOwn(internal,'purged_at'),false);
  });
  await suite.test('shredded Key preserves its financial parent relation and cannot weaken live credential constraints',async()=>{
   const user=(await db.query("INSERT INTO users(username,password_hash,quota)VALUES('key-lifecycle-parent','synthetic-hash',127)RETURNING id")).rows[0],key=(await db.query("INSERT INTO api_keys(user_id,name,key_hash,key_ciphertext,remain_quota,used_quota,created_time)VALUES($1,'normal',repeat('a',64),'synthetic-cipher',19,23,1)RETURNING id",[user.id])).rows[0];
   await assert.rejects(db.query('UPDATE api_keys SET key_hash=NULL,key_ciphertext=NULL WHERE id=$1',[key.id]));
   await db.query("UPDATE api_keys SET name='[deleted]',key_hash=NULL,key_ciphertext=NULL,status=2,expired_time=-1,model_limits_enabled=false,model_limits='',group_name='',allow_ips='',default_model='',auto_groups='',cross_group_retry=false,allow_user_quota_query=false,deleted_at=now(),purged_at=now() WHERE id=$1",[key.id]);
   assert.equal(await db.repository(ApiKeyEntity).findOneBy({id:Number(key.id)}),null);const internal=await db.repository(ApiKeyEntity).findOne({where:{id:Number(key.id)},withDeleted:true,relations:{user:true}});assert.equal(internal.remain_quota,19);assert.equal(internal.used_quota,23);assert.equal(internal.user.id,Number(user.id));assert.equal(Object.hasOwn(internal,'purged_at'),false);assert.equal(internal.key_ciphertext,null);
  });
 }finally{await db.onModuleDestroy();await pool.query(`DROP SCHEMA "${schema}" CASCADE`);await pool.end();if(original===undefined)delete process.env.DATABASE_URL;else process.env.DATABASE_URL=original;}
});
