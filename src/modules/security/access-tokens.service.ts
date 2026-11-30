import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { randomInt } from 'node:crypto';
import type { Request } from 'express';
import { DatabaseService } from '../../infrastructure/database/database.service.js';
import { integer, object } from '../../common/input.js';
import { keyHash } from '../../common/secrets.service.js';
import { auditRequestFacts } from '../audit-storage/audit-writer.service.js';
import { captureSecurityAudit } from '../auth/auth-audit.js';
import { AuthService } from '../auth/auth.service.js';
import { AuthorizationService } from '../authorization/authorization.service.js';
import type { SqlTransaction } from '../../infrastructure/database/database.types.js';
import { accessTokenCatalog, accessTokenScopeDictionary, normalizeTokenScopes, normalizeAccessTokenName } from './access-token-policy.js';

/** 长期管理凭证生命周期；只允许真实浏览器会话管理，不允许凭证自我增权。 */
@Injectable()
export class AccessTokensService {
  /** @param database 唯一持久化入口；@param auth 浏览器身份及单次proof验证器；@param authorization 当前目录读取与交易入口策略锁。 */
  constructor(private readonly database: DatabaseService, private readonly auth: AuthService, private readonly authorization: AuthorizationService) {}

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
  async catalog(req: Request) { const identity = await this.auth.requireBrowserUser(req); return { groups: accessTokenCatalog(identity.user.role, identity.user.permissions.admin_permissions), max_tokens: 20, default_expiry_days: 30 }; }

  /** @param req 浏览器会话；返回完整scope字典用于描述历史授权。 */
  async scopes(req: Request) { await this.auth.requireBrowserUser(req); return { resources: accessTokenScopeDictionary() }; }

  /**
   * 校验全量输入后消费精确grant-bound proof，并在用户锁内执行20个上限。
   * @param req 浏览器管理会话和access_token.generate proof。
   * @param input 名称、scope数组与Unix秒有效期，0表示永久。
   * @returns 一次性原始nap_令牌和脱敏item。
   */
  async create(req: Request, input: unknown) {
    // requestFacts在任何认证/数据库等待前冻结，只含服务器白名单。
    const requestFacts = auditRequestFacts(req,'/api/user/access_tokens');
    const identity = await this.auth.requireBrowserUser(req);
    const auditFacts = {...captureSecurityAudit(req,identity,'/api/user/access_tokens'),request:requestFacts};
    await this.auth.limitCritical(req, identity.user.id, 'access-token');
    const body = object(input);
    if (Object.keys(body).some((key) => !['name', 'scopes', 'expires_at'].includes(key))) throw new BadRequestException('Unexpected access token field');
    const name = normalizeAccessTokenName(body.name);
    const scopes = normalizeTokenScopes(body.scopes, identity.user.role, identity.user.permissions.admin_permissions);
    const expiresAt = integer(body.expires_at); const now = Math.floor(Date.now() / 1000);
    if (expiresAt !== 0 && expiresAt < now + 3600) throw new BadRequestException({ code: 'ACCESS_TOKEN_EXPIRY_INVALID', message: 'Access token expiry must be at least one hour from now.' });
    const authorized = await this.auth.consumeProof(req, 'access_token.generate', { scopes, expires_at: expiresAt });
    // 与Go生成器相同的62字符字母表，43次独立CSPRNG选择，不使用随机取模。
    const alphabet = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
    const token = 'nap_' + Array.from({ length: 43 }, () => alphabet[randomInt(alphabet.length)]).join('');
    const row = await this.database.transaction(async (client) => {
      // 策略shared必须先于用户/session锁；Root撤权exclusive与本次grant持有同一事务边界。
      await this.authorization.lockPolicy(client, 'shared');
      // 用户及浏览器session在同一事务锁内重验，proof消费后撤销/降权也不能mint PAT。
      const actor = await this.auth.assertSecurityActor(client, authorized);
      // matrix在策略锁与actor锁内重新读取，不用入口时的旧UI视图授予权限。
      const matrix = await this.authorization.assertPermissions(client, {id: Number(actor.id), role: Number(actor.role)}, []);
      normalizeTokenScopes(scopes, Number(actor.role), matrix);
      const count = Number((await client.query('SELECT count(*) AS count FROM user_access_tokens WHERE user_id=$1', [identity.user.id])).rows[0]?.count);
      if (count >= 20) throw new BadRequestException({ code: 'ACCESS_TOKEN_LIMIT', message: 'You can create at most 20 access tokens' });
      const result = await client.query('INSERT INTO user_access_tokens(user_id,name,token_hash,token_hint,scopes,expires_at,created_at) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *', [identity.user.id, name, keyHash(token), token.slice(-4), JSON.stringify(scopes), expiresAt, now]);
      // expected只含服务端已冻结的授权事实；RETURNING抑制或改写都拒绝，原始token不会交付。
      const expected = {user_id: identity.user.id, name, token_hash: keyHash(token), token_hint: token.slice(-4), scopes, expires_at: expiresAt, created_at: now};
      const inserted = result.rows[0];
      if (result.rowCount !== 1 || result.rows.length !== 1 || !inserted) throw new Error('Access token creation was not applied');
      this.assertFields(inserted, expected);
      await client.query("INSERT INTO security_audit_events(user_id,event_key,params_json) VALUES($1,'access_token.generate',$2)", [identity.user.id, JSON.stringify({ token_id: Number(inserted.id), name, scopes, expires_at: expiresAt, token_ref: keyHash(token) })]);
      return this.readStored(client, Number(inserted.id), expected);
    });
    // 只有真实提交且最终回读一致后记录，token明文从不进入审计。
    const item = this.present(row);
    await this.auth.recordSecurityAudit(auditFacts,'access_token.generate',{token_id:item.id,name:item.name,scopes:item.scopes,expires_at:item.expires_at,token_ref:item.token_ref});
    return { token, item };
  }

