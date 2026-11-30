import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {Pool} from 'pg';
const root=process.env.AUDIT_TEST_DIST??'../../dist';
const {DatabaseService}=await import(`${root}/infrastructure/database/database.service.js`);

/** 独立合成PG验证审计与usage/用户删除隔离、原始JSON/整数及来源收据；不访问Go或业务库。 */
test('independent audit storage preserves source JSON numbers and retained provenance without user cascades',async suite=>{
 // original/schema/admin只管理本轮临时namespace，配置最终恢复。
 const original=process.env.DATABASE_URL;assert.ok(original);const schema='audit_storage_'+randomUUID().replaceAll('-',''),admin=new Pool({connectionString:original,max:1});await admin.query(`CREATE SCHEMA "${schema}"`);
 const scoped=new URL(original);scoped.searchParams.set('options',`-c search_path=${schema}`);process.env.DATABASE_URL=scoped.href;const db=new DatabaseService();
 try{
  await db.onModuleInit();
  await suite.test('production metadata registers separate audit and immutable source receipt with no owner relation',()=>{
   assert.equal(db.dataSource.hasMetadata('GoAuditLog'),true);const metadata=db.dataSource.getMetadata('GoAuditLog');assert.equal(metadata.tableName,'audit_logs');assert.equal(metadata.findColumnWithPropertyName('other').type,'json');assert.equal(metadata.findColumnWithPropertyName('other').isSelect,false);assert.equal(metadata.findColumnWithPropertyName('source_fingerprint').isSelect,false);assert.ok(metadata.relations.every(relation=>relation.inverseEntityMetadata.tableName!=='users'&&relation.onDelete==='NO ACTION'));
   assert.equal(db.dataSource.getMetadata('GoAuditImportReceipt').tableName,'go_audit_import_receipts');
  });
  await suite.test('raw metadata number lexemes and full signed int64 identity survive SQL and safe ORM reads',async()=>{
   const other='{"op":{"action":"fixture","params":{"large":9223372036854775807,"decimal":0.1234567890123456789,"exponent":1e400}}}';
   await db.query('INSERT INTO audit_logs(id,event_id,user_id,actor_role,created_at,category,action,other)VALUES($1,$2,7,1,$3,$4,$5,$6::json)',['9223372036854775807','source-exact','9007199254740993','security','fixture',other]);
   const row=(await db.query("SELECT id,created_at,other::text AS other_json FROM audit_logs WHERE event_id='source-exact'")).rows[0];assert.equal(row.id,'9223372036854775807');assert.equal(row.created_at,'9007199254740993');assert.equal(row.other_json,other);
   const entity=await db.repository('GoAuditLog').findOneByOrFail({id:'9223372036854775807'});assert.equal(entity.id,'9223372036854775807');assert.equal(Object.hasOwn(entity,'other'),false);assert.equal(Object.hasOwn(entity,'source_fingerprint'),false);
  });
  await suite.test('audit rows are not cascade deleted or blocked by an unrelated user or usage cleanup',async()=>{
   const id=(await db.query("INSERT INTO users(username,password_hash)VALUES('audit-retained','')RETURNING id")).rows[0].id;
   await db.query("INSERT INTO audit_logs(event_id,user_id,actor_role,category,action)VALUES('retained-owner',$1,1,'security','retained')",[id]);
   assert.equal((await db.query("SELECT count(*) AS n FROM pg_constraint WHERE conrelid='audit_logs'::regclass AND confrelid='users'::regclass AND contype='f'")).rows[0].n,'0');
   await db.query('DELETE FROM users WHERE id=$1',[id]);await db.query('DELETE FROM usage_logs');assert.equal((await db.query("SELECT count(*) AS n FROM audit_logs WHERE event_id='retained-owner'")).rows[0].n,'1');
  });
  await suite.test('source rows require matched retained provenance and cannot orphan their import receipt',async()=>{
   const fingerprint='a'.repeat(64),digest='b'.repeat(64);
   await db.transaction(async client=>{
    await client.query('INSERT INTO go_imports(fingerprint,source_counts)VALUES($1,$2::jsonb)',[fingerprint,JSON.stringify({audit_logs:1})]);
    await client.query('INSERT INTO go_audit_import_receipts(fingerprint,source_count,source_digest)VALUES($1,1,$2)',[fingerprint,digest]);
    await client.query("INSERT INTO audit_logs(event_id,user_id,actor_role,source_fingerprint,source_ordinal)VALUES('imported-event',7,100,$1,0)",[fingerprint]);
   });
   await assert.rejects(db.query('DELETE FROM go_audit_import_receipts WHERE fingerprint=$1',[fingerprint]),error=>error.code==='23503');
   await assert.rejects(db.query("INSERT INTO audit_logs(event_id,user_id,actor_role,source_fingerprint)VALUES('half-provenance',7,100,$1)",[fingerprint]),error=>error.code==='23514');
   await assert.rejects(db.query("INSERT INTO audit_logs(event_id,user_id,actor_role,source_fingerprint,source_ordinal)VALUES('duplicate-source',7,100,$1,0)",[fingerprint]),error=>error.code==='23505');
   assert.equal((await db.query("SELECT count(*) AS n FROM audit_logs WHERE source_fingerprint=$1",[fingerprint])).rows[0].n,'1');
  });
 }finally{await db.onModuleDestroy();process.env.DATABASE_URL=original;await admin.query(`DROP SCHEMA "${schema}" CASCADE`);await admin.end();}
});
