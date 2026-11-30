import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {Pool} from 'pg';
const compiled=process.env.SIGNED_WALLET_DIST??'../../dist';
const {DatabaseService}=await import(`${compiled}/infrastructure/database/database.service.js`);
const {SecretsService}=await import(`${compiled}/common/secrets.service.js`);
const {GoSnapshotImporter}=await import(`${compiled}/infrastructure/database/go-snapshot-importer.js`);
const {UserEntity}=await import(`${compiled}/infrastructure/database/entities/index.js`);
const {AuthService}=await import(`${compiled}/modules/auth/auth.service.js`);
const {ManualQuotaAdjustmentEntity}=await import(`${compiled}/modules/billing/manual-quota.entity.js`);

/** @returns 合成的原版负钱包样本，不从私有快照读取任何数据。 */
function snapshot(){return{users:[{id:8,username:'debt-import',password:'fixture-only',role:100,status:1,quota:-7654321,used_quota:1234,request_count:9,aff_quota:7,aff_history:9,created_at:1700000000}],channels:[],tokens:[],logs:[],options:[],quota_data:[],perf_metrics:[],two_fas:[],passkey_credentials:[],redemptions:[],top_ups:[]};}
/** @returns 验证新迁移允许合成负钱包导入、ORM/公开序列化保留符号，非法财务计数仍回滚。 */
test('Go signed wallet import compares actual amounts without replaying credits or loosening counters',async()=>{
 const original=process.env.DATABASE_URL,admin=new Pool({connectionString:original}),schema=`signed_import_${randomUUID().replaceAll('-','')}`;await admin.query(`CREATE SCHEMA "${schema}"`);const scoped=new URL(original);scoped.searchParams.set('options',`-c search_path=${schema}`);process.env.DATABASE_URL=scoped.href;
 const db=new DatabaseService();db.dataSource.setOptions({entities:[...db.dataSource.options.entities,ManualQuotaAdjustmentEntity]});await db.onModuleInit();
 try{
  const importer=new GoSnapshotImporter(db,new SecretsService());
  for(const field of ['used_quota','request_count','aff_quota','aff_history']){const bad=snapshot();bad.users[0][field]=-1;await assert.rejects(importer.import(bad));assert.equal((await db.query('SELECT count(*) FROM users')).rows[0].count,'0');}
  const tooNegative=snapshot();tooNegative.users[0].quota=-Number.MAX_SAFE_INTEGER-1;await assert.rejects(importer.import(tooNegative));
  await importer.import(snapshot());
  const row=await db.repository(UserEntity).findOneBy({id:8});assert.equal(row.quota,-7654321);assert.equal(AuthService.prototype.serializeUser.call({},row).quota,-7654321);
  const compared=await importer.verify(snapshot());assert.equal(compared.ok,true);
  assert.equal((await db.query('SELECT count(*) FROM wallet_transactions')).rows[0].count,'0');assert.equal((await db.query('SELECT count(*) FROM manual_quota_adjustments')).rows[0].count,'0');
  const entity=db.dataSource.getMetadata(ManualQuotaAdjustmentEntity);assert.equal(entity.columns.find(column=>column.databaseName==='balance_before').transformer.from('-12'),-12);
 }finally{await db.onModuleDestroy();process.env.DATABASE_URL=original;await admin.query(`DROP SCHEMA "${schema}" CASCADE`);await admin.end();}
});
