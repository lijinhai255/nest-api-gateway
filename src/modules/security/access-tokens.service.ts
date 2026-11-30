import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { randomInt } from 'node:crypto';
import type { Request } from 'express';
import { DatabaseService } from '../../infrastructure/database/database.service.js';
import { integer, object } from '../../common/input.js';
import { keyHash } from '../../common/secrets.service.js';
import { AuthService } from '../auth/auth.service.js';
import { accessTokenCatalog, accessTokenScopeDictionary, normalizeTokenScopes, normalizeAccessTokenName } from './access-token-policy.js';

/** 长期管理凭证生命周期；只允许真实浏览器会话管理，不允许凭证自我增权。 */
@Injectable()
export class AccessTokensService {
  /** @param database 唯一持久化入口；@param auth 浏览器身份及单次proof验证器。 */
  constructor(private readonly database: DatabaseService, private readonly auth: AuthService) {}

  /** @param row 已授权数据库行；返回Go AccessTokenItem，明文永不回显。 */
  private present(row: Record<string, unknown>) {
    const safe = (name: string) => { const value = Number(row[name]); if (!Number.isSafeInteger(value)) throw new Error('Unsafe access token integer'); return value; };
    return { id: safe('id'), name: String(row.name), token_ref: String(row.token_hash), token_hint: String(row.token_hint), scopes: row.scopes as string[], expires_at: safe('expires_at'), last_used_at: safe('last_used_at'), last_used_ip: String(row.last_used_ip), created_at: safe('created_at') };
  }

  /** @param owner 用户；@param tokenId 令牌ID；不存在/他人统一404，且不先消费proof。 */
  private async owned(owner: number, tokenId: number) {
    const row = (await this.database.query('SELECT * FROM user_access_tokens WHERE id=$1 AND user_id=$2', [tokenId, owner])).rows[0];
    if (!row) throw new NotFoundException({ code: 'ACCESS_TOKEN_NOT_FOUND', message: 'Access token not found' });
    return row;
  }

  /** @param req 浏览器会话；只从真实存储列出项，未导入旧非scope凭证故legacy为空。 */
  async list(req: Request) {
    const identity = await this.auth.requireBrowserUser(req);
    const records = await this.database.query('SELECT * FROM user_access_tokens WHERE user_id=$1 ORDER BY id DESC', [identity.user.id]);
    return { items: records.rows.map((row) => this.present(row)), legacy: null };
  }

  /** @param req 浏览器会话；返回角色当前可授予的目录与Go限制参数。 */
  async catalog(req: Request) { const identity = await this.auth.requireBrowserUser(req); return { groups: accessTokenCatalog(identity.user.role), max_tokens: 20, default_expiry_days: 30 }; }

  /** @param req 浏览器会话；返回完整scope字典用于描述历史授权。 */
  async scopes(req: Request) { await this.auth.requireBrowserUser(req); return { resources: accessTokenScopeDictionary() }; }

  /**
   * 校验全量输入后消费精确grant-bound proof，并在用户锁内执行20个上限。
   * @param req 浏览器管理会话和access_token.generate proof。
   * @param input 名称、scope数组与Unix秒有效期，0表示永久。
   * @returns 一次性原始nap_令牌和脱敏item。
   */
  async create(req: Request, input: unknown) {
    const identity = await this.auth.requireBrowserUser(req);
    await this.auth.limitCritical(req, identity.user.id, 'access-token');
    const body = object(input);
    if (Object.keys(body).some((key) => !['name', 'scopes', 'expires_at'].includes(key))) throw new BadRequestException('Unexpected access token field');
    const name = normalizeAccessTokenName(body.name);
    const scopes = normalizeTokenScopes(body.scopes, identity.user.role);
    const expiresAt = integer(body.expires_at); const now = Math.floor(Date.now() / 1000);
    if (expiresAt !== 0 && expiresAt < now + 3600) throw new BadRequestException({ code: 'ACCESS_TOKEN_EXPIRY_INVALID', message: 'Access token expiry must be at least one hour from now.' });
    const authorized = await this.auth.consumeProof(req, 'access_token.generate', { scopes, expires_at: expiresAt });
    // 与Go生成器相同的62字符字母表，43次独立CSPRNG选择，不使用随机取模。
    const alphabet = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
    const token = 'nap_' + Array.from({ length: 43 }, () => alphabet[randomInt(alphabet.length)]).join('');
    const row = await this.database.transaction(async (client) => {
      // 用户及浏览器session在同一事务锁内重验，proof消费后撤销/降权也不能mint PAT。
      const actor = await this.auth.assertSecurityActor(client, authorized);
      normalizeTokenScopes(scopes, Number(actor.role));
      const count = Number((await client.query('SELECT count(*) AS count FROM user_access_tokens WHERE user_id=$1', [identity.user.id])).rows[0]?.count);
      if (count >= 20) throw new BadRequestException({ code: 'ACCESS_TOKEN_LIMIT', message: 'You can create at most 20 access tokens' });
      const inserted = (await client.query('INSERT INTO user_access_tokens(user_id,name,token_hash,token_hint,scopes,expires_at,created_at) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *', [identity.user.id, name, keyHash(token), token.slice(-4), JSON.stringify(scopes), expiresAt, now])).rows[0]!;
      await client.query("INSERT INTO security_audit_events(user_id,event_key,params_json) VALUES($1,'access_token.generate',$2)", [identity.user.id, JSON.stringify({ token_id: Number(inserted.id), name, scopes, expires_at: expiresAt, token_ref: keyHash(token) })]);
      return inserted;
    });
    return { token, item: this.present(row) };
  }

