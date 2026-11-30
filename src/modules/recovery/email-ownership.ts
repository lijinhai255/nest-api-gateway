import type { SqlTransaction } from '../../infrastructure/database/database.types.js';
import { normalizeEmail, recoveryError } from './recovery-policy.js';

/** @param client 当前事务；@param input 目标邮箱；@returns 规范邮箱所有权互斥锁，空邮箱可重复；必须在actor/目标用户行锁前取得。 */
export async function lockNormalizedEmail(client: SqlTransaction, input: string): Promise<void> {
 // email使用与注册/绑定相同规范化及固定锁域，不与Go数据库共享连接或锁。
 const email = normalizeEmail(input); if (email) await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,739201020))', [email]);
}

/** @param client 当前事务/唯一查询入口；@param input 目标邮箱；@param exclude 当前本人ID，默认0；@returns Go Unscoped邮箱占用判断，软删邮箱继续保留，不强制清理历史重复项。 */
export async function ensureEmailAvailable(client: Pick<SqlTransaction, 'query'>, input: string, exclude = 0): Promise<void> {
 // email空值可重复；保留旧大小写邮箱的等价判断，不把SQL行或地址带进错误。
 const email = normalizeEmail(input); if (!email) return;
 const found = (await client.query('SELECT id FROM users WHERE lower(btrim(email))=$1 AND id<>$2 AND purged_at IS NULL LIMIT 1', [email, exclude])).rows[0];
 if (found) recoveryError('EMAIL_ALREADY_TAKEN', 'Email address is already in use');
}
