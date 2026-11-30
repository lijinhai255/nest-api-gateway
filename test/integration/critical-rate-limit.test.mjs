import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Pool } from 'pg';
import { NestFactory } from '@nestjs/core';
const compiledRoot = process.env.SECURITY_TEST_DIST ?? '../../dist';
const { AuthModule } = await import(`${compiledRoot}/modules/auth/auth.module.js`);
const { CriticalRateLimitService } = await import(`${compiledRoot}/modules/security/critical-rate-limit.service.js`);

/** 真实PG验证Go关键请求桶的默认/配置/禁用、窗口和跨scope/IP边界，不替代HTTP认证测试。 */
test('Go configured fixed critical windows share CT and isolate UC scopes', async (suite) => {
  const originalURL = process.env.DATABASE_URL; const names = ['CRITICAL_RATE_LIMIT_ENABLE', 'CRITICAL_RATE_LIMIT', 'CRITICAL_RATE_LIMIT_DURATION'];
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  const admin = new Pool({ connectionString: originalURL }); const schema = `critical_${randomUUID().replaceAll('-', '')}`;
  await admin.query(`CREATE SCHEMA "${schema}"`); const scoped = new URL(originalURL); scoped.searchParams.set('options', `-c search_path=${schema}`);
  process.env.DATABASE_URL = scoped.href; process.env.PUBLIC_ORIGIN = 'http://127.0.0.1:5173'; for (const name of names) delete process.env[name];
  let app;
  try {
    app = await NestFactory.create(AuthModule, { logger: false }); await app.init();
    const { DatabaseService } = await import(`${compiledRoot}/infrastructure/database/database.service.js`); const db = app.get(DatabaseService);
    const limiter = app.get(CriticalRateLimitService); suite.beforeEach(async () => { await db.query('DELETE FROM auth_throttles'); });
    /** 非业务mock，仅提供HTTP传输元数据和Retry-After出口；计数均使用真实PG。 */
    const request = (peer, forwarded) => { const headers = {}; return { socket: { remoteAddress: peer }, headers: { ...(forwarded ? { 'x-forwarded-for': forwarded } : {}) }, res: { setHeader: (key, value) => { headers[key.toLowerCase()] = value; } }, observed: headers }; };
    const limited = (error) => error.getStatus?.() === 429;
    await suite.test('default is twenty CT requests and returns a bounded Retry-After', async () => {
      const req = request('198.51.100.1'); for (let index = 0; index < 20; index++) await limiter.check(req);
      await assert.rejects(() => limiter.check(req), limited);
      assert.ok(Number(req.observed['retry-after']) > 0 && Number(req.observed['retry-after']) <= 1200);
    });
    await suite.test('UC security-verification cannot evade limits by rotating IP, while scope and owners stay isolated', async () => {
      for (let index = 0; index < 20; index++) await limiter.check(request(`192.0.2.${index}`), { ip: false, userId: 1, scope: 'security-verification' });
      await assert.rejects(() => limiter.check(request('203.0.113.9'), { ip: false, userId: 1, scope: 'security-verification' }), limited);
      await limiter.check(request('203.0.113.9'), { ip: false, userId: 1, scope: 'access-token' });
      await limiter.check(request('203.0.113.9'), { ip: false, userId: 2, scope: 'security-verification' });
      assert.ok((await db.query('SELECT bucket FROM auth_throttles')).rows.every((row) => /^[a-f0-9]{64}$/u.test(row.bucket)));
    });
    await suite.test('configured CT quota is shared across owners, forged raw XFF does not change the trusted IP, and expired windows reset', async () => {
      process.env.CRITICAL_RATE_LIMIT = '2'; process.env.CRITICAL_RATE_LIMIT_DURATION = '60'; const configured = new CriticalRateLimitService(db);
      const first = request('198.51.100.4', '1.1.1.1'); const second = request('198.51.100.4', '8.8.8.8');
      await configured.check(first, { userId: 1, scope: 'security-verification' }); await configured.check(second, { userId: 1, scope: 'security-verification' });
      await assert.rejects(() => configured.check(second, { userId: 2, scope: 'access-token' }), limited);
      assert.ok(Number(second.observed['retry-after']) > 0 && Number(second.observed['retry-after']) <= 60);
      await db.query("UPDATE auth_throttles SET window_start=now()-interval '61 seconds'");
      await configured.check(second, { userId: 2, scope: 'access-token' });
    });
    await suite.test('the explicit Go disable flag bypasses critical counters', async () => {
      process.env.CRITICAL_RATE_LIMIT_ENABLE = 'false'; const disabled = new CriticalRateLimitService(db);
      for (let index = 0; index < 25; index++) await disabled.check(request('198.51.100.8'), { userId: 1, scope: 'security-verification' });
      assert.equal(Number((await db.query('SELECT count(*) AS count FROM auth_throttles')).rows[0].count), 0);
    });
  } finally {
    await app?.close(); await admin.query(`DROP SCHEMA "${schema}" CASCADE`); await admin.end(); process.env.DATABASE_URL = originalURL;
    for (const name of names) { if (saved[name] === undefined) delete process.env[name]; else process.env[name] = saved[name]; }
  }
});
