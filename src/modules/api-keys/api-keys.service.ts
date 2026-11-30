import {readOnlyKeyAuthorization}from'./api-keys.readonly.js';
import type{ReadOnlyKeyView}from'../key-usage/key-usage.types.js';
import { BadRequestException, ConflictException, ForbiddenException, HttpException, Injectable, NotFoundException, UnauthorizedException, NotImplementedException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import type { Request } from 'express';
import { DatabaseService } from '../../infrastructure/database/database.service.js';
import { ApiKeyEntity } from '../../infrastructure/database/entities/index.js';
import { SecretsService, keyHash } from '../../common/secrets.service.js';
import { pagination, string } from '../../common/input.js';
import { AuthService } from '../auth/auth.service.js';
import type { AuthContext, GatewayUser } from '../auth/auth.types.js';
import type { SqlTransaction } from '../../infrastructure/database/database.types.js';
import type { KeyPolicy } from './api-keys.input.js';
import { GO_OPTIONS_LOCK, readGoOptions } from '../../infrastructure/settings/go-options.js';
import { resolveGroupPolicy } from '../../infrastructure/settings/group-policy.js';
import { keyIpAllowed } from './key-network-policy.js';
import { hasModelBillingConfig, pricingMaps } from '../pricing/pricing.config.js';
import { modelMatchOptions, projectModelAllowed, tokenModelAllowed } from './key-project-policy.js';

/** Key认证的固定非秘密身份；任务解码后复用同一模型策略，不重新相信客户端model。 */
export interface ApiKeyIdentity {
  /** 当前有效用户的白名单字段。 */ user: GatewayUser;
  /** 已认证Key主键。 */ keyId: number;
  /** 入场Key名称，仅用于日志。 */ keyName: string;
  /** 已授权的具体组。 */ group: string;
  /** 启用时的原模型CSV集合，matcher再按Go有限别名规则授权；省略表示不限制。 */ allowedModels?: string[];
  /** 非空时的新推理模型锁定，不能作为缺省模型自动填充。 */ defaultModel?: string;
  /** 仅模型限制开启时固定的四项非秘密归一设置，不含其余站点配置。 */ modelMatchOptions?: Record<string, string>;
}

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
   * 在事务锁下重验当前actor；内部签发没有会话时也必须读取有效本人行。
   * @param client 已先持有Go设置锁的写事务。
   * @param ownerId 由管理认证或内部宿主确定的用户。
   * @param actor HTTP入场身份，省略仅供可信内部调用。
   * @returns 当前有效用户行，后续组授权不得使用旧HTTP快照。
   */
  private async currentPolicyOwner(client: SqlTransaction, ownerId: number, actor?: AuthContext): Promise<Record<string, unknown>> {
    if (actor && actor.user.id !== ownerId) throw new UnauthorizedException('Authentication required');
    // current来自同一写事务用户锁；HTTP身份同时重验会话/PAT及auth_version。
    const current = actor ? await this.auth.assertSecurityActor(client, actor) : (await client.query('SELECT * FROM users WHERE id=$1 AND status=1 AND deleted_at IS NULL FOR UPDATE', [ownerId])).rows[0];
    if (!current) throw new UnauthorizedException('Authentication required');
    return current;
  }

  /**
   * 计算具体组的Go项目允许模型；写入时锁住启用渠道，避免禁用后沿用旧候选。
   * @param client 当前SQL边界，写事务必须在设置→用户→Key之后调用。
   * @param user 当前用户行；group_name来自数据库。
   * @param options 同一服务端设置快照，不读取客户端价格。
   * @param group 空串继承用户组，auto仍不在本片实现。
   * @param enabled 是否启用CSV模型限制。
   * @param csv 原策略或查询限制CSV，保留Go字段存在性。
   * @param lock true为策略写入，行锁保护选中渠道至提交；false只读选择器。
   * @returns 去重后的Go字节排序模型；无权/无倍率/无启用渠道时空集合。
   */
  private async projectModels(client: Pick<SqlTransaction, 'query'>, user: Record<string, unknown>, options: Record<string, string>, group: string, enabled: boolean, csv: string, lock: boolean): Promise<string[]> {
    if (group === 'auto') throw new NotImplementedException('Automatic group routing is not implemented');
    // effective为空组继承结果；policy按当前用户组和同一加密设置快照计算。
    const effective = group || String(user.group_name);
    const policy = resolveGroupPolicy(options, String(user.group_name));
    if (!policy.selectable.includes(effective)) return [];
    // maps只判断Go计费配置存在性；rows在写入时共享锁住当前仍启用的渠道。
    const maps = pricingMaps(options);
    const rows = (await client.query(`SELECT models FROM channels WHERE status=1 AND $1=ANY(group_names)${lock ? ' FOR SHARE' : ''}`, [effective])).rows;
    // names去重公开模型ID，后续按计费/限制过滤，再复现Go sort.Strings字节序。
    const names = [...new Set(rows.flatMap((row) => Array.isArray(row.models) ? row.models.map(String) : []))];
    return names.filter((model) => hasModelBillingConfig(maps, model, options.SelfUseModeEnabled === 'true') && projectModelAllowed(model, enabled, csv, options)).sort((left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right)));
  }

  /** @param user 当前锁定用户。 @param options 同一设置快照。 @param group 写入分组，空串继承本人组。 @returns 具体组已授权，否则403；root不绕过。 */
  private assertCurrentGroup(user: Record<string, unknown>, options: Record<string, string>, group: string): void {
    if (!resolveGroupPolicy(options, String(user.group_name)).selectable.includes(group || String(user.group_name))) throw new ForbiddenException('Group is not available to this user');
  }

  /** @param model 用户请求的新pin或需重验的旧pin。 @returns 始终抛Go HTTP200业务失败，不改变Key或额度。 */
  private unavailableDefault(model: string): never { throw new HttpException({ success: false, message: `Model ${model} is unavailable for this API key` }, 200); }

  /**
   * 在设置→当前用户→渠道锁下签发高熵令牌，不扣增用户余额。
   * @param ownerId 服务端确定的所有者。
   * @param policy 白名单表单策略，非空pin必须来自当前可计费模型列表。
   * @param actor 可选HTTP入场身份，写入时重验原session/PAT和认证版本。
   * @returns 仅含掩码的Key；明文须通过本人POST reveal获取。
   */
  async create(ownerId: number, policy: KeyPolicy, actor?: AuthContext) {
    return this.database.transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock($1)', [GO_OPTIONS_LOCK]);
      // current锁住当前有效所有者，options固定同事务设置，model是本次请求的精确pin。
      const current = await this.currentPolicyOwner(client, ownerId, actor);
      const options = await readGoOptions(client, this.secrets);
      const model = policy.default_model ?? '';
      if (model && !(await this.projectModels(client, current, options, policy.group, policy.model_limits_enabled, policy.model_limits, true)).includes(model)) this.unavailableDefault(model);
      this.assertCurrentGroup(current, options, policy.group);
      // count在用户行锁内计算，避免并发创建突破1000把限制。
      const count = await client.query<{ count: number }>('SELECT count(*)::int AS count FROM api_keys WHERE deleted_at IS NULL AND user_id=$1', [ownerId]);
      if (count.rows[0].count >= MAX_KEYS) throw new ConflictException('Maximum of 1000 API keys reached');
      // key为256位CSPRNG，凭证摘要与密文之外没有明文存储；所有策略已在同事务锁下通过。
      const key = randomBytes(32).toString('base64url');
      // created只保存凭证散列/密文及已验证策略，序列化后仅返回掩码。
      const created = await client.query('INSERT INTO api_keys(user_id,name,key_hash,key_ciphertext,status,remain_quota,unlimited_quota,expired_time,created_time,model_limits_enabled,model_limits,group_name,allow_ips,default_model,allow_user_quota_query) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *', [ownerId, policy.name, keyHash(`sk-${key}`), this.secrets.encrypt(key), policy.status ?? 1, policy.remain_quota, policy.unlimited_quota, policy.expired_time, Math.floor(Date.now() / 1000), policy.model_limits_enabled, policy.model_limits, policy.group, policy.allow_ips ?? '', model,policy.allow_user_quota_query??false]);
      return this.serialize(created.rows[0]);
    });
  }

  /**
   * 原子更新本人策略；权限缩小或显式pin字段触发Go可用模型重验，遗漏pin保持旧值。
   * @param ownerId 已认证所有者。
   * @param keyId 本人Key主键。
   * @param policy 新白名单表单，used_quota/accessed_time不可写。
   * @param actor HTTP入场身份；内部可信调用可省略，但仍检查当前有效用户。
   * @returns 当前掩码对象；不合法选择以Go HTTP200/success:false失败并回滚。
   */
  async update(ownerId: number, keyId: number, policy: KeyPolicy, actor?: AuthContext) {
    return this.database.transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock($1)', [GO_OPTIONS_LOCK]);
      // current锁住actor后才读取existing本人Key，保持设置→用户→Key锁序。
      const current = await this.currentPolicyOwner(client, ownerId, actor);
      const existing = (await client.query('SELECT * FROM api_keys WHERE deleted_at IS NULL AND id=$1 AND user_id=$2 FOR UPDATE', [keyId, ownerId])).rows[0];
      if (!existing) throw new NotFoundException('Token not found');
      // options固定配置；model遗漏时保留；changed与Go权限变更触发条件一致。
      const options = await readGoOptions(client, this.secrets);
      const model = policy.default_model ?? String(existing.default_model ?? '');
      const changed = policy.group !== existing.group_name || policy.model_limits_enabled !== existing.model_limits_enabled || policy.model_limits !== existing.model_limits;
      if (model && (changed || policy.default_model !== undefined) && !(await this.projectModels(client, current, options, policy.group, policy.model_limits_enabled, policy.model_limits, true)).includes(model)) this.unavailableDefault(model);
      this.assertCurrentGroup(current, options, policy.group);
      // result只改可编辑策略，既有used_quota/accessed_time和钱包保持原值。
      const result = await client.query('UPDATE api_keys SET name=$3,status=COALESCE($4,status),remain_quota=$5,unlimited_quota=$6,expired_time=$7,model_limits_enabled=$8,model_limits=$9,group_name=$10,default_model=$11,allow_user_quota_query=COALESCE($12,allow_user_quota_query),allow_ips=COALESCE($13,allow_ips) WHERE deleted_at IS NULL AND id=$1 AND user_id=$2 RETURNING *', [keyId, ownerId, policy.name, policy.status, policy.remain_quota, policy.unlimited_quota, policy.expired_time, policy.model_limits_enabled, policy.model_limits, policy.group, model, policy.allow_user_quota_query, policy.allow_ips]);
      return this.serialize(result.rows[0]);
    });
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
   * 读取当前用户具体组启用且有Go计费配置的模型，重复query限制按来源CSV处理。
   * @param ownerId 当前认证用户，禁用/删除后不能沿用旧用户组。
   * @param group 空串/省略继承当前用户组；不可用具体组返回空集合，auto501。
   * @param limits 可选重复model_limit查询值，空数组表示未限制；显式['']表示没有可用模型。
   * @returns 去重排序的模型名，不返回渠道凭证或客户端价格。
   */
  async policyModels(ownerId: number, group = '', limits: string[] = []): Promise<string[]> {
    // user与options在服务端重新读取，不相信前端缓存的用户组或定价列表。
    const user = (await this.database.query('SELECT * FROM users WHERE id=$1 AND status=1 AND deleted_at IS NULL', [ownerId])).rows[0];
    if (!user) throw new UnauthorizedException('Authentication required');
    const options = await readGoOptions(this.database, this.secrets);
    return this.projectModels(this.database, user, options, group, limits.length > 0, limits.join(','), false);
  }

  /**
   * 校验模型入口 Bearer，明确拒绝管理端会话与不带 sk- 前缀的输入。
   * @param req 模型调用的原始 HTTP 请求。
   * @param flavor normal为模型/GET并CAS过期耗尽状态，discovery同样拒绝但不改状态，readonly仅原Go专用只读入口。
   * @param model 确切路由模型；列表/既有任务读取用空串跳过单模型检查，任务提交先以空串认证再assertModel解码结果。
   * @returns 用户白名单、令牌ID、非秘密keyName及实际组；keyName供内部admission日志快照，不是凭证。
   * @throws UnauthorizedException 凭证、令牌状态、用户状态或期限失效时抛出 401。
   * @throws ForbiddenException IP未授权/无法解析、模型违反默认pin或允许集合时抛出 403。
   */
  async authenticate(req: Request, model: string, flavor:'normal'|'discovery'|'readonly'='normal'): Promise<ApiKeyIdentity> {
    const authorization = flavor==='readonly'?`Bearer ${readOnlyKeyAuthorization(req.headers.authorization).key}`:req.headers.authorization;
    if (!authorization || !/^Bearer sk-(?:[A-Za-z0-9_-]{43}|[A-Za-z0-9]{48})$/u.test(authorization)) throw new UnauthorizedException('Invalid API key');
    // 使用 JOIN 和显式别名，避免令牌 id/status/used_quota 覆盖用户白名单字段。
    const result = await this.database.query('SELECT u.*,k.id AS api_key_id,k.name AS api_key_name,k.group_name AS api_key_group,k.model_limits_enabled AS api_key_limits_enabled,k.model_limits AS api_key_limits,k.allow_ips AS api_key_ips,k.default_model AS api_key_default_model,k.auto_groups AS api_key_auto_groups,k.status AS api_key_status,k.expired_time AS api_key_expiry,k.remain_quota AS api_key_remaining,k.unlimited_quota AS api_key_unlimited FROM api_keys k JOIN users u ON u.id=k.user_id WHERE k.key_hash=$1 AND k.deleted_at IS NULL AND u.deleted_at IS NULL', [keyHash(authorization.slice(7))]);
    const row = result.rows[0];
    if (!row) throw new UnauthorizedException('Invalid API key');
    // normal含模型列表/既有任务读取；只有Go专用ReadOnly允许过期与耗尽。
    const now=Math.floor(Date.now()/1000),status=Number(row.api_key_status),expiry=Number(row.api_key_expiry);
    if(flavor==='readonly'){
      if(status===2)throw new UnauthorizedException('API key unavailable');
    }else{
      if(status!==1)throw new UnauthorizedException('API key unavailable');
      const expired=expiry!==-1&&expiry<now,exhausted=!row.api_key_unlimited&&Number(row.api_key_remaining)<=0;
      if(expired||exhausted){
        // discovery无写副作用；normal CAS只更新仍符合原失败事实的enabled Key，不能覆盖并发充值/禁用。
        if(flavor==='normal'){
          try{await this.database.query(expired?'UPDATE api_keys SET status=3 WHERE id=$1 AND status=1 AND expired_time<>-1 AND expired_time<$2':'UPDATE api_keys SET status=4 WHERE id=$1 AND status=1 AND NOT unlimited_quota AND remain_quota<=0',[row.api_key_id,...(expired?[now]:[])]);}catch{/* 与Go一样状态标记故障不将无效Key放行。 */}
        }
        throw new UnauthorizedException('API key unavailable');
      }
    }
    if(row.status!==1)throw new ForbiddenException('User unavailable');
    // clientIP只来自Express已配置的可信代理链；Go对不可解析地址与未命中规则分别报403。
    const clientIP = req.ip;
    if (!keyIpAllowed(String(row.api_key_ips ?? ''), clientIP)) {
      if (!clientIP || clientIP.includes('%') || !isIP(clientIP)) throw new ForbiddenException('Unable to resolve the client IP address');
      throw new ForbiddenException({ message: "Your IP address is not on this token's allowlist", code: 'access_denied' });
    }
    if(flavor==='readonly'){
      return{user:this.auth.serializeUser(row),keyId:Number(row.api_key_id),keyName:String(row.api_key_name),group:String(row.group_name)};
    }
    if (row.api_key_auto_groups || row.api_key_group === 'auto') throw new NotImplementedException('Imported automatic-group routing policies are not implemented');
    const effectiveGroup = String(row.api_key_group || row.group_name);
    // options只留在服务端，后续identity仅挑出四项非秘密模型归一配置。
    const options = await readGoOptions(this.database, this.secrets);
    const policy = resolveGroupPolicy(options, String(row.group_name));
    if (row.api_key_group ? !policy.selectable.includes(effectiveGroup) : !Object.hasOwn(policy.descriptions, effectiveGroup)) throw new ForbiddenException('Group is not available to this user');
    // allowedModels供内部模型列表过滤；空model跳过推理pin，但上方IP检查仍执行。
    const allowedModels = row.api_key_limits_enabled ? String(row.api_key_limits).split(',') : undefined;
    const keyId = Number(row.api_key_id);
    if (!Number.isSafeInteger(keyId) || keyId < 1) throw new Error('Unsafe API key id');
    // keyName来自同一次认证SELECT的显示名，绝不读取凭证密文或从请求体取值。
    const keyName=row.api_key_name;if(typeof keyName!=='string')throw new Error('API key name unavailable');
    // identity固定同一次认证读到的模型限制，任务必须在解码真实模型后再次调用assertModel。
    const identity: ApiKeyIdentity = { user: this.auth.serializeUser(row), keyId, keyName, group: effectiveGroup, ...(allowedModels ? { allowedModels, modelMatchOptions: modelMatchOptions(options) } : {}), ...(row.api_key_default_model ? { defaultModel: String(row.api_key_default_model) } : {}) };
    this.assertModel(identity, model);
    return identity;
  }
  /**
   * 专用ReadOnly认证后读取最小白名单预算，不向宿主返回密码/密文/完整user身份。
   * @param req 真实请求，来源IP不从请求体或任意header覆盖。
   * @returns 已授权Key预算；只有当前flag真才附signed owner wallet。
   * @throws 状态、owner、IP无效拒绝；过期/耗尽不写状态，DB坏整数不舍入。
   */
  async readOnlyView(req:Request):Promise<ReadOnlyKeyView>{
    const authorization=readOnlyKeyAuthorization(req.headers.authorization);
    const identity=await this.authenticate(req,'','readonly');
    const row=(await this.database.query(`SELECT k.id,k.user_id,k.name,k.remain_quota,k.used_quota,k.unlimited_quota,k.expired_time,k.model_limits,k.model_limits_enabled,k.allow_user_quota_query,k.allow_ips,u.quota AS user_quota,u.used_quota AS user_used_quota FROM api_keys k JOIN users u ON u.id=k.user_id WHERE k.id=$1 AND k.user_id=$2 AND k.status<>2 AND k.deleted_at IS NULL AND u.status=1 AND u.deleted_at IS NULL`,[identity.keyId,identity.user.id])).rows[0];
    if(!row)throw new UnauthorizedException('Invalid API key');
    if(!keyIpAllowed(String(row.allow_ips??''),req.ip))throw new ForbiddenException('IP address is not allowed by API key');
    /** @param field 已确认PG白名单整数。 @returns 安全数值，不改变任何额度。 */
    const number=(field:string):number=>{const value=Number(row[field]);if(!Number.isSafeInteger(value))throw new Error('Invalid stored key usage integer');return value;};
    return{keyId:number('id'),ownerId:number('user_id'),name:String(row.name),remainQuota:number('remain_quota'),usedQuota:number('used_quota'),unlimitedQuota:Boolean(row.unlimited_quota),expiredTime:number('expired_time'),modelLimits:String(row.model_limits),modelLimitsEnabled:Boolean(row.model_limits_enabled),authorization:{bearer:authorization.bearer,exact:authorization.exact},...(row.allow_user_quota_query?{userQuota:{total_available:number('user_quota'),total_used:number('user_used_quota')}}:{})};
  }

  /**
   * 对需要新选渠道的确切模型复现Go default_model pin与原模型集合限制。
   * @param identity 已通过IP/状态/期限/组检查的入场Key身份。
   * @param model 真实路由模型；空串仅用于模型列表/既有任务读取，不补全任何模型。
   * @returns 验证通过无副作用；不预留额度或执行上游。
   * @throws ForbiddenException 非空模型违反默认pin或允许集合时403。
   */
  assertModel(identity: Pick<ApiKeyIdentity, 'allowedModels' | 'defaultModel' | 'modelMatchOptions'>, model: string): void {
    if (model === '') return;
    if (identity.defaultModel && model !== identity.defaultModel) throw new ForbiddenException('Model not allowed by API key');
    if (!tokenModelAllowed(model, identity.allowedModels !== undefined, identity.allowedModels?.join(',') ?? '', identity.modelMatchOptions ?? {})) throw new ForbiddenException('Model not allowed by API key');
  }

}
