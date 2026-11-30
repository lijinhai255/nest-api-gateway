import type { SqlTransaction } from '../../infrastructure/database/database.types.js';
import { oauthError } from './oauth.types.js';
/** @param client 同一事务。 @param subjects 数字/旧用户名绑定，排序取锁以避免相反改绑互锁。 @returns 锁到事务结束，必须早于用户行锁。 */
export async function lockGithubSubjects(client: SqlTransaction, subjects: string[]): Promise<void> { for (const subject of [...new Set(subjects.filter(Boolean))].sort())
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,739201026))', ['github:' + subject]); }
/** @param client 已持身份锁的同一事务。 @param subject GitHub永久subject。 @returns 包含软删的唯一owner，歧义永久身份不得任取一行。 */
export async function githubOwner(client: SqlTransaction, subject: string): Promise<Record<string, unknown> | undefined> { const rows = (await client.query('SELECT * FROM users WHERE github_id=$1 AND purged_at IS NULL ORDER BY id LIMIT 2', [subject])).rows; const claim = (await client.query("SELECT user_id FROM oauth_identity_claims WHERE provider='github' AND subject=$1", [subject])).rows[0]; if (rows.length > 1 || claim && (!rows[0] || String(claim.user_id) !== String(rows[0].id)))
    oauthError('OAUTH_IDENTITY_CONFLICT', 'This GitHub account has already been bound'); return rows[0]; }
/** @param client 已锁provider与用户行的同一事务。 @param userId 真实锁定用户。 @param subject 经GitHub认证的永久subject。 @returns 原子同步claim和兼容列，其他owner占用拒绝。 */
export async function bindGithubIdentity(client: SqlTransaction, userId: number, subject: string): Promise<void> { const owner = await githubOwner(client, subject); if (owner && Number(owner.id) !== userId)
    oauthError('OAUTH_IDENTITY_CONFLICT', 'This GitHub account has already been bound'); await client.query("DELETE FROM oauth_identity_claims WHERE provider='github' AND user_id=$1 AND subject<>$2", [userId, subject]); await client.query("INSERT INTO oauth_identity_claims(provider,subject,user_id)VALUES('github',$1,$2)ON CONFLICT(provider,subject)DO NOTHING", [subject, userId]); const claim = (await client.query("SELECT user_id FROM oauth_identity_claims WHERE provider='github' AND subject=$1", [subject])).rows[0]; if (!claim || Number(claim.user_id) !== userId)
    oauthError('OAUTH_IDENTITY_CONFLICT', 'This GitHub account has already been bound'); const changed = await client.query('UPDATE users SET github_id=$2 WHERE id=$1 AND purged_at IS NULL RETURNING github_id', [userId, subject]); if (changed.rowCount !== 1 || changed.rows[0]?.github_id !== subject)
    throw new Error('GitHub binding was not persisted'); }
/** @param client 已取provider锁与用户锁。 @param userId 真实已完成第二因素的用户。 @param legacyId 开始挑战时的旧绑定。 @param subject 经GitHub验证的永久ID。 @returns 原绑定仍未变化时改写；变化后保留新绑定并返回false。 */
export async function migrateGithubIdentity(client: SqlTransaction, userId: number, legacyId: string, subject: string): Promise<boolean> { const current = (await client.query('SELECT github_id FROM users WHERE id=$1 AND purged_at IS NULL FOR UPDATE', [userId])).rows[0]; if (!current || current.github_id !== legacyId)
    return false; await bindGithubIdentity(client, userId, subject); return true; }
