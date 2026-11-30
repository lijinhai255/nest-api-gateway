import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException, NotImplementedException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import type { Request } from 'express';
import { DatabaseService } from '../../infrastructure/database/database.service.js';
import { ApiKeyEntity } from '../../infrastructure/database/entities/index.js';
import { SecretsService, keyHash } from '../../common/secrets.service.js';
import { pagination, string } from '../../common/input.js';
import { AuthService } from '../auth/auth.service.js';
import type { GatewayUser } from '../auth/auth.types.js';
import type { KeyPolicy } from './api-keys.input.js';
import { readGoOptions } from '../../infrastructure/settings/go-options.js';
import { resolveGroupPolicy } from '../../infrastructure/settings/group-policy.js';

/** 同一用户最多 1000 把密钥；批量扫描搜索不会无界解密历史凭证。 */
const MAX_KEYS = 1000;

/** 令牌管理和模型入口鉴权；不代替 Billing 的账期与额度结算。 */
@Injectable()
export class ApiKeysService {
  /**
   * 注入数据库、管理会话鉴权和凭证加密边界。
   * @param database PostgreSQL 参数化查询与事务入口。
   * @param auth 当前用户白名单序列化与会话检查。
   * @param secrets 加密主密钥持有者，不向控制器暴露主密钥。
   */
  constructor(private readonly database: DatabaseService, private readonly auth: AuthService, private readonly secrets: SecretsService) {}

  /**
   * 将自己的数据库令牌转成前端完整字段，任何 GET 都只显示掩码。
   * @param row 已经过所有者过滤的 api_keys 行。
   * @returns 不包含散列、密文或完整原始密钥的前端对象。
   */
  private serialize(row: Record<string, unknown>) {
    const safe = (name: string) => {
      const value = Number(row[name]);
      if (!Number.isSafeInteger(value)) throw new Error(`Unsafe token integer: ${name}`);
      return value;
    };
    const key = this.secrets.decrypt(String(row.key_ciphertext));
    return { id: safe('id'), name: String(row.name), key: `${key.slice(0, 4)}**********${key.slice(-4)}`, status: safe('status'), remain_quota: safe('remain_quota'), used_quota: safe('used_quota'), unlimited_quota: Boolean(row.unlimited_quota), expired_time: safe('expired_time'), created_time: safe('created_time'), accessed_time: safe('accessed_time'), group: String(row.group_name), auto_groups: row.auto_groups ? JSON.parse(String(row.auto_groups)) as string[] : null, cross_group_retry: Boolean(row.cross_group_retry), default_model: String(row.default_model ?? ''), last_used_model: '', last_model_used_at: 0, model_limits_enabled: Boolean(row.model_limits_enabled), model_limits: String(row.model_limits), allow_ips: String(row.allow_ips ?? ''), allow_user_quota_query: Boolean(row.allow_user_quota_query) };
  }

  /**
   * 查找自己的单个令牌；root 同样不能跨用户读取。
   * @param ownerId 当前已认证用户 ID。
   * @param keyId 目标令牌 ID。
   * @returns 所有者匹配的数据库记录。
   * @throws NotFoundException 不存在或属于其他用户时统一 404。
   */
  private async owned(ownerId: number, keyId: number) {
    // row 的主键和所有者在同一个 Repository 条件中约束，避免跨用户读取。
    const row = await this.database.repository(ApiKeyEntity).findOneBy({ id: keyId, user_id: ownerId });
    if (!row) throw new NotFoundException('Token not found');
    return row;
  }

  /**
   * 列出或搜索自己的令牌，支持名称及令牌片段并返回前端分页契约。
   * @param ownerId 当前已认证用户 ID。
   * @param query 前端 keyword/token/p/size 查询对象。
   * @returns 掩码项、过滤后的总数与分页信息。
   */
  async list(ownerId: number, query: Record<string, string>) {
    const page = pagination(query);
    if (!Number.isSafeInteger(page.offset)) throw new BadRequestException('Invalid pagination');
    const keyword = string(query, 'keyword', '', 256).toLocaleLowerCase();
    const token = string(query, 'token', '', 256).replace(/^sk-/u, '');
    // records 由实体 Repository 读取，所有者过滤和扫描上限与原有 API 保持一致。
    const records = await this.database.repository(ApiKeyEntity).find({ where: { user_id: ownerId }, order: { id: 'DESC' }, take: MAX_KEYS });
    // selected 只包含本人的行；按明文片段过滤时只在服务端内存短暂解密。
    const selected = records.filter((row) => String(row.name).toLocaleLowerCase().includes(keyword) && (!token || this.secrets.decrypt(String(row.key_ciphertext)).includes(token)));
    return { items: selected.slice(page.offset, page.offset + page.page_size).map((row) => this.serialize(row)), total: selected.length, page: page.page, page_size: page.page_size };
  }

  /**
   * 读取单个自己的令牌。
   * @param ownerId 当前已认证用户。
   * @param keyId 请求的令牌。
   * @returns 掩码字段白名单。
   */
  async get(ownerId: number, keyId: number) { return this.serialize(await this.owned(ownerId, keyId)); }

