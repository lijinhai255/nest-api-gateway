import { randomBytes } from 'node:crypto';
import type { SqlTransaction } from '../infrastructure/database/database.types.js';

/** Go邀请代码的四位字母数字空间；拒绝采样避免对62^4取模引入偏差。 */
const alphabet = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
/** 四位base62代码总数；24位熵中超出该界的样本直接重试。 */
const codeSpace = alphabet.length ** 4;
/** 碰撞或熵样本拒绝最多64轮，故障不得无限占用注册事务。 */
const maxAttempts = 64;

/**
 * 为新账号分配未被任何历史/软删账号占用的邀请码；本函数不写用户或奖励。
 * @param client 唯一DataSource上的活动事务；首次namespace取锁须在inviter/用户行锁之前，已持同锁的懒分配可重入。
 * @returns 本事务分配锁保护的四位CSPRNG字母数字代码，用户INSERT仍由非空唯一索引兜底。
 * @throws 非活动事务、数据库异常或64轮内无法分配时抛错，调用方须回滚验证码/用户/奖励。
 */
export async function allocateAccountAffiliateCode(client: SqlTransaction): Promise<string> {
    await lockAccountAffiliateAllocation(client);
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
        // sample来自24位安全熵，超过base62空间时拒绝，不将偏差或无效样本变成代码。
        let sample = randomBytes(3).readUIntBE(0, 3);
        if (sample >= codeSpace)
            continue;
        // candidate保持四位，包括前导0；不携带用户名或公开身份的可预测部分。
        let candidate = '';
        for (let index = 0; index < 4; index++) {
            candidate = alphabet[sample % alphabet.length] + candidate;
            sample = Math.floor(sample / alphabet.length);
        }
        // 不排deleted_at：软删仍占用；purged已经释放live身份，不成为占用者。
        if ((await client.query('SELECT 1 FROM users WHERE aff_code=$1 AND purged_at IS NULL LIMIT 1', [candidate])).rowCount === 0)
            return candidate;
    }
    throw new Error('Unable to allocate an available affiliate code');
}

/**
 * 先于用户行锁占用统一分配命名空间；供懒分配在锁后重验既有码，再调用分配器。
 * @param client 同池真实活动事务，锁持续到提交/回滚；同一事务重入不会改变锁序。
 * @returns 获取命名空间独占锁后完成，不分配代码或写用户。
 * @throws 非活动QueryRunner或数据库错误时失败。
 */
export async function lockAccountAffiliateAllocation(client: SqlTransaction): Promise<void> {
    // runner是宿主事务持有的真实QueryRunner；不能传入独立池查询器模拟事务锁。
    const runner = client.manager?.queryRunner;
    if (!runner?.isTransactionActive || runner.manager !== client.manager)
        throw new Error('Affiliate allocation requires an active transaction');
    // 所有候选共用一个命名空间锁，避免重试过程中交叉持有多个代码锁而死锁。
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('new-api:affiliate-code-allocation',0))");
}
