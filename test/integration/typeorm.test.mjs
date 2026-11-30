import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { Pool } from 'pg';
import { DataSource } from 'typeorm';
// compiledRoot 允许独立编译后验证，不重启现有 API。
const compiledRoot = process.env.TYPEORM_TEST_DIST ?? '../../dist';
const { DatabaseService } = await import(`${compiledRoot}/infrastructure/database/database.service.js`);

test('DatabaseService owns a nonconnecting TypeORM DataSource with destructive schema automation disabled', async () => {
  // service 构造不连库，生命周期由 Nest 显式驱动。
  const service = new DatabaseService();
  try {
    assert.ok(service.dataSource instanceof DataSource, 'DatabaseService must own the real TypeORM DataSource');
    assert.equal(service.dataSource.isInitialized, false);
    assert.equal(service.dataSource.options.synchronize, false);
    assert.equal(service.dataSource.options.dropSchema, false);
    assert.equal(service.dataSource.options.migrationsRun, false);
    assert.equal(service.dataSource.options.installExtensions, false);
    assert.equal(service.dataSource.options.extra.max, 10);
    assert.equal(service.dataSource.options.extra.connectionTimeoutMillis, 5000);
    assert.equal('pool' in service, false, 'Do not retain a second pg.Pool');
  } finally { await service.onModuleDestroy(); }
});