  /**
   * 按Go可用组、特殊授权和倍率验证显式组；root不绕过用户组策略。
   * @param ownerId 服务端管理会话确定的用户。
   * @param group 已校验的显式组名，auto 模式由输入层拒绝。
   * @returns 验证完成后结束，未拥有组访问权时 403。
   */
  async assertGroup(ownerId: number, group: string): Promise<void> {
    const user = (await this.database.query('SELECT group_name FROM users WHERE id=$1 AND deleted_at IS NULL', [ownerId])).rows[0];
    if (!user) throw new ForbiddenException('Group is not available to this user');
    const policy = resolveGroupPolicy(await readGoOptions(this.database, this.secrets), String(user.group_name));
    if (!policy.selectable.includes(group || String(user.group_name))) throw new ForbiddenException('Group is not available to this user');
  }

  /**
   * 在锁住用户行的事务中签发高熵令牌，不扣增用户余额。
   * @param ownerId 管理会话确定的所有者，绝不来自请求 JSON。
   * @param policy 已校验令牌策略。
   * @returns 创建后的掩码对象；明文须通过专门 POST reveal 获取。
   */
  async create(ownerId: number, policy: KeyPolicy) {
    await this.assertGroup(ownerId, policy.group);
    return this.database.transaction(async (client) => {
      await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [ownerId]);
      const count = await client.query<{ count: number }>('SELECT count(*)::int AS count FROM api_keys WHERE deleted_at IS NULL AND user_id=$1', [ownerId]);
      if (count.rows[0].count >= MAX_KEYS) throw new ConflictException('Maximum of 1000 API keys reached');
      // key 为 256 位 CSPRNG 生成的 43 字符 base64url；sk- 仅用于协议区分。
      const key = randomBytes(32).toString('base64url');
      const created = await client.query('INSERT INTO api_keys(user_id,name,key_hash,key_ciphertext,status,remain_quota,unlimited_quota,expired_time,created_time,model_limits_enabled,model_limits,group_name) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *', [ownerId, policy.name, keyHash(`sk-${key}`), this.secrets.encrypt(key), policy.status ?? 1, policy.remain_quota, policy.unlimited_quota, policy.expired_time, Math.floor(Date.now() / 1000), policy.model_limits_enabled, policy.model_limits, policy.group]);
      return this.serialize(created.rows[0]);
    });
  }

  /**
   * 修改自己的策略，仅更新明确可写列；used_quota/accessed_time 只由 Billing 写。
   * @param ownerId 当前管理会话用户。
   * @param keyId 目标令牌 ID。
   * @param policy 新策略。
   * @returns 更新后的掩码对象。
   */
  async update(ownerId: number, keyId: number, policy: KeyPolicy) {
    await this.assertGroup(ownerId, policy.group);
    // 保留导入的兼容元数据可继续编辑名称；不能借此激活尚未实现的新能力。
    const existing = await this.owned(ownerId, keyId);
    if (policy.default_model && policy.default_model !== existing.default_model) throw new NotImplementedException('Changing a default model is not implemented');
    if (policy.allow_user_quota_query && !existing.allow_user_quota_query) throw new NotImplementedException('Enabling user quota queries is not implemented');
    const result = await this.database.query('UPDATE api_keys SET name=$3,status=COALESCE($4,status),remain_quota=$5,unlimited_quota=$6,expired_time=$7,model_limits_enabled=$8,model_limits=$9,group_name=$10,default_model=COALESCE($11,default_model),allow_user_quota_query=COALESCE($12,allow_user_quota_query) WHERE deleted_at IS NULL AND id=$1 AND user_id=$2 RETURNING *', [keyId, ownerId, policy.name, policy.status, policy.remain_quota, policy.unlimited_quota, policy.expired_time, policy.model_limits_enabled, policy.model_limits, policy.group, policy.default_model, policy.allow_user_quota_query]);
    if (!result.rows[0]) throw new NotFoundException('Token not found');
    return this.serialize(result.rows[0]);
  }

  /**
   * 修改启停状态，不覆盖其他策略和消费计数。
   * @param ownerId 当前管理会话用户。
   * @param keyId 目标令牌 ID。
   * @param status 1 启用、2 禁用。
   * @returns 当前完整掩码对象。
   */
  async status(ownerId: number, keyId: number, status: number) {
    const result = await this.database.query('UPDATE api_keys SET status=$3 WHERE deleted_at IS NULL AND id=$1 AND user_id=$2 RETURNING *', [keyId, ownerId, status]);
    if (!result.rows[0]) throw new NotFoundException('Token not found');
    return this.serialize(result.rows[0]);
  }

  /**
   * 原子批量删除或授权解密，任意 ID 不属于自己则整个操作回滚。
   * @param ownerId 当前管理会话用户。
   * @param ids 已校验且去重的目标令牌。
   * @param reveal true 返回裸密钥映射；false 删除并返回删除数量。
   * @returns 本人的密钥映射或删除数。
   */
  async batch(ownerId: number, ids: number[], reveal: true): Promise<{ keys: Record<number, string> }>;
  async batch(ownerId: number, ids: number[], reveal: false): Promise<number>;
  async batch(ownerId: number, ids: number[], reveal: boolean) {
    return this.database.transaction(async (client) => {
      const result = await client.query('SELECT * FROM api_keys WHERE deleted_at IS NULL AND user_id=$1 AND id=ANY($2::bigint[]) ORDER BY id FOR UPDATE', [ownerId, ids]);
      if (result.rowCount !== ids.length) throw new NotFoundException('Token not found');
      if (reveal) return { keys: Object.fromEntries(result.rows.map((row) => [Number(row.id), this.secrets.decrypt(String(row.key_ciphertext))])) };
      const removed = await client.query('UPDATE api_keys SET deleted_at=now() WHERE deleted_at IS NULL AND user_id=$1 AND id=ANY($2::bigint[])', [ownerId, ids]);
      return removed.rowCount ?? 0;
    });
  }

  /**
   * 返回 default 组启用渠道模型，不泄漏渠道凭证和其他管理字段。
   * @returns 模型名称去重排序后的字符串数组。
   */
  async policyModels(ownerId: number, group = 'default'): Promise<string[]> {
    await this.assertGroup(ownerId, group);
    const result = await this.database.query('SELECT models FROM channels WHERE status=1 AND $1=ANY(group_names)', [group]);
    return [...new Set(result.rows.flatMap((row) => Array.isArray(row.models) ? row.models.map(String) : []))].sort();
  }

  /**
   * 校验模型入口 Bearer，明确拒绝管理端会话与不带 sk- 前缀的输入。
   * @param req 模型调用的原始 HTTP 请求。
   * @param model 请求体中的确切模型名；仅内部模型列表使用空字符串跳过单模型检查，调用方必须过滤 allowedModels。
   * @returns 用户白名单、令牌ID、非秘密keyName及实际组；keyName供内部admission日志快照，不是凭证。
   * @throws UnauthorizedException 凭证、令牌状态、用户状态或期限失效时抛出 401。
   * @throws ForbiddenException 模型不在限制集合内时抛出 403。
   */
  async authenticate(req: Request, model: string): Promise<{ user: GatewayUser; keyId: number; keyName:string; group: string; allowedModels?: string[] }> {
    const authorization = req.headers.authorization;
    if (!authorization || !/^Bearer sk-(?:[A-Za-z0-9_-]{43}|[A-Za-z0-9]{48})$/u.test(authorization)) throw new UnauthorizedException('Invalid API key');
    // 使用 JOIN 和显式别名，避免令牌 id/status/used_quota 覆盖用户白名单字段。
    const result = await this.database.query('SELECT u.*,k.id AS api_key_id,k.name AS api_key_name,k.group_name AS api_key_group,k.model_limits_enabled AS api_key_limits_enabled,k.model_limits AS api_key_limits,k.allow_ips AS api_key_ips,k.auto_groups AS api_key_auto_groups FROM api_keys k JOIN users u ON u.id=k.user_id WHERE k.key_hash=$1 AND k.status=1 AND k.deleted_at IS NULL AND u.status=1 AND u.deleted_at IS NULL AND (k.expired_time=-1 OR k.expired_time>$2)', [keyHash(authorization.slice(7)), Math.floor(Date.now() / 1000)]);
    const row = result.rows[0];
    if (!row) throw new UnauthorizedException('Invalid API key');
    if (row.api_key_ips || row.api_key_auto_groups || row.api_key_group === 'auto') throw new NotImplementedException('Imported IP/automatic-group routing policies are not implemented');
    const effectiveGroup = String(row.api_key_group || row.group_name);
    const policy = resolveGroupPolicy(await readGoOptions(this.database, this.secrets), String(row.group_name));
    if (row.api_key_group ? !policy.selectable.includes(effectiveGroup) : !Object.hasOwn(policy.descriptions, effectiveGroup)) throw new ForbiddenException('Group is not available to this user');
    // allowedModels 供内部 GET /v1/models 列表过滤；空 model 仅由该内部调用传入。
    const allowedModels = row.api_key_limits_enabled ? String(row.api_key_limits).split(',') : undefined;
    if (model !== '' && allowedModels && !allowedModels.includes(model)) throw new ForbiddenException('Model not allowed by API key');
    const keyId = Number(row.api_key_id);
    if (!Number.isSafeInteger(keyId) || keyId < 1) throw new Error('Unsafe API key id');
    // keyName来自同一次认证SELECT的显示名，绝不读取凭证密文或从请求体取值。
    const keyName=row.api_key_name;if(typeof keyName!=='string')throw new Error('API key name unavailable');
    return { user: this.auth.serializeUser(row), keyId, keyName, group: effectiveGroup, ...(allowedModels ? { allowedModels } : {}) };
  }
}
