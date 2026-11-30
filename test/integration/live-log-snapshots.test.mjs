import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import test from 'node:test';
import { Pool } from 'pg';
// base仅选择自有隔离编译目录，不覆盖共享dist。
const base = process.env.LIVE_LOG_DIST ?? '../../dist';
/** @param suite 合成PG父套件。 @returns 原始名字跨预留/完成/任务恢复与重命名不变，资金运算保留旧语义。 */
test('live log identity is frozen before upstream work and survives settlement or task reconciliation', async (suite) => {
    const original = process.env.DATABASE_URL;
    assert.ok(original);
    // schema/admin是隔离命名空间及清理连接，不接触业务/Go对照库。
    const schema = `live_names_${randomUUID().replaceAll('-', '')}`, admin = new Pool({ connectionString: original });
    await admin.query(`CREATE SCHEMA "${schema}"`);
    const scoped = new URL(original);
    scoped.searchParams.set('options', `-c search_path=${schema}`);
    process.env.DATABASE_URL = scoped.href;
    const { DatabaseService } = await import(`${base}/infrastructure/database/database.service.js`), { SecretsService } = await import(`${base}/common/secrets.service.js`), { BillingService } = await import(`${base}/modules/billing/billing.service.js`), { ApiKeysService } = await import(`${base}/modules/api-keys/api-keys.service.js`), { UsageService } = await import(`${base}/modules/usage/usage.service.js`), { quoteTaskFromOptions } = await import(`${base}/modules/pricing/task-pricing.engine.js`);
    const db = new DatabaseService();
    await db.onModuleInit();
    const billing = new BillingService(db), usage = new UsageService(db, new SecretsService());
    /** @param name 唯一合成用户名。 @param keyName 真实DB令牌名，空字符串有效。 @returns 真实owner/key及改名前名字。 */
    const account = async (name, keyName = 'before-key') => { const bare = createHash('sha256').update(name).digest('base64url'), apiKey = `sk-${bare}`, userId = Number((await db.query('INSERT INTO users(username,password_hash,quota)VALUES($1,$2,1000000)RETURNING id', [name, 'fixture-not-a-password'])).rows[0].id), keyId = Number((await db.query('INSERT INTO api_keys(user_id,name,key_hash,key_ciphertext,remain_quota,created_time)VALUES($1,$2,$3,$4,1000000,0)RETURNING id', [userId, keyName, createHash('sha256').update(apiKey).digest('hex'), 'fixture-ciphertext'])).rows[0].id); return { userId, keyId, name, keyName, apiKey }; };
    /** @param who 合成账号。 @returns 改名后的数据库状态，不改变资金或认证配置。 */
    const rename = async (who, suffix = 'after') => { await db.query('UPDATE users SET username=$1 WHERE id=$2', [`${who.name}-${suffix}`, who.userId]); await db.query('UPDATE api_keys SET name=$1 WHERE id=$2', [`${who.keyName || 'empty'}-${suffix}`, who.keyId]); };
    /** @param requestId 本次真实预留。 @returns 单条账务日志，不能伪造占位消费记录。 */
    const log = async (requestId) => (await db.query('SELECT * FROM usage_logs WHERE request_id=$1', [requestId])).rows[0];
    /** @param who 合成账号。 @returns 钱包/Key余额、消费/成功计数的精确数字快照。 */
    const funds = async (who) => { const row = (await db.query('SELECT u.quota,u.used_quota,u.request_count,k.remain_quota,k.used_quota AS key_used FROM users u JOIN api_keys k ON k.user_id=u.id WHERE u.id=$1 AND k.id=$2', [who.userId, who.keyId])).rows[0]; return Object.fromEntries(Object.entries(row).map(([key, value]) => [key, Number(value)])); };
    /** @param who 已锁定身份的真实来源。 @returns 整数预览价固定20预算，实际2输入+1输出=4。 */
    const input = who => ({ userId: who.userId, keyId: who.keyId, channelId: 9, model: 'name-fixture', amount: 20, inputRate: 1, outputRate: 2, stream: false });
    try {
        await suite.test('real key admission returns its nonsecret name and earlier admitted names beat later database rename', async () => {
            const who = await account('admission-before', 'Admission key'), keys = new ApiKeysService(db, { serializeUser: row => ({ id: Number(row.id), username: String(row.username), group: String(row.group_name) }) }, new SecretsService()), identity = await keys.authenticate({ headers: { authorization: `Bearer ${who.apiKey}` } }, 'name-fixture');
            assert.equal(identity.keyName, who.keyName);
            assert.equal(identity.user.username, who.name);
            const admitted = { source_username: identity.user.username, source_token_name: identity.keyName };
            await rename(who);
            const reservation = billing.reserve({ ...input(who), logIdentity: admitted });
            admitted.source_username = 'caller-mutated';
            admitted.source_token_name = 'caller-mutated';
            const { requestId } = await reservation;
            await billing.finalize(requestId, 'success', { prompt_tokens: 2, completion_tokens: 1 }, 1);
            assert.equal((await log(requestId)).source_username, who.name);
            assert.equal((await log(requestId)).source_token_name, who.keyName);
            assert.deepEqual(await funds(who), { quota: 999996, used_quota: 4, request_count: 1, remain_quota: 999996, key_used: 4 });
        });
        await suite.test('text reservation persists names without premature logs and ignores untrusted usage names', async () => {
            const who = await account('text-before'), { requestId } = await billing.reserve({ ...input(who), source_username: 'forged' });
            const reserved = (await db.query('SELECT usage FROM billing_ledger WHERE request_id=$1', [requestId])).rows[0];
            assert.deepEqual(reserved.usage?.log_identity, { source_username: who.name, source_token_name: who.keyName });
            assert.equal(await log(requestId), undefined);
            await rename(who);
            const result = await new BillingService(db).finalize(requestId, 'success', { prompt_tokens: 2, completion_tokens: 1, log_identity: { source_username: 'forged' } }, 1);
            assert.deepEqual(result, { state: 'settled', quota: 4 });
            const row = await log(requestId);
            assert.equal(row.source_username, who.name);
            assert.equal(row.source_token_name, who.keyName);
            assert.equal(row.is_historical, false);
            assert.deepEqual((await db.query('SELECT usage FROM billing_ledger WHERE request_id=$1', [requestId])).rows[0].usage, { prompt_tokens: 2, completion_tokens: 1 });
            assert.ok(!JSON.stringify(row).includes('forged'));
            assert.deepEqual(await funds(who), { quota: 999996, used_quota: 4, request_count: 1, remain_quota: 999996, key_used: 4 });
            const old = (await usage.logs({ request_id: requestId, username: who.name, token_name: who.keyName }, undefined, 100)).items;
            assert.equal(old.length, 1);
            assert.equal(old[0].username, who.name);
            assert.equal(old[0].token_name, who.keyName);
            assert.equal((await usage.logs({ request_id: requestId, username: `${who.name}-after` }, undefined, 100)).total, 0);
            assert.equal((await usage.logs({ request_id: requestId, token_name: `${who.keyName}-after` }, undefined, 100)).total, 0);
            const exported = [];
            assert.equal(await usage.exportLogs({ actorId: who.userId, role: 100, query: { request_id: requestId, username: who.name, token_name: who.keyName }, signal: new AbortController().signal, onStart: () => { }, write: async (row) => { exported.push(row); } }), 1);
            assert.equal(exported[0].username, who.name);
            assert.equal(exported[0].token_name, who.keyName);
            await rename(who, 'later');
            await billing.finalize(requestId, 'success', { prompt_tokens: 2, completion_tokens: 1 }, 2);
            assert.equal((await log(requestId)).source_username, who.name);
        });
        await suite.test('pending and explicit refund use admission names and keep unchanged money rules', async () => {
            for (const outcome of ['uncertain', 'failure']) {
                const who = await account(`text-${outcome}`), { requestId } = await billing.reserve(input(who));
                await rename(who);
                await billing.finalize(requestId, outcome, undefined, 1);
                const row = await log(requestId);
                assert.equal(row.source_username, who.name);
                assert.equal(row.source_token_name, who.keyName);
                assert.equal(row.type, 5);
                assert.equal(Number(row.quota), 0);
                assert.deepEqual(await funds(who), { quota: outcome === 'failure' ? 1000000 : 999980, used_quota: 0, request_count: 0, remain_quota: outcome === 'failure' ? 1000000 : 999980, key_used: 0 });
            }
        });
        await suite.test('Playground and admitted empty token names never fall back to renamed key labels', async () => {
            for (const playground of [true, false]) {
                const who = await account(playground ? 'playground-before' : 'empty-key-before'), { requestId } = await billing.reserve({ ...input(who), keyId: playground ? undefined : who.keyId, ...(playground ? {} : { logIdentity: { source_username: who.name, source_token_name: '' } }) });
                await rename(who);
                await billing.finalize(requestId, 'success', { prompt_tokens: 2, completion_tokens: 1 }, 1);
                const row = await log(requestId);
                assert.equal(row.source_username, who.name);
                assert.equal(row.source_token_name, '');
                assert.equal(row.token_id === null, playground);
                const projected = (await usage.logs({ request_id: requestId }, who.userId, 1)).items[0];
                assert.equal(projected.username, who.name);
                assert.equal(projected.token_name, '');
                assert.equal((await funds(who)).remain_quota, playground ? 1000000 : 999996);
            }
        });
        await suite.test('task retry and authoritative reconciliation preserve the original names and one log', async () => {
            const who = await account('task-before'), plugin = { key: 'names-task', name: 'Names task', version: '1.0.0', sourceHash: 'a'.repeat(64), models: ['name-task'], enabled: true, usageSchema: { requests: { type: 'number' } } }, quote = quoteTaskFromOptions({ ModelPrice: '{"name-task":0.35}' }, { model: 'name-task', group: 'default', userGroup: 'default', pluginKey: plugin.key, pluginVersion: plugin.version, sourceHash: plugin.sourceHash, facts: { requests: 1 } }, plugin), reservation = { requestId: randomUUID(), userId: who.userId, keyId: who.keyId, channelId: 9, model: 'name-task', amount: quote.amount, priceSnapshot: quote.snapshot };
            await billing.reserveTask(reservation);
            await rename(who);
            await billing.reserveTask(reservation);
            await billing.finalizeTask(reservation.requestId, 'uncertain', undefined, 1);
            const first = await log(reservation.requestId);
            assert.equal(first.source_username, who.name);
            assert.equal(first.source_token_name, who.keyName);
            await rename(who, 'later');
            const evidence = { kind: 'provider-terminal', pluginKey: plugin.key, pluginVersion: plugin.version, sourceHash: plugin.sourceHash, providerTaskIdHash: 'b'.repeat(64), responseHash: 'c'.repeat(64), terminalStatus: 'SUCCESS', httpStatus: 200, observedAt: Date.now() };
            assert.deepEqual(await billing.reconcileTask(reservation.requestId, 'success', undefined, 2, evidence), { state: 'settled', quota: 175000 });
            await billing.reconcileTask(reservation.requestId, 'success', undefined, 3, evidence);
            const ended = await log(reservation.requestId);
            assert.equal(ended.id, first.id);
            assert.equal(ended.source_username, who.name);
            assert.equal(ended.source_token_name, who.keyName);
            assert.deepEqual(await funds(who), { quota: 825000, used_quota: 175000, request_count: 1, remain_quota: 825000, key_used: 175000 });
        });
        await suite.test('legacy unsnapshotted live logs retain documented fallback and historical logs keep source names', async () => {
            const who = await account('legacy-before'), { requestId } = await billing.reserve(input(who));
            await db.query('UPDATE billing_ledger SET usage=NULL WHERE request_id=$1', [requestId]);
            await rename(who);
            await billing.finalize(requestId, 'success', { prompt_tokens: 2, completion_tokens: 1 }, 1);
            assert.equal((await log(requestId)).source_username, '');
            assert.equal((await usage.logs({ request_id: requestId }, undefined, 100)).items[0].username, `${who.name}-after`);
            await db.query("INSERT INTO usage_logs(user_id,type,quota,model_name,channel,prompt_tokens,completion_tokens,use_time,is_stream,is_historical,source_username,source_token_name,source_request_id)VALUES($1,2,0,'historic',0,0,0,0,false,true,'historic-owner','historic-key','historic-names')", [who.userId]);
            const historical = (await usage.logs({ request_id: 'historic-names', username: 'historic-owner', token_name: 'historic-key' }, undefined, 100)).items[0];
            assert.equal(historical.username, 'historic-owner');
            assert.equal(historical.token_name, 'historic-key');
        });
        await suite.test('a failed shared task transaction rolls back both funds and temporary identity metadata', async () => {
            const who = await account('rollback-before'), requestId = randomUUID(), snapshot = (await db.query("SELECT price_snapshot FROM billing_ledger WHERE price_snapshot->>'kind'='task' LIMIT 1")).rows[0].price_snapshot, before = await funds(who);
            await assert.rejects(db.transaction(async (client) => { await billing.reserveTask({ requestId, userId: who.userId, keyId: who.keyId, channelId: 9, model: snapshot.model, amount: snapshot.task.quotedQuota, priceSnapshot: snapshot }, client); const saved = (await client.query('SELECT usage FROM billing_ledger WHERE request_id=$1', [requestId])).rows[0]; assert.deepEqual(saved.usage.log_identity, { source_username: who.name, source_token_name: who.keyName }); throw new Error('synthetic snapshot transaction rollback'); }), /synthetic snapshot transaction rollback/);
            assert.equal((await db.query('SELECT 1 FROM billing_ledger WHERE request_id=$1', [requestId])).rowCount, 0);
            assert.equal(await log(requestId), undefined);
            assert.deepEqual(await funds(who), before);
        });
    }
    finally {
        await db.onModuleDestroy();
        process.env.DATABASE_URL = original;
        await admin.query(`DROP SCHEMA "${schema}"CASCADE`);
        await admin.end();
    }
});