  /**
   * 改名无需proof；存在scopes时需绑定该token及新grant的proof。
   * @param req 浏览器身份。
   * @param tokenId 已验证的目标ID。
   * @param input name及可选scopes，禁止expires_at等只读赋值。
   * @returns 更新后的脱敏item。
   */
  async update(req: Request, tokenId: number, input: unknown) {
    const identity = await this.auth.requireBrowserUser(req);
    await this.auth.limitCritical(req, identity.user.id, 'access-token');
    const body = object(input);
    if (Object.keys(body).some((key) => !['name', 'scopes'].includes(key))) throw new BadRequestException('Unexpected access token field');
    const name = normalizeAccessTokenName(body.name);
    await this.owned(identity.user.id, tokenId);
    const scopes = body.scopes === undefined ? undefined : normalizeTokenScopes(body.scopes, identity.user.role);
    const authorized = scopes ? await this.auth.consumeProof(req, 'access_token.update', { token_id: tokenId, scopes }) : identity;
    return this.database.transaction(async (client) => {
      const actor = await this.auth.assertSecurityActor(client, authorized);
      if (scopes) normalizeTokenScopes(scopes, Number(actor.role));
      const row = (await client.query('UPDATE user_access_tokens SET name=$3,scopes=COALESCE($4,scopes) WHERE id=$1 AND user_id=$2 RETURNING *', [tokenId, identity.user.id, name, scopes ? JSON.stringify(scopes) : null])).rows[0];
      if (!row) throw new NotFoundException('Access token not found');
      await client.query('INSERT INTO security_audit_events(user_id,event_key,params_json) VALUES($1,$2,$3)', [identity.user.id, scopes ? 'access_token.update' : 'access_token.rename', JSON.stringify({ token_id: tokenId, name, ...(scopes ? { scopes } : {}) })]);
      return this.present(row);
    });
  }

  /** @param req 浏览器身份及access_token.revoke proof；@param tokenId 本人令牌，成功后立即失效。 */
  async revoke(req: Request, tokenId: number) {
    const identity = await this.auth.requireBrowserUser(req);
    await this.auth.limitCritical(req, identity.user.id, 'access-token');
    await this.owned(identity.user.id, tokenId);
    const authorized = await this.auth.consumeProof(req, 'access_token.revoke', { token_id: tokenId });
    await this.database.transaction(async (client) => {
      await this.auth.assertSecurityActor(client, authorized);
      const result = await client.query('DELETE FROM user_access_tokens WHERE id=$1 AND user_id=$2 RETURNING token_hash', [tokenId, identity.user.id]);
      if (!result.rows[0]) throw new NotFoundException('Access token not found');
      await client.query("INSERT INTO security_audit_events(user_id,event_key,params_json) VALUES($1,'access_token.revoke',$2)", [identity.user.id, JSON.stringify({ token_id: tokenId, token_ref: result.rows[0].token_hash })]);
    });
  }

  /** @param req 浏览器身份；未导入旧凭证不伪造撤销成功，也不消费用户proof。 */
  async revokeLegacy(req: Request): Promise<never> { const identity = await this.auth.requireBrowserUser(req); await this.auth.limitCritical(req, identity.user.id, 'access-token'); throw new NotFoundException({ code: 'ACCESS_TOKEN_NOT_FOUND', message: 'Access token not found' }); }
}