  /**
   * 改名无需proof；存在scopes时需绑定该token及新grant的proof。
   * @param req 浏览器身份。
   * @param tokenId 已验证的目标ID。
   * @param input name及可选scopes，禁止expires_at等只读赋值。
   * @returns 更新后的脱敏item。
   */
  async update(req: Request, tokenId: number, input: unknown) {
    // requestFacts在任何认证/数据库等待前冻结，只含服务器白名单。
    const requestFacts = auditRequestFacts(req,'/api/user/access_tokens/:id');
    const identity = await this.auth.requireBrowserUser(req);
    const auditFacts = {...captureSecurityAudit(req,identity,'/api/user/access_tokens/:id'),request:requestFacts};
    await this.auth.limitCritical(req, identity.user.id, 'access-token');
    const body = object(input);
    if (Object.keys(body).some((key) => !['name', 'scopes'].includes(key))) throw new BadRequestException('Unexpected access token field');
    const name = normalizeAccessTokenName(body.name);
    await this.owned(identity.user.id, tokenId);
    const scopes = body.scopes === undefined ? undefined : normalizeTokenScopes(body.scopes, identity.user.role, identity.user.permissions.admin_permissions);
    const authorized = scopes ? await this.auth.consumeProof(req, 'access_token.update', { token_id: tokenId, scopes }) : identity;
    const changed = await this.database.transaction(async (client) => {
      await this.authorization.lockPolicy(client, 'shared');
      // actor当前凭证、status/version/实时expiry在策略锁之后重验，保留原stored scopes。
      const actor = await this.auth.assertSecurityActor(client, authorized);
      // rename与grant共用同池真锁/READ COMMITTED宿主合同；matrix不改写原stored scopes。
      const matrix = await this.authorization.assertPermissions(client, {id: Number(actor.id), role: Number(actor.role)}, []);
      if (scopes) normalizeTokenScopes(scopes, Number(actor.role), matrix);
      // existing在同一用户锁之后锁定目标；rename也必须核对实际持久化而非只看HTTP成功。
      const existing = (await client.query('SELECT * FROM user_access_tokens WHERE id=$1 AND user_id=$2 FOR UPDATE', [tokenId, identity.user.id])).rows[0];
      if (!existing) throw new NotFoundException('Access token not found');
      const expected = {...existing, name, scopes: scopes ?? existing.scopes};
      const result = await client.query('UPDATE user_access_tokens SET name=$3,scopes=COALESCE($4,scopes) WHERE id=$1 AND user_id=$2 RETURNING *', [tokenId, identity.user.id, name, scopes ? JSON.stringify(scopes) : null]);
      if (result.rowCount !== 1 || result.rows.length !== 1 || !result.rows[0]) throw new Error('Access token update was not applied');
      this.assertFields(result.rows[0], expected);
      await client.query('INSERT INTO security_audit_events(user_id,event_key,params_json) VALUES($1,$2,$3)', [identity.user.id, scopes ? 'access_token.update' : 'access_token.rename', JSON.stringify({ token_id: tokenId, name, ...(scopes ? { scopes } : {}) })]);
      return {item:this.present(await this.readStored(client, tokenId, expected)),previousScopes:existing.scopes as string[]};
    });
    // 新旧grant取锁内真实行，不从客户端补造previous_scopes或token_ref。
    const item = changed.item;
    await this.auth.recordSecurityAudit(auditFacts,scopes?'access_token.update':'access_token.rename',{token_id:item.id,name:item.name,...(scopes?{scopes:item.scopes,previous_scopes:changed.previousScopes,token_ref:item.token_ref}:{})});
    return item;
  }

