import assert from 'node:assert/strict';
import { test, before, after } from 'node:test';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

process.loadEnvFile('.env');
// schema/pool 用于隔离真实 PostgreSQL 事务测试，不接触服务已有用户。
const schema = `billing_test_${randomUUID().replaceAll('-', '')}`;
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
let database, billing, BillingService, userId;
try { ({ BillingService } = await import('../../dist/modules/billing/billing.service.js')); } catch { /* RED 阶段服务尚未实现。 */ }

before(async () => {
  if (!BillingService) return;
  await pool.query(`CREATE SCHEMA ${schema}`);
  const address = new URL(process.env.DATABASE_URL); address.searchParams.set('options', `-c search_path=${schema}`); process.env.DATABASE_URL = address.toString();
  const { DatabaseService } = await import('../../dist/infrastructure/database/database.service.js');
  database = new DatabaseService(); await database.onModuleInit();
  const user = await database.query("INSERT INTO users(username,display_name,password_hash,quota) VALUES('billing','Billing','not-a-real-password',100) RETURNING id");
  userId = Number(user.rows[0].id); billing = new BillingService(database);
});
after(async () => { await database?.onModuleDestroy(); await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); await pool.end(); });

test('concurrent reservations never overspend; settlement is idempotent and failures refund once', async () => {
  assert.equal(typeof BillingService, 'function', 'A real transaction-backed BillingService is required');
  const input = { userId, channelId: 1, model: 'fixture-model', amount: 60, inputRate: 1, outputRate: 1, stream: false };
  const results = await Promise.allSettled([billing.reserve(input), billing.reserve(input)]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  const reservation = results.find(result => result.status === 'fulfilled').value;
  await billing.finalize(reservation.requestId, 'success', { prompt_tokens: 10, completion_tokens: 4 }, 10);
  await billing.finalize(reservation.requestId, 'success', { prompt_tokens: 10, completion_tokens: 4 }, 10);
  let user = (await database.query('SELECT * FROM users WHERE id=$1', [userId])).rows[0];
  assert.equal(Number(user.quota), 86); assert.equal(Number(user.used_quota), 14); assert.equal(Number(user.request_count), 1);
  const next = await billing.reserve({ ...input, amount: 30 });
  await billing.finalize(next.requestId, 'failure', undefined, 10);
  await billing.finalize(next.requestId, 'failure', undefined, 10);
  user = (await database.query('SELECT * FROM users WHERE id=$1', [userId])).rows[0]; assert.equal(Number(user.quota), 86);
});

test('unknown or excessive usage preserves the reservation for reconciliation', async () => {
  assert.equal(typeof BillingService, 'function');
  const input = { userId, channelId: 1, model: 'fixture-model', amount: 20, inputRate: 1, outputRate: 1, stream: true };
  const reservation = await billing.reserve(input);
  await billing.finalize(reservation.requestId, 'uncertain', undefined, 10);
  const user = (await database.query('SELECT * FROM users WHERE id=$1', [userId])).rows[0];
  assert.equal(Number(user.quota), 66); assert.equal(Number(user.used_quota), 14);
  const entry = (await database.query('SELECT state FROM billing_ledger WHERE request_id=$1', [reservation.requestId])).rows[0]; assert.equal(entry.state, 'pending');
});

test('in-flight balance changes cannot make finalization loop on integer overflow', async () => {
  const user = (await database.query("INSERT INTO users(username,display_name,password_hash,quota) VALUES('overflow','Overflow','not-a-password',100) RETURNING id")).rows[0];
  const reservation = await billing.reserve({ userId: Number(user.id), channelId: 1, model: 'fixture-model', amount: 30, inputRate: 1, outputRate: 1, stream: false });
  await database.query('UPDATE users SET quota=$1 WHERE id=$2', [Number.MAX_SAFE_INTEGER, user.id]);
  const finalized = await billing.finalize(reservation.requestId, 'success', { prompt_tokens: 10, completion_tokens: 4 }, 10);
  assert.equal(finalized.state, 'pending');
  const entries = await database.query('SELECT * FROM usage_logs WHERE request_id=$1', [reservation.requestId]); assert.equal(entries.rowCount, 1);
  assert.equal(entries.rows[0].prompt_tokens, 10);
});