/** 在已有 SQL 迁移和真实数据的独立 schema 上验证 ORM 升级，禁止删除 public 业务记录。 */
test('TypeORM preserves migrated data, structured SQL results, row locks and transaction repositories', async (suite) => {
  const sourceURL = process.env.DATABASE_URL;
  assert.ok(sourceURL, 'Explicit authorized DATABASE_URL is required');
  const schema = `typeorm_test_${randomUUID().replaceAll('-', '')}`;
  const admin = new Pool({ connectionString: sourceURL });
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const scopedURL = new URL(sourceURL);
  scopedURL.searchParams.set('options', `-c search_path=${schema}`);
  const legacy = new Pool({ connectionString: scopedURL.href });
  let service;
  let userId;
  try {
    // legacy 模拟尚未使用 TypeORM 的既有库；所有历史 SQL 原样执行并保存内容指纹。
    await legacy.query('CREATE TABLE schema_migrations(name TEXT PRIMARY KEY,source TEXT NOT NULL,applied_at TIMESTAMPTZ NOT NULL DEFAULT now())');
    const files = (await readdir('database/migrations')).filter((file) => /^\d[\w-]*\.sql$/.test(file)).sort();
    for (const file of files) {
      const source = await readFile(`database/migrations/${file}`, 'utf8');
      await legacy.query(source);
      await legacy.query('INSERT INTO schema_migrations(name,source) VALUES($1,$2)', [file, source]);
    }
    userId = Number((await legacy.query("INSERT INTO users(username,display_name,password_hash,quota) VALUES('preserved','Preserved','test-only-hash',$1) RETURNING id", [Number.MAX_SAFE_INTEGER])).rows[0].id);
    const channelId = Number((await legacy.query("INSERT INTO channels(name,key_ciphertext,base_url,models) VALUES('Preserved','test-only-cipher','https://api.openai.com/v1',ARRAY['preserved-model']) RETURNING id")).rows[0].id);
    const keyId = Number((await legacy.query("INSERT INTO api_keys(user_id,name,key_hash,key_ciphertext,created_time) VALUES($1,'Preserved',$2,'test-only-cipher',0) RETURNING id", [userId, 'a'.repeat(64)])).rows[0].id);
    const requestId = randomUUID();
    await legacy.query("INSERT INTO billing_ledger(request_id,user_id,key_id,channel_id,model_name,state,reserved,input_rate,output_rate,is_stream) VALUES($1,$2,$3,$4,'preserved-model','pending',1,1,1,false)", [requestId, userId, keyId, channelId]);
    await legacy.query("INSERT INTO usage_logs(request_id,user_id,token_id,channel,model_name,type,quota,prompt_tokens,completion_tokens,use_time,is_stream) VALUES($1,$2,$3,$4,'preserved-model',5,0,0,0,0,false)", [requestId, userId, keyId, channelId]);
    const tablesBefore = (await legacy.query('SELECT tablename FROM pg_tables WHERE schemaname=$1 ORDER BY tablename', [schema])).rows;
    process.env.DATABASE_URL = scopedURL.href;
    service = new DatabaseService();
    await Promise.all([service.onModuleInit(), service.onModuleInit()]);
    const { UserEntity, ChannelEntity, ApiKeyEntity, gatewayEntities } = await import(`${compiledRoot}/infrastructure/database/entities/index.js`);

    await suite.test('existing data and table ownership survive initialization and repeated migration checks', async () => {
      assert.equal((await service.query('SELECT current_schema() AS schema')).rows[0].schema, schema);
      assert.equal((await service.query('SELECT count(*)::int AS count FROM schema_migrations')).rows[0].count, files.length);
      assert.deepEqual((await legacy.query('SELECT tablename FROM pg_tables WHERE schemaname=$1 ORDER BY tablename', [schema])).rows, tablesBefore);
      assert.equal((await service.repository(UserEntity).findOneByOrFail({ id: userId })).username, 'preserved');
      assert.equal((await service.repository(ChannelEntity).findOneByOrFail({ id: channelId })).name, 'Preserved');
      assert.equal((await service.repository(ApiKeyEntity).findOneByOrFail({ id: keyId })).name, 'Preserved');
      assert.equal((await service.query('SELECT state FROM billing_ledger WHERE request_id=$1', [requestId])).rows[0].state, 'pending');
      await service.onModuleInit();
      assert.equal((await service.query('SELECT count(*)::int AS count FROM usage_logs')).rows[0].count, 1);
    });
    await suite.test('registered entities map real relations without cascade on ledger/history references', async () => {
      assert.equal(service.dataSource.entityMetadatas.length, gatewayEntities.length);
      for (const table of ['users','usage_logs','go_source_rows','go_quota_data','go_perf_metrics','models','vendors','user_access_tokens','two_fas','two_fa_backup_codes','auth_flows','task_plugins','task_history']) assert.ok(service.dataSource.entityMetadatas.some(entity=>entity.tableName===table),table);
      const metadata = (name) => service.dataSource.entityMetadatas.find((entity) => entity.tableName === name);
      assert.equal(metadata('auth_sessions').relations.find((relation) => relation.propertyName === 'user').onDelete, 'CASCADE');
      assert.equal(metadata('auth_proofs').relations.find((relation) => relation.propertyName === 'session').joinColumns[0].databaseName, 'session_id');
      assert.equal(metadata('usage_logs').relations.find((relation) => relation.propertyName === 'ledger').joinColumns[0].databaseName, 'request_id');
      assert.equal(metadata('billing_ledger').relations.some((relation) => ['key', 'channel'].includes(relation.propertyName)), false);
      assert.equal(metadata('usage_logs').relations.some((relation) => ['key', 'channel'].includes(relation.propertyName)), false);
      assert.ok(metadata('billing_ledger').relations.every((relation) => !relation.isCascadeRemove && relation.onDelete !== 'CASCADE'));
    });
    await suite.test('BIGINT entities transform exactly while raw SQL retains compatible pg values', async () => {
      const user = await service.repository(UserEntity).findOneByOrFail({ id: userId });
      assert.equal(user.quota, Number.MAX_SAFE_INTEGER);
      assert.equal(typeof user.id, 'number');
      assert.equal(typeof (await service.query('SELECT quota FROM users WHERE id=$1', [userId])).rows[0].quota, 'string');
      const transformer = service.dataSource.getMetadata(UserEntity).findColumnWithPropertyName('quota').transformer;
      assert.throws(() => transformer.from('9007199254740992'), /safe|integer/i);
    });
    await suite.test('structured SQL exposes exact SELECT/UPDATE/DELETE RETURNING rows and rowCount', async () => {
      const select = await service.query('SELECT id FROM users WHERE id=$1', [userId]);
      assert.equal(select.rowCount, 1); assert.equal(select.rows.length, 1); assert.equal('command' in select, false);
      const update = await service.query("UPDATE users SET remark='structured' WHERE id=$1 RETURNING id,remark", [userId]);
      assert.equal(update.rowCount, 1); assert.equal(update.rows[0].remark, 'structured');
      const none = await service.query('UPDATE users SET remark=remark WHERE id=-1'); assert.equal(none.rowCount, 0);
      const deleted = await service.query("DELETE FROM auth_throttles WHERE bucket='missing' RETURNING bucket"); assert.equal(deleted.rowCount, 0); assert.deepEqual(deleted.rows, []);
    });
    await suite.test('transaction-bound repository rolls back with SQL on the same connection', async () => {
      await assert.rejects(service.transaction(async (client) => {
        await client.manager.getRepository(UserEntity).update({ id: userId }, { remark: 'must rollback' });
        assert.equal((await client.query('SELECT remark FROM users WHERE id=$1', [userId])).rows[0].remark, 'must rollback');
        throw new Error('rollback boundary');
      }), /rollback boundary/);
      assert.equal((await service.repository(UserEntity).findOneByOrFail({ id: userId })).remark, 'structured');
    });
    await suite.test('concurrent row locks serialize independent QueryRunner transactions', async () => {
      let release; let locked;
      const held = new Promise((resolve) => { locked = resolve; });
      const gate = new Promise((resolve) => { release = resolve; });
      const first = service.transaction(async (client) => { await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [userId]); locked(); await gate; await client.query("UPDATE users SET remark='lock-one' WHERE id=$1", [userId]); });
      await held;
      let secondFinished = false;
      const second = service.transaction(async (client) => { const row = await client.query('SELECT remark FROM users WHERE id=$1 FOR UPDATE', [userId]); assert.equal(row.rows[0].remark, 'lock-one'); secondFinished = true; });
      await setImmediate(); assert.equal(secondFinished, false);
      release(); await Promise.all([first, second]);
    });
    await suite.test('failed migration validation destroys the pool and concurrent retry is safe', async () => {
      await service.onModuleDestroy();
      await legacy.query('UPDATE schema_migrations SET source=$1 WHERE name=$2', ['tampered-test-only', files[0]]);
      const failed = await Promise.allSettled([service.onModuleInit(), service.onModuleInit()]);
      assert.ok(failed.every((result) => result.status === 'rejected' && /Applied migration changed/.test(result.reason.message)));
      assert.equal(service.dataSource.isInitialized, false);
      await legacy.query('UPDATE schema_migrations SET source=$1 WHERE name=$2', [await readFile(`database/migrations/${files[0]}`, 'utf8'), files[0]]);
      await Promise.all([service.onModuleInit(), service.onModuleInit()]);
      assert.equal(service.dataSource.isInitialized, true);
    });
    await suite.test('destroy and restart preserve the same existing rows', async () => {
      await service.onModuleDestroy(); assert.equal(service.dataSource.isInitialized, false);
      await service.onModuleInit();
      assert.equal((await service.repository(UserEntity).findOneByOrFail({ id: userId })).username, 'preserved');
    });
  } finally {
    await service?.onModuleDestroy();
    process.env.DATABASE_URL = sourceURL;
    await legacy.end();
    await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
    await admin.end();
  }
});
