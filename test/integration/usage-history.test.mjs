import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Pool } from 'pg';
const compiled = process.env.USAGE_TEST_DIST ?? '../../dist';
const { DatabaseService } = await import(`${compiled}/infrastructure/database/database.service.js`);
const { SecretsService } = await import(`${compiled}/common/secrets.service.js`);
const { UsageService } = await import(`${compiled}/modules/usage/usage.service.js`);
/** 隔离PG样本验证原Go历史、实时流水与本人可见字段，绝不碰public业务数据。 */
test('historical dashboard and logs preserve Go snapshots without double counting', async (suite) => {
 const source = process.env.DATABASE_URL; assert.ok(source);
 const schema = `usage_history_${randomUUID().replaceAll('-', '')}`;
 const admin = new Pool({ connectionString: source, connectionTimeoutMillis: 5000 }); await admin.query(`CREATE SCHEMA "${schema}"`);
 const url = new URL(source); url.searchParams.set('options', `-c search_path=${schema}`); process.env.DATABASE_URL = url.href;
 const database = new DatabaseService(); await database.onModuleInit();
 const usage = new UsageService(database, new SecretsService());
 const hour = Math.floor(Date.now() / 3600000) * 3600;
 try {
  await database.query("INSERT INTO users(id,username,display_name,password_hash,role) VALUES(1,'renamed','renamed','fixture',100),(2,'other','other','fixture',1)");
  const metadata = '{"cache_tokens":3,"big":9007199254740993,"admin_info":{"operational":"admin-marker"},"root_info":{"diagnostic":"root-marker"},"audit_info":{"action":"audit-marker"},"channel_id":999,"reject_reason":"old-rejection"}';
  await database.query(`INSERT INTO usage_logs(id,user_id,channel,type,model_name,quota,prompt_tokens,completion_tokens,use_time,is_stream,created_at,is_historical,source_request_id,upstream_request_id,source_username,source_token_name,group_name,other) VALUES(100,1,999,2,'old-model',56,21,7,2,true,$1,true,'go-not-uuid','upstream-history','old-name','deleted-key','seed-test',$2),(101,1,0,1,'',500,0,0,0,false,$1,true,'','','old-name','','default','{}'),(102,2,0,2,'old-model',999,20,10,1,false,$1,true,'','','other','','seed-test','{}')`, [hour, metadata]);
  await database.query("INSERT INTO go_quota_data(id,user_id,username,model_name,created_at,use_group,token_id,channel_id,node_name,token_used,count,quota,cache_read_tokens) VALUES(1,1,'old-name','old-model',$1,'seed-test',999,999,'go-node',28,3,56,3)", [hour]);
  const liveId = randomUUID();
  await database.query("INSERT INTO billing_ledger(request_id,user_id,channel_id,model_name,state,reserved,input_rate,output_rate,is_stream) VALUES($1,1,5,'old-model','settled',10,1,1,false)",[liveId]);
  await database.query("INSERT INTO usage_logs(request_id,user_id,channel,model_name,type,quota,prompt_tokens,completion_tokens,use_time,is_stream,created_at,group_name) VALUES($1,1,5,'old-model',2,7,10,2,1,false,$2,'seed-test')", [liveId, hour]);
  await suite.test('historical names, non-UUID request IDs, group and upstream filters remain queryable', async () => {
   const result = await usage.logs({ username: 'old-name', token_name: 'deleted-key', group: 'seed-test', upstream_request_id: 'upstream-history', request_id: 'go-not-uuid' });
   assert.equal(result.total, 1); const row = result.items[0];
   assert.equal(row.id, 100); assert.equal(row.username, 'old-name'); assert.equal(row.token_name, 'deleted-key'); assert.equal(row.request_id, 'go-not-uuid'); assert.equal(row.group, 'seed-test');
   assert.equal('is_historical' in row, false); assert.equal('source_request_id' in row, false); assert.equal('perf_outcome' in row, false);
   assert.match(row.other, /9007199254740993/); assert.equal(JSON.parse(row.other).reject_reason, undefined); assert.equal(JSON.parse(row.other).admin_info.reject_reason, 'old-rejection');
   assert.equal((await usage.logs({ username: 'old-%' })).total, 2);
  });
  await suite.test('self ignores admin-only query fields, uses display IDs and strips privileged metadata', async () => {
   const result = await usage.logs({ username: 'other', channel: '999', model_name: 'old-model' }, 1);
   assert.equal(result.total, 2); assert.deepEqual(result.items.map(row => row.id), [1,2]);
   const old = result.items.find(row => row.request_id === 'go-not-uuid'); assert.equal(old.channel_name, '');
   const projected = JSON.parse(old.other); assert.deepEqual(Object.keys(projected).sort(), ['big','cache_tokens']); assert.match(old.other, /9007199254740993/);
   assert.equal(JSON.stringify(result).includes('root-marker'), false); assert.equal(JSON.stringify(result).includes('admin-marker'), false);
   const limited = await usage.logs({ request_id: 'go-not-uuid' }, undefined, 10); assert.equal(limited.items[0].other.includes('root-marker'), false); assert.equal(limited.items[0].other.includes('admin-marker'), true);
  });
  await suite.test('dashboard uses source quota aggregates plus new logs, excludes duplicated historical logs and top-ups', async () => {
   const query = { start_timestamp: String(hour), end_timestamp: String(hour + 3599) };
   const rows = await usage.data(query, undefined, false);
   assert.equal(rows.length, 1); assert.equal(rows[0].quota, 63); assert.equal(rows[0].count, 4); assert.equal(rows[0].token_used, 40); assert.equal(rows[0].cache_read_tokens, 3); assert.equal(rows[0].user_id, 0);
   const historical = await usage.data({ ...query, username: 'old-name' }, undefined, false); assert.equal(historical[0].quota, 56); assert.equal(historical[0].username, 'old-name');
   const own = await usage.data({ ...query, username: 'other' }, 1, false); assert.equal(own.reduce((sum,row)=>sum+row.quota,0),63);
   const selfFlow = await usage.data(query, 1, true); assert.equal(selfFlow.length,2); assert.ok(selfFlow.every(row => !('channel_id' in row) && !('username' in row) && !('node_name' in row))); assert.equal(selfFlow[0].use_group, 'seed-test');
   const rootFlow = await usage.data(query, undefined, true); assert.equal(rootFlow[0].channel_name, 'channel-999'); assert.equal(rootFlow[0].node_name, 'go-node');
  });
  await suite.test('quota statistics exclude topups and time range does not change live rpm/tpm', async () => {
   const result = await usage.stats({ start_timestamp: String(hour-3600), end_timestamp: String(hour-1) }, 1);
   assert.equal(result.quota, 0);
   await database.query('UPDATE usage_logs SET created_at=$1 WHERE request_id=$2', [Math.floor(Date.now()/1000),liveId]);
   const recent = await usage.stats({ start_timestamp: String(hour-3600), end_timestamp: String(hour-1), type:'1' }, 1);
   assert.equal(recent.quota,0); assert.ok(recent.rpm>=1); assert.ok(recent.tpm>=12);
  });
 } finally { await database.onModuleDestroy(); await admin.query(`DROP SCHEMA "${schema}" CASCADE`); await admin.end(); process.env.DATABASE_URL=source; }
});
