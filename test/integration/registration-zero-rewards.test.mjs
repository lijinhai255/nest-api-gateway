import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Pool } from 'pg';

// compiled选择独立验证产物；不覆写共享dist，也不使用业务数据库。
const compiled = process.env.ZERO_REWARDS_TEST_DIST ?? '../../dist';
const { RecoveryModule } = await import(`${compiled}/modules/recovery/recovery.module.js`);
const { DatabaseService } = await import(`${compiled}/infrastructure/database/database.service.js`);
const { SecretsService } = await import(`${compiled}/common/secrets.service.js`);
const { ApiErrorFilter } = await import(`${compiled}/common/api-error.filter.js`);
const { GO_OPTIONS_LOCK, writeGoOptions } = await import(`${compiled}/infrastructure/settings/go-options.js`);

/**
 * 验证Go零奖励注册仅关联邀请人；合规确认不能凭空增加邀请计数或资金。
 * @param suite 使用真实HTTP/PG的父套件；每个组合独立断言关联及金额不变。
 * @returns 全部组合结束后关闭应用并删除随机schema；不会发送邮件或外部请求。
 */
test('zero registration rewards preserve referral association without changing inviter counters', async (suite) => {
  // source/admin/schema只连接明确指定的合成库，失败时也释放自己的schema。
  const source = process.env.DATABASE_URL;
  assert.ok(source, 'isolated PostgreSQL test URL required');
  const admin = new Pool({ connectionString: source, max: 1, connectionTimeoutMillis: 5000 });
  const schema = `zero_rewards_${randomUUID().replaceAll('-', '')}`;
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const scoped = new URL(source);
  scoped.searchParams.set('options', `-c search_path=${schema}`);
  process.env.DATABASE_URL = scoped.href;
  process.env.PUBLIC_ORIGIN = 'http://localhost:5173';
  process.env.GENERATE_DEFAULT_TOKEN = 'false';
  process.env.CRITICAL_RATE_LIMIT_ENABLE = 'false';
  class FixtureModule {}
  Module({ imports: [RecoveryModule] })(FixtureModule);
  let app;
  try {
    app = await NestFactory.create(FixtureModule, { logger: false });
    app.useGlobalFilters(new ApiErrorFilter());
    await app.listen(0, '127.0.0.1');
    // db/secrets/base分别提供真实事务、配置加密和仅loopback的HTTP入口。
    const db = app.get(DatabaseService), secrets = app.get(SecretsService), base = await app.getUrl();
    for (const explicitZero of [false, true]) {
      for (const compliance of [false, true]) {
        for (const maximumCount of [false, true]) {
          await suite.test(`${explicitZero ? 'explicit zero' : 'default zero'}, compliance ${compliance}, ${maximumCount ? 'maximum' : 'ordinary'} inviter count`, async () => {
            // label为每个组合生成不同用户；count覆盖普通值和JS安全整数上限。
            const label = `${Number(explicitZero)}${Number(compliance)}${Number(maximumCount)}`;
            const count = maximumCount ? '9007199254740991' : '7';
            await db.transaction(async (client) => {
              await client.query('SELECT pg_advisory_xact_lock($1)', [GO_OPTIONS_LOCK]);
              await client.query("DELETE FROM gateway_settings WHERE key IN ('go.option.QuotaForNewUser','go.option.QuotaForInviter','go.option.QuotaForInvitee')");
              await writeGoOptions(client, secrets, {
                RegisterEnabled: 'true', PasswordRegisterEnabled: 'true', EmailVerificationEnabled: 'false',
                'payment_setting.compliance_confirmed': String(compliance),
                'payment_setting.compliance_terms_version': compliance ? 'v1' : '',
                ...(explicitZero ? { QuotaForNewUser: '0', QuotaForInviter: '0', QuotaForInvitee: '0' } : {}),
              });
            });
            // before冻结邀请人全部资金及计数，零奖励不允许修改其中任何一项。
            const before = (await db.query('INSERT INTO users(username,password_hash,aff_code,aff_count,aff_quota,aff_history_quota,quota,used_quota,request_count) VALUES($1,$2,$3,$4,13,17,19,23,29) RETURNING id,aff_count,aff_quota,aff_history_quota,quota,used_quota,request_count', [`inviter-${label}`, 'fixture-not-a-password', `code-${label}`, count])).rows[0];
            const response = await fetch(`${base}/api/user/register`, {
              method: 'POST', headers: { 'Content-Type': 'application/json', Origin: process.env.PUBLIC_ORIGIN },
              body: JSON.stringify({ username: `invitee-${label}`, password: 'Synthetic registration password!', aff_code: `code-${label}` }),
            });
            const result = await response.json();
            assert.equal(response.status, 200, JSON.stringify(result));
            assert.equal(result.success, true, JSON.stringify(result));
            const user = (await db.query('SELECT inviter_id,quota,used_quota,request_count FROM users WHERE username=$1', [`invitee-${label}`])).rows[0];
            assert.equal(Number(user.inviter_id), Number(before.id));
            assert.equal(Number(user.quota), 0);
            assert.equal(Number(user.used_quota), 0);
            assert.equal(Number(user.request_count), 0);
            const after = (await db.query('SELECT id,aff_count,aff_quota,aff_history_quota,quota,used_quota,request_count FROM users WHERE id=$1', [before.id])).rows[0];
            assert.deepEqual(after, before, 'Go calls inviteUser only for a positive inviter reward');
            assert.equal((await db.query('SELECT count(*) FROM wallet_transactions')).rows[0].count, '0');
            assert.equal((await db.query('SELECT count(*) FROM usage_logs')).rows[0].count, '0');
          });
        }
      }
    }
  } finally {
    await app?.close();
    process.env.DATABASE_URL = source;
    await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
    await admin.end();
  }
});
