import {projectAdminTwoFAStats} from './admin-user-security.protocol.js';
import { HttpException, Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { hash } from 'bcryptjs';
import { DatabaseService } from '../../infrastructure/database/database.service.js';
import type { SqlTransaction } from '../../infrastructure/database/database.types.js';
import { readGoOptions } from '../../infrastructure/settings/go-options.js';
import { keyHash, SecretsService } from '../../common/secrets.service.js';
import { verifyAccountPassword } from '../auth/account-password.js';
import type { AuthContext } from '../auth/auth.types.js';
import { newBackupCodes, newTotpSecret, normalizeBackupCode, verifyTotp } from './totp.js';
import type { PrimaryLoginFacts } from '../oauth/oauth.types.js';

/** @param code Go固定公开错误码；@param message 固定英语翻译键；@param status Go错误HTTP状态，默认200的业务失败。 */
export function factorError(code: string, message: string, status = 200): never { throw new HttpException({ success: false, code, message }, status); }

/** 凭证、flow、次数与恢复码真实持久化；无Auth反向依赖，调用方负责actor锁和安全版本轮换。 */
@Injectable()
export class TwoFactorService {
  /** @param database 唯一数据库；@param secrets 部署者AES-GCM秘密持有者。 */
  constructor(private readonly database: DatabaseService, private readonly secrets: SecretsService) {}

  /** @param owner 当前用户；@returns 无factor也如实返回disabled，绝不透传secret。 */
  async status(owner: number) {
    const row = (await this.database.query('SELECT * FROM two_fas WHERE user_id=$1 AND deleted_at IS NULL', [owner])).rows[0];
    const enabled = row?.is_enabled === true; const locked = Boolean(row?.locked_until && new Date(String(row.locked_until)).getTime() > Date.now());
    if (!enabled) return { enabled: false, locked };
    const count = (await this.database.query('SELECT count(*) AS count FROM two_fa_backup_codes WHERE user_id=$1 AND NOT is_used AND deleted_at IS NULL', [owner])).rows[0]!;
    return { enabled: true, locked, backup_codes_remaining: Number(count.count) };
  }

  /**
   * 单一factor策略；已注册TOTP不因锁定退回password，强制factor操作无factor时为空。
   * @param owner 已验证用户；@param scope 精确动作范围。
   * @returns 实际可用方式和锁定理由；未启用/重复启用以Go业务错误拒绝。
   */
  async methods(owner: number, scope: string): Promise<Array<{ method: string; available: boolean; reason?: string }>> {
    const state = await this.status(owner);
    // set/change是不同proof范围，即使已有TOTP也不能用错误的密码状态请求授权。
    const user=(await this.database.query('SELECT password_hash FROM users WHERE id=$1',[owner])).rows[0];
    if(scope==='account.password.set'&&user?.password_hash||scope==='account.password.change'&&!user?.password_hash)factorError('SECURITY_ACTION_FORBIDDEN','You do not have permission to perform this action.',403);
    if (scope === '2fa.setup' && state.enabled) factorError('TWOFA_ALREADY_ENABLED', 'Two-factor authentication is already enabled.');
    if (['2fa.disable', '2fa.backup_codes.regenerate'].includes(scope) && !state.enabled) factorError('TWOFA_NOT_ENABLED', 'Two-factor authentication is not enabled.');
    if (state.enabled) return [{ method: '2fa', available: !state.locked, ...(state.locked ? { reason: 'Two-factor authentication is temporarily locked.' } : {}) }];
    if (['channel.key.read', 'auth.login', 'passkey.delete'].includes(scope)) return [];
    // 只有真正配置密码才能提供password；GitHub-only用户通过原popup安全验证，不返回虚假可用密码。
    const options=await readGoOptions(this.database,this.secrets);
    const passwordEnabled=(options.PasswordLoginEnabled??'true')==='true';
    if(user?.password_hash)return [{method:'password',available:passwordEnabled,...(!passwordEnabled?{reason:'Password authentication is disabled.'}:{})}];
    const available=(await this.oauthProviders(owner)).length>0;
    return [{method:'oauth',available,...(!available?{reason:'No linked OAuth provider is available.'}:{})}];
  }

    /** @param owner 已验证用户。 @returns 真实已绑定且配置完备的GitHub选项，不暴露subject/secret。 */
    async oauthProviders(owner: number): Promise<Array<{
        slug: string;
        name: string;
    }>> { const user = (await this.database.query('SELECT github_id FROM users WHERE id=$1 AND status=1 AND deleted_at IS NULL', [owner])).rows[0]; const options = await readGoOptions(this.database, this.secrets); return user?.github_id && options.GitHubOAuthEnabled === 'true' && options.GitHubClientId && options.GitHubClientSecret ? [{ slug: 'github', name: 'GitHub' }] : []; }

  /** @param client 已持有用户锁事务；@param owner 用户；@param codes 新恢复码；替换旧hash，明文只存在内存。 */
  private async replaceCodes(client: SqlTransaction, owner: number, codes: string[]) {
    await client.query('UPDATE two_fa_backup_codes SET deleted_at=now() WHERE user_id=$1 AND deleted_at IS NULL', [owner]);
    for (const code of codes) await client.query('INSERT INTO two_fa_backup_codes(user_id,code_hash) VALUES($1,$2)', [owner, await hash(code, 10)]);
  }

  /**
   * 在actor锁事务内重建pending factor和五分钟setup flow；重开setup使旧flow失效。
   * @param client 当前actor事务；@param identity 当前actor；@param user 已锁定用户资料。
   * @returns secret、真实otpauth URI、4个备用码及flow，仅本次授权setup显示。
   */
  async setup(client: SqlTransaction, identity: AuthContext, user: Record<string, unknown>) {
    const existing = (await client.query('SELECT * FROM two_fas WHERE user_id=$1 FOR UPDATE', [identity.user.id])).rows[0];
    if (existing?.is_enabled && !existing.deleted_at) factorError('TWOFA_ALREADY_ENABLED', 'Two-factor authentication is already enabled.');
    await client.query("UPDATE auth_flows SET consumed_at=now() WHERE user_id=$1 AND purpose='2fa_setup' AND consumed_at IS NULL", [identity.user.id]);
    await client.query('DELETE FROM two_fas WHERE user_id=$1', [identity.user.id]);
    const secret = newTotpSecret(); const codes = newBackupCodes();
    const pending = (await client.query('INSERT INTO two_fas(user_id,secret_ciphertext) VALUES($1,$2) RETURNING id', [identity.user.id, this.secrets.encrypt(secret)])).rows[0]!;
    await this.replaceCodes(client, identity.user.id, codes);
    const token = randomBytes(32).toString('base64url'); const expiresAt = Math.floor(Date.now() / 1000) + 300;
    await client.query("INSERT INTO auth_flows(token_hash,purpose,user_id,session_id,access_token_id,user_auth_version,payload_ciphertext,expires_at) VALUES($1,'2fa_setup',$2,$3,$4,$5,$6,$7)", [keyHash(token), identity.user.id, identity.credentialKind === 'access_token' ? null : identity.sessionId, identity.accessTokenId ?? null, identity.authVersion, this.secrets.encrypt(JSON.stringify({ factor_id: Number(pending.id) })), new Date(expiresAt * 1000)]);
    const issuer = (await readGoOptions(client, this.secrets)).SystemName ?? 'New API';
    const uri = `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(`${user.username} (${issuer})`)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&digits=6&period=30`;
    return { secret, qr_code_data: uri, backup_codes: codes, flow_token: token, expires_at: expiresAt };
  }

  /** @param client actor锁事务；@param identity 当前actor；@param token setup flow；@param code 仅数字TOTP可激活。 */
  async enable(client: SqlTransaction, identity: AuthContext, token: unknown, code: unknown) {
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/u.test(token)) factorError('TWOFA_SETUP_INVALID', 'The two-factor setup has expired or changed. Start setup again.', 409);
    const flow = (await client.query("SELECT * FROM auth_flows WHERE token_hash=$1 AND purpose='2fa_setup' AND user_id=$2 AND session_id IS NOT DISTINCT FROM $3 AND access_token_id IS NOT DISTINCT FROM $4 AND user_auth_version=$5 AND expires_at>now() AND consumed_at IS NULL FOR UPDATE", [keyHash(token), identity.user.id, identity.credentialKind === 'access_token' ? null : identity.sessionId, identity.accessTokenId ?? null, identity.authVersion])).rows[0];
    if (!flow) factorError('TWOFA_SETUP_INVALID', 'The two-factor setup has expired or changed. Start setup again.', 409);
    const payload = JSON.parse(this.secrets.decrypt(String(flow.payload_ciphertext))) as { factor_id: number };
    const factor = (await client.query('SELECT * FROM two_fas WHERE user_id=$1 AND id=$2 AND NOT is_enabled AND deleted_at IS NULL FOR UPDATE', [identity.user.id, payload.factor_id])).rows[0];
    if (!factor) factorError('TWOFA_SETUP_INVALID', 'The two-factor setup has expired or changed. Start setup again.', 409);
    if (typeof code !== 'string' || !verifyTotp(this.secrets.decrypt(String(factor.secret_ciphertext)), code)) factorError('TWOFA_CODE_INVALID', 'The authenticator code is incorrect.');
    await client.query('UPDATE two_fas SET is_enabled=true,failed_attempts=0,locked_until=NULL,updated_at=now() WHERE id=$1', [factor.id]);
    await client.query('UPDATE auth_flows SET consumed_at=now() WHERE id=$1', [flow.id]);
    return {};
  }

  /**
   * 串行锁factor验证真实TOTP/恢复码；错误次数先提交再抛业务错误，恢复码原子单次使用。
   * @param owner 用户ID；@param input 外部码；@param allowBackup false时只允许数字认证器码。
   * @returns 成功完成；错误/锁定返回Go固定公开业务码，不输出秘密。
   */
  async verifyCode(owner: number, input: unknown, allowBackup = true): Promise<void> {
    const result = await this.database.transaction(async (client) => {
      const factor = (await client.query('SELECT * FROM two_fas WHERE user_id=$1 AND is_enabled AND deleted_at IS NULL FOR UPDATE', [owner])).rows[0];
      if (!factor) return 'missing';
      const lockedUntil = factor.locked_until ? new Date(String(factor.locked_until)).getTime() : 0;
      if (lockedUntil > Date.now()) return 'locked';
      const code = typeof input === 'string' && input.length <= 128 ? input.trim() : '';
      let valid = verifyTotp(this.secrets.decrypt(String(factor.secret_ciphertext)), code);
      const backup = allowBackup ? normalizeBackupCode(code) : undefined;
      if (!valid && backup) {
        const rows = (await client.query('SELECT id,code_hash FROM two_fa_backup_codes WHERE user_id=$1 AND NOT is_used AND deleted_at IS NULL ORDER BY id FOR UPDATE', [owner])).rows;
        for (const row of rows) if (await verifyAccountPassword(backup, String(row.code_hash))) { await client.query('UPDATE two_fa_backup_codes SET is_used=true,used_at=now() WHERE id=$1 AND NOT is_used', [row.id]); valid = true; break; }
      }
      if (valid) { await client.query('UPDATE two_fas SET failed_attempts=0,locked_until=NULL,last_used_at=now(),updated_at=now() WHERE id=$1', [factor.id]); return 'ok'; }
      const failed = lockedUntil ? 1 : Number(factor.failed_attempts) + 1;
      await client.query('UPDATE two_fas SET failed_attempts=$2,locked_until=$3,updated_at=now() WHERE id=$1', [factor.id, failed, failed >= 5 ? new Date(Date.now() + 300_000) : null]);
      return 'invalid';
    });
    if (result === 'missing') factorError('TWOFA_NOT_ENABLED', 'Two-factor authentication is not enabled.');
    if (result === 'locked') factorError('SECURITY_VERIFICATION_LOCKED', 'Two-factor authentication is temporarily locked.');
    if (result !== 'ok') factorError('SECURITY_VERIFICATION_FAILED', 'Verification failed. Please try again.');
  }

  /** @param client actor锁事务；@param owner 本人ID；删除factor和备用码，调用方推进用户版本。 */
  async disable(client: SqlTransaction, owner: number) {
    const factor = (await client.query('SELECT id FROM two_fas WHERE user_id=$1 AND is_enabled AND deleted_at IS NULL FOR UPDATE', [owner])).rows[0];
    if (!factor) factorError('TWOFA_NOT_ENABLED', 'Two-factor authentication is not enabled.');
    await client.query('DELETE FROM two_fa_backup_codes WHERE user_id=$1', [owner]); await client.query('DELETE FROM two_fas WHERE user_id=$1', [owner]);
    return {};
  }

  /** @param client actor锁事务；@param owner 用户；返回新的4个备用码，调用方必须推进版本并撤销旧会话。 */
  async regenerate(client: SqlTransaction, owner: number) {
    const factor = (await client.query('SELECT id FROM two_fas WHERE user_id=$1 AND is_enabled AND deleted_at IS NULL FOR UPDATE', [owner])).rows[0];
    if (!factor) factorError('TWOFA_NOT_ENABLED', 'Two-factor authentication is not enabled.');
    const codes = newBackupCodes(); await this.replaceCodes(client, owner, codes); return { backup_codes: codes };
  }

  /** @param client 已锁用户事务；@param user 已完成password/GitHub主认证且版本未变的锁定用户。 @param facts 服务器主认证方法和可选旧绑定迁移。 @returns 真实挑战或无factor的undefined。 */
  async startLogin(client: SqlTransaction, user: Record<string, unknown>, facts:PrimaryLoginFacts={method:'password'}) {
    const factor = (await client.query('SELECT * FROM two_fas WHERE user_id=$1 AND is_enabled AND deleted_at IS NULL FOR UPDATE', [user.id])).rows[0];
    if (!factor) return undefined;
    if (factor.locked_until && new Date(String(factor.locked_until)).getTime() > Date.now()) factorError('SECURITY_METHOD_UNAVAILABLE', 'This verification method is currently unavailable.');
    const token = randomBytes(32).toString('base64url'); const expiresAt = Math.floor(Date.now() / 1000) + 300;
    await client.query("INSERT INTO auth_flows(token_hash,purpose,user_id,user_auth_version,payload_ciphertext,expires_at) VALUES($1,'login_verification',$2,$3,$4,$5)", [keyHash(token), user.id, user.auth_version, this.secrets.encrypt(JSON.stringify(facts)), new Date(expiresAt * 1000)]);
    return { require_verification: true, flow_token: token, expires_at: expiresAt, methods: [{ method: '2fa', available: true }] };
  }

  /** @param token 未认证登录flow；@returns 当前有效的owner/version，不能接受客户端user_id。 */
  async loginIdentity(token: unknown) {
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/u.test(token)) factorError('AUTH_FLOW_INVALID', 'Verification flow expired');
    const row = (await this.database.query("SELECT u.* FROM auth_flows f JOIN users u ON u.id=f.user_id WHERE f.token_hash=$1 AND f.purpose='login_verification' AND f.consumed_at IS NULL AND f.expires_at>now() AND u.auth_version=f.user_auth_version AND u.status=1 AND u.deleted_at IS NULL", [keyHash(token)])).rows[0];
    if (!row) factorError('AUTH_FLOW_INVALID', 'Verification flow expired');
    return row;
  }

    /** @param token 未消费真实登录flow。 @param client 省略时只读当前数据库；消费时传同事务。 @returns 加密服务器主认证事实，旧password payload仍兼容。 */
    async loginFacts(token: string, client: Pick<SqlTransaction, 'query'> = this.database): Promise<PrimaryLoginFacts> { const row = (await client.query("SELECT payload_ciphertext FROM auth_flows WHERE token_hash=$1 AND purpose='login_verification' AND consumed_at IS NULL AND expires_at>now()", [keyHash(token)])).rows[0]; if (!row)
        factorError('AUTH_FLOW_INVALID', 'Verification flow expired'); let facts: PrimaryLoginFacts; try {
        const payload = JSON.parse(this.secrets.decrypt(String(row.payload_ciphertext))) as PrimaryLoginFacts & {
            login_method?: string;
        };
        facts = payload.method ? payload : { method: payload.login_method as 'password' };
        if (!['password', 'github'].includes(facts.method) || facts.pendingGithubMigration && (facts.method !== 'github' || typeof facts.pendingGithubMigration.legacyId !== 'string' || !facts.pendingGithubMigration.legacyId || !/^\d{1,19}$/u.test(facts.pendingGithubMigration.subject)))
            throw new Error();
    }
    catch {
        factorError('AUTH_FLOW_INVALID', 'Verification flow expired');
    } return facts; }

  /** @param client 登录提交事务；@param token 已经过真实factor验证的flow；@param version 校验时版本；返回锁定用户并原子消费flow。 */
  async consumeLogin(client: SqlTransaction, token: string, version: unknown) {
    const row = (await client.query("SELECT u.*,f.id AS flow_id FROM users u JOIN auth_flows f ON f.user_id=u.id WHERE f.token_hash=$1 AND f.purpose='login_verification' AND f.consumed_at IS NULL AND f.expires_at>now() AND u.auth_version=f.user_auth_version AND u.auth_version=$2 AND u.status=1 AND u.deleted_at IS NULL FOR UPDATE OF u,f", [keyHash(token), version])).rows[0];
    if (!row) factorError('AUTH_FLOW_INVALID', 'Verification flow expired');
    const enabled = (await client.query('SELECT id FROM two_fas WHERE user_id=$1 AND is_enabled AND deleted_at IS NULL FOR UPDATE', [row.id])).rows[0];
    if (!enabled) factorError('AUTH_FLOW_INVALID', 'Verification flow expired');
    const facts=await this.loginFacts(token,client);
    await client.query('UPDATE auth_flows SET consumed_at=now() WHERE id=$1', [row.flow_id]); return {user:row,facts};
  }

  /** @returns 真实两个独立Scoped计数；分子不JOIN用户，按Go binary64 ties-even固定一位小数，不clamp。 */
  async stats() {
    const users = Number((await this.database.query('SELECT count(*) AS count FROM users WHERE deleted_at IS NULL')).rows[0]!.count);
    const enabled = Number((await this.database.query('SELECT count(*) AS count FROM two_fas WHERE is_enabled AND deleted_at IS NULL')).rows[0]!.count);
    return projectAdminTwoFAStats(users,enabled);
  }
}
