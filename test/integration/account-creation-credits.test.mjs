import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Pool } from 'pg';
import { setTimeout as delay } from 'node:timers/promises';

// compiled只选择自有编译输出；本套件所有写入都在随机合成schema。
const compiled = process.env.CREATION_CREDITS_TEST_DIST ?? '../../dist';
const { DatabaseService } = await import(`${compiled}/infrastructure/database/database.service.js`);
const { BillingService } = await import(`${compiled}/modules/billing/billing.service.js`);
const { AccountCreationReceiptEntity } = await import(`${compiled}/modules/billing/account-creation.entity.js`);
const { SecretsService } = await import(`${compiled}/common/secrets.service.js`);
const { GO_OPTIONS_LOCK, writeGoOptions } = await import(`${compiled}/infrastructure/settings/go-options.js`);

/** @param suite 真实事务父套件。 @returns 创建资金收据与边界全部验证后清除随机schema，不调用外部服务。 */
test('account creation credits use Billing atomic receipts instead of chat reservations', async (suite) => {
  assert.equal(typeof BillingService.prototype.applyAccountCreationCredits, 'function', 'Billing must expose the same-transaction creation credit operation');
  // original/admin/schema隔离临时PG；所有角色、邀请码与奖励都是合成数据。
  const original = process.env.DATABASE_URL;
  assert.ok(original, 'isolated PostgreSQL test URL required');
  const admin = new Pool({ connectionString: original, max: 1 });
  const schema = `creation_${randomUUID().replaceAll('-', '')}`;
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const scoped = new URL(original);
  scoped.searchParams.set('options', `-c search_path=${schema}`);
  process.env.DATABASE_URL = scoped.href;
  const db = new DatabaseService(), secrets = new SecretsService();
  // 仅本fixture显式注册自有Entity，验证实际Repository；不改Root全局index或另建连接池。
  const entities = [...db.dataSource.options.entities];
  if (!entities.some(entity => entity.options?.tableName === 'account_creation_receipts')) entities.push(AccountCreationReceiptEntity);
  db.dataSource.setOptions({ entities });
  let sequence = 0;
  try {
    await db.onModuleInit();
    const billing = new BillingService(db);
    /** @param values 合成当前政策。 @returns 真实加密设置事务完成。 */
    const configure = (values = {}) => db.transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock($1)', [GO_OPTIONS_LOCK]);
      await writeGoOptions(client, secrets, { QuotaForNewUser: '0', QuotaForInvitee: '0', QuotaForInviter: '0', 'payment_setting.compliance_confirmed': 'false', 'payment_setting.compliance_terms_version': '', ...values });
    });
    /** @param fields 仅合成测试预置字段。 @returns 真实持久账户ID，不发放初始资金。 */
    const user = async (fields = {}) => Number((await db.query('INSERT INTO users(username,password_hash,role,status,quota,aff_count,aff_quota,aff_history_quota) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id', [`creation-${++sequence}`, 'fixture-not-a-password', fields.role ?? 1, fields.status ?? 1, fields.quota ?? 0, fields.count ?? 0, fields.affiliate ?? 0, fields.history ?? 0])).rows[0].id);
    /** @param id 合成账户。 @returns 金额/计数全量字符串快照，避免JS浮点截断。 */
    const balances = async (id) => (await db.query('SELECT quota,aff_count,aff_quota,aff_history_quota,used_quota,request_count FROM users WHERE id=$1', [id])).rows[0];
    /** @param input 内部创建上下文。 @returns 在真实创建同一事务插入新用户并记账的收据。 */
    const create = (input = {}) => db.transaction(async (client) => {
      await billing.readAccountCreationPolicy(client, secrets);
      const id = Number((await client.query('INSERT INTO users(username,password_hash,quota,inviter_id) VALUES($1,$2,0,$3) RETURNING id', [`new-${++sequence}`, 'fixture-not-a-password', input.inviterId ?? 0])).rows[0].id);
      const receipt = await billing.applyAccountCreationCredits({ creationId: randomUUID(), userId: id, entrypoint: 'password_signup', ...input }, client, secrets);
      return { id, receipt };
    });
    const confirmed = { 'payment_setting.compliance_confirmed': 'true', 'payment_setting.compliance_terms_version': 'v1' };

    await suite.test('base credit bypasses compliance and writes only a type4 wallet-linked system log', async () => {
      await configure({ QuotaForNewUser: '11' });
      const { id, receipt } = await create();
      assert.equal(receipt.policy.quotaForNewUser, 11);
      const mappedReceipt = await db.repository(AccountCreationReceiptEntity).findOneBy({ id: receipt.creationId });
      assert.equal(mappedReceipt.new_user_id, id);
      assert.deepEqual(mappedReceipt.policy, receipt.policy);
      assert.equal((await balances(id)).quota, '11');
      const events = (await db.query('SELECT * FROM wallet_transactions WHERE creation_id=$1', [receipt.creationId])).rows;
      assert.equal(events.length, 1);
      assert.equal(events[0].kind, 'signup_credit');
      assert.equal(events[0].actor_kind, 'system_policy');
      assert.equal(events[0].actor_id, null);
      const log = (await db.query('SELECT * FROM usage_logs WHERE wallet_transaction_id=$1', [events[0].id])).rows[0];
      assert.equal(log.type, 4);
      assert.equal(log.quota, '0');
      assert.equal(log.request_id, null);
      assert.equal(log.source_token_name, '');
      assert.equal(log.source_username, (await db.query('SELECT username FROM users WHERE id=$1', [id])).rows[0].username);
      assert.equal(JSON.parse(log.other).content_parts[0].key, 'New user sign-up bonus {{quota}}');
      assert.equal((await db.query('SELECT count(*) FROM billing_ledger')).rows[0].count, '0');
    });

    await suite.test('independent positive invitation branches require exact v1 gate and never credit inviter wallet', async () => {
      for (const gate of [false, true, 'old']) {
        for (const inviteeAmount of [0, 13]) {
          for (const inviterAmount of [0, 17]) {
            await configure({ QuotaForNewUser: '2', QuotaForInvitee: String(inviteeAmount), QuotaForInviter: String(inviterAmount), ...(gate ? { ...confirmed, ...(gate === 'old' ? { 'payment_setting.compliance_terms_version': 'v0' } : {}) } : {}) });
            const inviterId = await user({ quota: 3, count: 5, affiliate: 7, history: 11 });
            const { id, receipt } = await create({ inviterId });
            assert.equal((await balances(id)).quota, String(2 + (gate === true ? inviteeAmount : 0)));
            const inviter = await balances(inviterId);
            assert.equal(inviter.quota, '3');
            assert.equal(inviter.aff_count, String(5 + (gate === true && inviterAmount > 0 ? 1 : 0)));
            assert.equal(inviter.aff_quota, String(7 + (gate === true ? inviterAmount : 0)));
            assert.equal(inviter.aff_history_quota, String(11 + (gate === true ? inviterAmount : 0)));
            assert.equal(inviter.used_quota, '0');
            assert.equal(inviter.request_count, '0');
            assert.equal(Number((await db.query('SELECT count(*) FROM wallet_transactions WHERE creation_id=$1', [receipt.creationId])).rows[0].count), 1 + Number(gate === true && inviteeAmount > 0) + Number(gate === true && inviterAmount > 0));
          }
        }
      }
    });

    await suite.test('missing inviter means no invitation mint while disabled inviter remains eligible like Go', async () => {
      await configure({ QuotaForInvitee: '13', QuotaForInviter: '17', ...confirmed });
      const anonymous = await create();
      assert.equal((await balances(anonymous.id)).quota, '0');
      const disabled = await user({ status: 2 });
      const awarded = await create({ inviterId: disabled });
      assert.equal((await balances(awarded.id)).quota, '13');
      assert.equal((await balances(disabled)).aff_quota, '17');
      const deleted = await user();
      await db.query('UPDATE users SET deleted_at=now() WHERE id=$1', [deleted]);
      await assert.rejects(create({ inviterId: deleted }));
    });

    await suite.test('zero awards create a durable receipt with no events and ignore maximum inviter counters', async () => {
      await configure(confirmed);
      const inviterId = await user({ count: Number.MAX_SAFE_INTEGER, affiliate: Number.MAX_SAFE_INTEGER, history: Number.MAX_SAFE_INTEGER });
      const before = await balances(inviterId), { receipt } = await create({ inviterId });
      assert.deepEqual(await balances(inviterId), before);
      assert.equal((await db.query('SELECT count(*) FROM wallet_transactions WHERE creation_id=$1', [receipt.creationId])).rows[0].count, '0');
      assert.equal((await db.query('SELECT count(*) FROM account_creation_receipts WHERE id=$1', [receipt.creationId])).rows[0].count, '1');
    });

    await suite.test('exact retries return frozen receipt despite later settings and conflicts never re-award', async () => {
      await configure({ QuotaForNewUser: '19' });
      const { id, receipt } = await create();
      const input = { creationId: receipt.creationId, userId: id, entrypoint: 'password_signup' };
      await configure({ QuotaForNewUser: '23' });
      const retry = await db.transaction(client => billing.applyAccountCreationCredits(input, client, secrets));
      assert.deepEqual(retry, receipt);
      assert.equal((await balances(id)).quota, '19');
      await assert.rejects(db.transaction(client => billing.applyAccountCreationCredits({ ...input, creationId: randomUUID() }, client, secrets)), /already|conflict/iu);
      await assert.rejects(db.transaction(client => billing.applyAccountCreationCredits({ ...input, entrypoint: 'oauth_create' }, client, secrets)), /already|conflict/iu);
      // 持有原用户行锁期间，重复收据仍须立即返回，证明不会重获资金锁。
      let unlock, acquired;
      const held = new Promise(resolve => { acquired = resolve; }), release = new Promise(resolve => { unlock = resolve; });
      const blocker = db.transaction(async client => { await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [id]); acquired(); await release; });
      await held;
      let timeout;
      try {
        const repeated = db.transaction(client => billing.applyAccountCreationCredits(input, client, secrets));
        assert.deepEqual(await Promise.race([repeated, new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('receipt retry attempted to lock original funds')), 1000); })]), receipt);
      } finally { clearTimeout(timeout); unlock(); await blocker; }
    });

    await suite.test('policy lock wait uses committed new values before identity locks or inserts', async () => {
      await configure({ QuotaForNewUser: '31' });
      let unlock, acquired, enter;
      const held = new Promise(resolve => { acquired = resolve; }), release = new Promise(resolve => { unlock = resolve; }), entered = new Promise(resolve => { enter = resolve; });
      const writer = db.transaction(async client => { await client.query('SELECT pg_advisory_xact_lock($1)', [GO_OPTIONS_LOCK]); await writeGoOptions(client, secrets, { QuotaForNewUser: '37' }); acquired(); await release; });
      await held;
      let running;
      try {
        running = db.transaction(async client => {
          const pid = Number((await client.query('SELECT pg_backend_pid() AS id')).rows[0].id);
          enter(pid);
          await billing.readAccountCreationPolicy(client, secrets);
          const id = Number((await client.query("INSERT INTO users(username,password_hash) VALUES('policy-wait-user','fixture-not-a-password') RETURNING id")).rows[0].id);
          await billing.applyAccountCreationCredits({ creationId: randomUUID(), userId: id, entrypoint: 'password_signup' }, client, secrets);
          return id;
        });
        const pid = await entered;
        let waiting = false;
        for (let attempt = 0; attempt < 100; attempt++) {
          waiting = (await db.query("SELECT 1 FROM pg_locks WHERE pid=$1 AND locktype='advisory' AND objid=$2::oid AND NOT granted", [pid, GO_OPTIONS_LOCK])).rowCount === 1;
          if (waiting) break;
          await delay(5);
        }
        assert.equal(waiting, true);
        assert.equal((await db.query("SELECT count(*) FROM users WHERE username='policy-wait-user'")).rows[0].count, '0');
        unlock();
        await writer;
        assert.equal((await balances(await running)).quota, '37');
      } finally { unlock(); await writer; if (running) await running; }
    });

    await suite.test('administrator current role/status is checked and caller cannot invent a system actor', async () => {
      await configure({ QuotaForNewUser: '29' });
      const actorId = await user({ role: 100 });
      const accepted = await create({ entrypoint: 'admin_create', actorId });
      const event = (await db.query('SELECT actor_kind,actor_id FROM wallet_transactions WHERE creation_id=$1', [accepted.receipt.creationId])).rows[0];
      assert.equal(event.actor_kind, 'user');
      assert.equal(Number(event.actor_id), actorId);
      await db.query('UPDATE users SET role=1 WHERE id=$1', [actorId]);
      await assert.rejects(create({ entrypoint: 'admin_create', actorId }));
      await assert.rejects(create({ actorId }));
      await assert.rejects(create({ entrypoint: 'admin_create' }));
      await db.query('UPDATE users SET role=100,status=2 WHERE id=$1', [actorId]);
      await assert.rejects(create({ entrypoint: 'admin_create', actorId }));
    });

    await suite.test('invalid integers and every money/counter overflow roll back new account and all awards', async () => {
      for (const invalid of ['-1', '1.5', '9007199254740992', 'secret-marker', '1e3']) {
        await configure({ QuotaForNewUser: invalid });
        const count = (await db.query('SELECT count(*) FROM users')).rows[0].count;
        await assert.rejects(create());
        assert.equal((await db.query('SELECT count(*) FROM users')).rows[0].count, count);
      }
      for (const field of ['count', 'affiliate', 'history']) {
        await configure({ QuotaForNewUser: '3', QuotaForInvitee: '5', QuotaForInviter: '7', ...confirmed });
        const inviterId = await user({ [field]: Number.MAX_SAFE_INTEGER });
        const before = await balances(inviterId), count = (await db.query('SELECT count(*) FROM users')).rows[0].count;
        await assert.rejects(create({ inviterId }));
        assert.deepEqual(await balances(inviterId), before);
        assert.equal((await db.query('SELECT count(*) FROM users')).rows[0].count, count);
      }
      await configure({ QuotaForNewUser: String(Number.MAX_SAFE_INTEGER), QuotaForInvitee: '1', ...confirmed });
      await assert.rejects(create({ inviterId: await user() }));
    });

    await suite.test('system log failure rolls back the new account, recipient wallet and inviter event', async () => {
      await configure({ QuotaForNewUser: '3', QuotaForInvitee: '5', QuotaForInviter: '7', ...confirmed });
      const inviterId = await user(), before = await balances(inviterId), count = (await db.query('SELECT count(*) FROM users')).rows[0].count;
      await db.query("CREATE FUNCTION refuse_creation_log() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.content LIKE 'Bonus for inviting%' THEN RAISE EXCEPTION 'synthetic log storage refusal'; END IF; RETURN NEW; END $$");
      await db.query('CREATE TRIGGER refuse_creation_log BEFORE INSERT ON usage_logs FOR EACH ROW EXECUTE FUNCTION refuse_creation_log()');
      try { await assert.rejects(create({ inviterId })); }
      finally { await db.query('DROP TRIGGER refuse_creation_log ON usage_logs'); await db.query('DROP FUNCTION refuse_creation_log()'); }
      assert.deepEqual(await balances(inviterId), before);
      assert.equal((await db.query('SELECT count(*) FROM users')).rows[0].count, count);
    });

    // 三奖励均不能用本地计算值假定UPDATE已生效；邀请人还必须保持wallet不变。
    for (const [kind, changedField] of [
      ['signup_credit', null], ['signup_credit', 'quota'],
      ['invitee_credit', null], ['invitee_credit', 'quota'],
      ['inviter_affiliate_credit', null], ['inviter_affiliate_credit', 'aff_quota'],
      ['inviter_affiliate_credit', 'aff_history_quota'], ['inviter_affiliate_credit', 'aff_count'],
      ['inviter_affiliate_credit', 'quota'],
    ]) {
      await suite.test(`${kind} ${changedField === null ? 'suppressed UPDATE' : `rewritten ${changedField}`} rolls back all earlier awards`, async () => {
        await configure({ QuotaForNewUser: '3', QuotaForInvitee: '5', QuotaForInviter: '7', ...confirmed });
        const inviterId = await user({ quota: 13, count: 11, affiliate: 17, history: 19 }), before = await balances(inviterId);
        // totals同时冻结users/收据/事件/日志总数，invitee和inviter故障必须撤销已经成功的前段基额。
        const totals = async () => (await db.query('SELECT (SELECT count(*) FROM users) AS users,(SELECT count(*) FROM account_creation_receipts) AS receipts,(SELECT count(*) FROM wallet_transactions) AS events,(SELECT count(*) FROM usage_logs) AS logs')).rows[0];
        const original = await totals();
        const condition = kind === 'signup_credit' ? 'OLD.quota=0 AND NEW.quota=3' : kind === 'invitee_credit' ? 'OLD.quota=3 AND NEW.quota=8' : 'NEW.aff_quota=OLD.aff_quota+7';
        // condition/changedField全部来自此固定矩阵，不接受外部SQL字段或文本。
        const mutation = changedField === null ? 'RETURN NULL;' : kind === 'inviter_affiliate_credit' && changedField === 'quota' ? 'NEW.quota=OLD.quota+1;' : `NEW.${changedField}=OLD.${changedField};`;
        await db.query(`CREATE FUNCTION alter_creation_credit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF ${condition} THEN ${mutation} END IF; RETURN NEW; END $$`);
        await db.query('CREATE TRIGGER alter_creation_credit BEFORE UPDATE OF quota,aff_quota,aff_history_quota,aff_count ON users FOR EACH ROW EXECUTE FUNCTION alter_creation_credit()');
        try { await assert.rejects(create({ inviterId }), error => error.getStatus?.() === 500); }
        finally { await db.query('DROP TRIGGER alter_creation_credit ON users'); await db.query('DROP FUNCTION alter_creation_credit()'); }
        assert.deepEqual(await balances(inviterId), before);
        assert.deepEqual(await totals(), original);
      });
    }

    await suite.test('concurrent different creations preserve all inviter rewards and same receipt applies once', async () => {
      await configure({ QuotaForInviter: '7', ...confirmed });
      const inviterId = await user();
      await Promise.all([create({ inviterId }), create({ inviterId })]);
      assert.equal((await balances(inviterId)).aff_quota, '14');
      assert.equal((await balances(inviterId)).aff_count, '2');
      const id = await user(), input = { creationId: randomUUID(), userId: id, entrypoint: 'password_signup' };
      const receipts = await Promise.all([1, 2].map(() => db.transaction(async client => { await billing.readAccountCreationPolicy(client, secrets); return billing.applyAccountCreationCredits(input, client, secrets); })));
      assert.deepEqual(receipts[0], receipts[1]);
    });

    await suite.test('concurrent UUID reuse for different users rejects the losing receipt with no extra mint', async () => {
      await configure({ QuotaForNewUser: '41' });
      const userIds = [await user(), await user()], creationId = randomUUID();
      const results = await Promise.allSettled(userIds.map(userId => db.transaction(async client => { await billing.readAccountCreationPolicy(client, secrets); return billing.applyAccountCreationCredits({ creationId, userId, entrypoint: 'password_signup' }, client, secrets); })));
      assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
      const failure = results.find(result => result.status === 'rejected');
      assert.equal(failure.reason.getStatus?.(), 409);
      assert.equal((await db.query('SELECT count(*) FROM wallet_transactions WHERE creation_id=$1', [creationId])).rows[0].count, '1');
      assert.equal(Number((await balances(userIds[0])).quota) + Number((await balances(userIds[1])).quota), 41);
    });

    await suite.test('only active gateway transactions are accepted and existing wallet invariants remain intact', async () => {
      await configure();
      const id = await user();
      await assert.rejects(billing.applyAccountCreationCredits({ creationId: randomUUID(), userId: id, entrypoint: 'password_signup' }, { manager: db.dataSource.manager, query: db.query.bind(db) }, secrets));
      await assert.rejects(db.query("INSERT INTO wallet_transactions(id,user_id,actor_id,kind,amount,balance_before,balance_after) VALUES($1,$2,$2,'redemption',3,0,3)", [randomUUID(), id]));
      await assert.rejects(db.query("INSERT INTO wallet_transactions(id,user_id,actor_id,kind,amount,balance_before,balance_after,affiliate_before,affiliate_after) VALUES($1,$2,$2,'affiliate_transfer',3,0,3,1,0)", [randomUUID(), id]));
      await assert.rejects(db.query("INSERT INTO usage_logs(user_id,channel,model_name,type,quota,prompt_tokens,completion_tokens,use_time,is_stream) VALUES($1,0,'',2,0,0,0,0,false)", [id]));
    });
  } finally {
    await db.onModuleDestroy();
    process.env.DATABASE_URL = original;
    await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
    await admin.end();
  }
});
