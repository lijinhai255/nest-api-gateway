import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID,createHash} from 'node:crypto';
import {Pool} from 'pg';
const root=process.env.AUDIT_HYDRATION_TEST_DIST??'../../dist';
const {DatabaseService}=await import(`${root}/infrastructure/database/database.service.js`);
const {SecretsService}=await import(`${root}/common/secrets.service.js`);
const {GoAuditHydrator}=await import(`${root}/infrastructure/database/go-audit-hydrator.js`);

/** 合成受保护快照，不接原Go库；保留大数数字JSON而非先经float解析。 */
test('selective Go audit hydration authenticates archived rows and retains immutable source receipts without reimporting business data',async suite=>{
 const original=process.env.DATABASE_URL,oldKey=process.env.ENCRYPTION_KEY;assert.ok(original);process.env.ENCRYPTION_KEY='a'.repeat(64);const schema='audit_hydrate_'+randomUUID().replaceAll('-',''),admin=new Pool({connectionString:original,max:1});await admin.query(`CREATE SCHEMA "${schema}"`);
 const scoped=new URL(original);scoped.searchParams.set('options',`-c search_path=${schema}`);process.env.DATABASE_URL=scoped.href;const db=new DatabaseService(),secrets=new SecretsService();
 const source={audit_logs:[{id:91,event_id:'go-event-91',user_id:7,username:'historic-name',actor_role:100,created_at:1710000000,category:'operation',action:'user.update',token_ref:'',auth_method:'session',ip:'127.0.0.1',user_agent:'browser',method:'PUT',route:'/api/user',status:200,success:true,request_id:'go-request-91',content:'Updated a user',other:{op:{action:'user.update',params:{exact:JSON.rawJSON('9223372036854775807'),decimal:JSON.rawJSON('0.1234567890123456789')}}}}]},fingerprint=createHash('sha256').update(JSON.stringify(source)).digest('hex');
 try{
  await db.onModuleInit();const hydrator=new GoAuditHydrator(db,secrets);await db.query("INSERT INTO users(id,username,password_hash,quota,used_quota)VALUES(7,'current-name','',12345,987)");
  await db.query('INSERT INTO go_imports(fingerprint,source_counts)VALUES($1,$2::jsonb)',[fingerprint,JSON.stringify({audit_logs:1})]);await db.query("INSERT INTO go_source_rows(source_table,ordinal,row_ciphertext)VALUES('audit_logs',0,$1)",[secrets.encrypt(JSON.stringify(source.audit_logs[0]))]);
  await suite.test('wrong snapshot and different authenticated archive both fail before any target row or receipt appears',async()=>{
   await assert.rejects(hydrator.hydrate({audit_logs:[]}));const originalCipher=(await db.query("SELECT row_ciphertext FROM go_source_rows WHERE source_table='audit_logs'")).rows[0].row_ciphertext;await db.query("UPDATE go_source_rows SET row_ciphertext=$1 WHERE source_table='audit_logs'",[secrets.encrypt(JSON.stringify({...source.audit_logs[0],username:'swapped'}))]);await assert.rejects(hydrator.hydrate(source));assert.equal((await db.query('SELECT count(*) AS n FROM audit_logs')).rows[0].n,'0');assert.equal((await db.query('SELECT count(*) AS n FROM go_audit_import_receipts')).rows[0].n,'0');await db.query("UPDATE go_source_rows SET row_ciphertext=$1 WHERE source_table='audit_logs'",[originalCipher]);
  });
  await suite.test('first activation preserves every source field and exact numeric metadata while business state stays unchanged',async()=>{
   const result=await hydrator.hydrate(source);assert.equal(result.imported,true);assert.equal(result.count,1);assert.equal(result.fingerprint,fingerprint);const row=(await db.query('SELECT *,other::text AS other_json FROM audit_logs')).rows[0];assert.equal(row.id,'91');assert.equal(row.event_id,'go-event-91');assert.equal(row.username,'historic-name');assert.equal(row.actor_role,100);assert.equal(row.source_fingerprint,fingerprint);assert.equal(row.source_ordinal,0);assert.match(row.other_json,/9223372036854775807/);assert.match(row.other_json,/0\.1234567890123456789/);const user=(await db.query('SELECT username,quota,used_quota FROM users WHERE id=7')).rows[0];assert.deepEqual(user,{username:'current-name',quota:'12345',used_quota:'987'});assert.equal((await db.query('SELECT count(*) AS n FROM billing_ledger')).rows[0].n,'0');
  });
  await suite.test('retry verifies immutable rows and leaves new Nest events and sequence untouched; tampering is rejected rather than repaired',async()=>{
   const id=(await db.query("INSERT INTO audit_logs(event_id,user_id,actor_role)VALUES('nest-new',7,1)RETURNING id")).rows[0].id;assert.equal(id,'92');const retry=await hydrator.hydrate(source);assert.equal(retry.imported,false);assert.equal((await hydrator.verify(source)).ok,true);assert.equal((await db.query('SELECT count(*) AS n FROM audit_logs')).rows[0].n,'2');await db.query("UPDATE audit_logs SET actor_role=1 WHERE event_id='go-event-91'");await assert.rejects(hydrator.hydrate(source));await assert.rejects(hydrator.verify(source));assert.equal((await db.query("SELECT actor_role FROM audit_logs WHERE event_id='go-event-91'")).rows[0].actor_role,1);
  });
 }finally{await db.onModuleDestroy();process.env.DATABASE_URL=original;if(oldKey===undefined)delete process.env.ENCRYPTION_KEY;else process.env.ENCRYPTION_KEY=oldKey;await admin.query(`DROP SCHEMA "${schema}" CASCADE`);await admin.end();}
});
