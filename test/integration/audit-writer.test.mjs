import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {Pool} from 'pg';
import {NestFactory} from '@nestjs/core';
const root=process.env.AUDIT_WRITER_TEST_DIST??'../../dist';
const {AuditStorageModule}=await import(`${root}/modules/audit-storage/audit-storage.module.js`);
const {AuditWriterService}=await import(`${root}/modules/audit-storage/audit-writer.service.js`);
const {DatabaseService}=await import(`${root}/infrastructure/database/database.service.js`);
const {projectAuditRecord}=await import(`${root}/modules/audit-storage/audit.protocol.js`);

/** 使用真实独立Module+PG，确认已提交业务与日志写入故障分离，不接任何外部服务。 */
test('audit storage module writes real retained Go events after commit without an Auth dependency',async suite=>{
 const original=process.env.DATABASE_URL;assert.ok(original);const schema='audit_writer_'+randomUUID().replaceAll('-',''),admin=new Pool({connectionString:original,max:1});await admin.query(`CREATE SCHEMA "${schema}"`);
 const scoped=new URL(original);scoped.searchParams.set('options',`-c search_path=${schema}`);process.env.DATABASE_URL=scoped.href;let app;
 try{
  app=await NestFactory.createApplicationContext(AuditStorageModule,{logger:false});const db=app.get(DatabaseService),writer=app.get(AuditWriterService);
  const actorId=Number((await db.query("INSERT INTO users(username,password_hash,role)VALUES('current-owner','',1)RETURNING id")).rows[0].id);
  /** 固定服务端事件；当前role1故意不同于入场100，不从users回填审计角色。 */
  const facts={actor:{id:actorId,username:'entry-admin',role:100,authMethod:'access_token'},request:{requestId:'fixture-request',ip:'127.0.0.1',userAgent:'😀'.repeat(513),method:'PUT',route:'/api/user'},category:'operation',action:'user.update',status:200,success:true,content:'Updated a user',other:{admin_info:{admin_id:actorId,admin_username:'entry-admin',admin_role:100,auth_method:'access_token'},op:{action:'user.update',params:{id:91,admin_permissions_updated:true}}}};
  await suite.test('operation uses frozen actor fields, record-time owner name and independent sequence with no private provenance',async()=>{
   await writer.recordAfterCommit(facts);const rows=(await db.query('SELECT *,other::text AS other_json FROM audit_logs')).rows;assert.equal(rows.length,1);const row=rows[0];assert.equal(row.username,'current-owner');assert.equal(row.actor_role,100);assert.equal(row.user_id,String(actorId));assert.equal(row.token_ref,'');assert.equal(row.source_fingerprint,null);assert.equal(row.source_ordinal,null);assert.equal(Array.from(row.user_agent).length,512);
   assert.equal(row.auth_method,'access_token');const output=projectAuditRecord(row,{viewerRole:100,selfUserId:null});assert.equal(output.other.admin_info.admin_username,'entry-admin');assert.equal(output.other.op.params.admin_permissions_updated,true);assert.equal(Object.hasOwn(output,'source_fingerprint'),false);
  });
  await suite.test('completed login preserves supplied identity name and full UA metadata without persisting any credential',async()=>{
   await writer.recordAfterCommit({...facts,username:'verified-login-name',category:'login',action:'login',content:'Logged in successfully via oauth:github',other:{login_method:'oauth:github',user_agent:facts.request.userAgent,op:{action:'login',params:{method:'oauth:github',verification_method:'2fa'}}}});
   const row=(await db.query("SELECT *,other::text AS other_json FROM audit_logs WHERE category='login'")).rows[0];assert.equal(row.username,'verified-login-name');assert.equal(row.actor_role,100);assert.equal(JSON.parse(row.other_json).user_agent,facts.request.userAgent);assert.equal(JSON.parse(row.other_json).op.params.verification_method,'2fa');assert.equal(row.token_ref,'');assert.equal(Array.from(row.user_agent).length,512);
  });
  await suite.test('real audit insert failure leaves prior committed user mutation intact and does not synthesize a successful audit row',async()=>{
   await db.query("UPDATE users SET display_name='committed business' WHERE id=$1",[actorId]);
   await db.query("CREATE FUNCTION reject_audit_fixture() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='fixture.failure' THEN RAISE EXCEPTION 'synthetic audit rejection'; END IF; RETURN NEW; END $$");await db.query('CREATE TRIGGER reject_audit_fixture BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION reject_audit_fixture()');
   await assert.doesNotReject(writer.recordAfterCommit({...facts,action:'fixture.failure'}));assert.equal((await db.query('SELECT display_name FROM users WHERE id=$1',[actorId])).rows[0].display_name,'committed business');assert.equal((await db.query("SELECT count(*) AS n FROM audit_logs WHERE action='fixture.failure'")).rows[0].n,'0');
  });
  await suite.test('record-time lookup follows real Go soft-delete scope while an explicitly provided login name remains intact',async()=>{
   await db.query('UPDATE users SET deleted_at=now() WHERE id=$1',[actorId]);await writer.recordAfterCommit({...facts,action:'user.account_delete'});
   const deleted=(await db.query("SELECT username,other::text AS other_json FROM audit_logs WHERE action='user.account_delete'")).rows[0];assert.equal(deleted.username,'');assert.equal(JSON.parse(deleted.other_json).admin_info.admin_username,'entry-admin');
   await writer.recordAfterCommit({...facts,category:'login',action:'fixture.provided',username:'provided-name'});assert.equal((await db.query("SELECT username FROM audit_logs WHERE action='fixture.provided'")).rows[0].username,'provided-name');
  });
 }finally{if(app)await app.close();process.env.DATABASE_URL=original;await admin.query(`DROP SCHEMA "${schema}" CASCADE`);await admin.end();}
});