  /**
   * 对比服务端已冻结字段与PG RETURNING/最终行，拒绝触发器抑制/改写造成虚假成功。
   * @param row 实际数据库行；不返回或记录凭证秘密。
   * @param expected 服务器期望的身份、grant、期限、名称与凭证摘要。
   * @returns 完全匹配时正常返回；否则让整个宿主交易回滚。
   * @throws 非安全ID或任一授权字段不匹配时抛错。
   */
  private assertFields(row: Record<string, unknown>, expected: Record<string, unknown>): void {
    // numeric固定PG bigint语义；文本/数组采用精确比较，不接受触发器偷偷重排或增加scope。
    const id = Number(row.id);
    if (!Number.isSafeInteger(id) || id < 1) throw new Error('Unsafe access token identity');
    for (const field of ['user_id', 'expires_at', 'created_at']) if (!Number.isSafeInteger(Number(row[field])) || Number(row[field]) !== Number(expected[field])) throw new Error('Access token persisted identity mismatch');
    for (const field of ['name', 'token_hash', 'token_hint']) if (row[field] !== expected[field]) throw new Error('Access token persisted field mismatch');
    if (!Array.isArray(row.scopes) || JSON.stringify(row.scopes) !== JSON.stringify(expected.scopes)) throw new Error('Access token persisted grant mismatch');
    if (expected.id !== undefined && id !== Number(expected.id)) throw new Error('Access token persisted identity mismatch');
  }

  /**
   * 在所有写操作（含当前审计producer）之后回读，AFTER trigger改写同样必须回滚。
   * @param client 同池、已持策略和用户锁的交易。
   * @param tokenId RETURNING中的安全主键。
   * @param expected 固定应落库字段；不得取回已损坏行作为新期望。
   * @returns 已核实真实存储行；不在此处发放原始token。
   */
  private async readStored(client: SqlTransaction, tokenId: number, expected: Record<string, unknown>): Promise<Record<string, unknown>> {
    const stored = (await client.query('SELECT * FROM user_access_tokens WHERE id=$1 AND user_id=$2', [tokenId, expected.user_id])).rows[0];
    if (!stored) throw new Error('Access token persistence missing');
    this.assertFields(stored, {...expected, id: tokenId});
    return stored;
  }

  /** @param req 浏览器身份及access_token.revoke proof；@param tokenId 本人令牌，成功后立即失效。 */
  async revoke(req: Request, tokenId: number) {
    // requestFacts在任何认证/数据库等待前冻结，只含服务器白名单。
    const requestFacts = auditRequestFacts(req,'/api/user/access_tokens/:id');
    const identity = await this.auth.requireBrowserUser(req);
    const auditFacts = {...captureSecurityAudit(req,identity,'/api/user/access_tokens/:id'),request:requestFacts};
    await this.auth.limitCritical(req, identity.user.id, 'access-token');
    await this.owned(identity.user.id, tokenId);
    const authorized = await this.auth.consumeProof(req, 'access_token.revoke', { token_id: tokenId });
    const revoked = await this.database.transaction(async (client) => {
      await this.auth.assertSecurityActor(client, authorized);
      const result = await client.query('DELETE FROM user_access_tokens WHERE id=$1 AND user_id=$2 RETURNING token_hash,name', [tokenId, identity.user.id]);
      if (!result.rows[0]) throw new NotFoundException('Access token not found');
      await client.query("INSERT INTO security_audit_events(user_id,event_key,params_json) VALUES($1,'access_token.revoke',$2)", [identity.user.id, JSON.stringify({ token_id: tokenId, token_ref: result.rows[0].token_hash })]);
      return result.rows[0];
    });
    await this.auth.recordSecurityAudit(auditFacts,'access_token.revoke',{token_id:tokenId,name:String(revoked.name),token_ref:String(revoked.token_hash)});
  }

  /** @param req 浏览器身份；未导入旧凭证不伪造撤销成功，也不消费用户proof。 */
  async revokeLegacy(req: Request): Promise<never> { const identity = await this.auth.requireBrowserUser(req); await this.auth.limitCritical(req, identity.user.id, 'access-token'); throw new NotFoundException({ code: 'ACCESS_TOKEN_NOT_FOUND', message: 'Access token not found' }); }
}
