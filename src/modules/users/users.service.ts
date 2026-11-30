import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { Request } from 'express';
import { DatabaseService } from '../../infrastructure/database/database.service.js';
import { SecretsService } from '../../common/secrets.service.js';
import { readGoOptions } from '../../infrastructure/settings/go-options.js';
import { resolveGroupPolicy } from '../../infrastructure/settings/group-policy.js';
import { UserEntity } from '../../infrastructure/database/entities/index.js';
import { AuthService } from '../auth/auth.service.js';
import { id, integer, object, pagination, string, unsupported, type Input } from '../../common/input.js';
import type { GatewayUser } from '../auth/auth.types.js';
import { ensureEmailAvailable, lockNormalizedEmail } from '../recovery/email-ownership.js';
import { normalizeEmail } from '../recovery/recovery-policy.js';
import { BillingService } from '../billing/billing.service.js';
import { randomUUID } from 'node:crypto';

/** UserRecord 是管理用户页白名单，不暴露登录提示或权限内部结构。 */
type UserRecord = Omit<GatewayUser, 'has_password' | 'permissions'>;
/** sortableColumns 仅映射已声明的 SQL 列，外部排序值不能直接拼接。 */
const sortableColumns: Record<string, string> = { id: 'id', username: 'username', quota: 'quota', group: 'group_name', created_at: 'created_at' };

/** root 用户管理与人工额度调整，不声明未实现的委派管理员/账务删除能力。 */
@Injectable()
export class UsersService {
  /**
   * 注入认证与持久化服务。
   * @param database 共享 PostgreSQL 服务，事务保证额度调整原子性。
   * @param auth 管理端认证、口令派生与单次 proof 服务。
   * @param secrets 解密Go分组设置，不向用户响应输出密文或主密钥。
   * @param billing 账户创建同一事务发放初始额度的唯一资金入口。
   */
  constructor(private readonly database: DatabaseService, private readonly auth: AuthService, private readonly secrets: SecretsService, private readonly billing: BillingService) {}

  /**
   * 序列化列表资料，仅保留现有前端 User 契约允许的字段。
   * @param row 原始 users 数据库行。
   * @returns 无密码/凭证/会话数据的管理端用户资料。
   */
  private present(row: Record<string, unknown>): UserRecord {
    // has_password/permissions 只供当前登录用户界面使用，不放入管理用户记录。
    const { has_password: _hasPassword, permissions: _permissions, ...user } = this.auth.serializeUser(row);
    return user;
  }

  /**
   * 检查分组和委派权限输入，明确拒绝没有实现的能力。
   * @param body 创建或更新 JSON。
   * @throws 请求非 default 分组或非空权限矩阵时返回 501。
   */
  private supportedFields(body: Input, updating = false): void {
    if (!updating && body.group !== undefined && body.group !== 'default') unsupported('Only the default user group is supported');
    if (body.admin_permissions !== undefined) {
      // matrix 必须是对象，空对象兼容前端无权限设置的默认提交。
      const matrix = object(body.admin_permissions);
      if (Object.keys(matrix).length) unsupported('Delegated administrator permissions are not supported');
    }
    if (body.status !== undefined) throw new BadRequestException('Use user/manage to change account status');
  }

  /**
   * 读取并验证登录名，允许表单省略时保留原值。
   * @param body 创建/更新表单。
   * @param fallback 更新时原用户名；创建时省略则必填。
   * @returns 3–64 个 ASCII 登录标识字符。
   */
  private username(body: Input, fallback?: string): string {
    // username 与认证模块 setup/login 的允许字符保持一致。
    const username = string(body, 'username', fallback, 64);
    if (!/^[A-Za-z0-9_.@-]{3,64}$/u.test(username)) throw new BadRequestException('Invalid username');
    return username;
  }

  /**
   * 更新本人的语言/侧栏或显示资料，行锁合并 Go setting，绝不接受角色/余额赋值。
   * @param req 当前有效管理会话。
   * @param input 前端自助表单，仅允许明确支持的偏好和非敏感资料。
   * @returns 已过滤通知凭证的当前用户资料；保留未涉及的来源设置。
   */
  async updateSelf(req: Request, input: unknown): Promise<GatewayUser> {
    const current = await this.auth.requireUser(req);
    const body = object(input);
    const allowed = ['language', 'sidebar_modules', 'display_name', 'username', 'password', 'original_password'];
    if (Object.keys(body).some((key) => !allowed.includes(key)) || Object.keys(body).length === 0) throw new BadRequestException('Unsupported self profile field');
    if (body.password !== undefined && body.password !== '') unsupported('Self-service password change requires its own session rotation and verification flow');
    if (body.original_password !== undefined && body.original_password !== '') unsupported('Self-service password change is not implemented');
    if (body.language !== undefined && !['zh', 'zh-CN', 'zh-TW', 'zhCN', 'zhTW', 'en', 'fr', 'ru', 'ja', 'vi'].includes(string(body, 'language', undefined, 16))) throw new BadRequestException('Unsupported interface language');
    if (body.sidebar_modules !== undefined) {
      const text = string(body, 'sidebar_modules', '', 32768);
      if (text) {
        let parsed: unknown;
        try { parsed = JSON.parse(text); } catch { throw new BadRequestException('Invalid sidebar_modules JSON'); }
        const sections = object(parsed);
        for (const [section, options] of Object.entries(sections)) {
          if (!['chat', 'console', 'personal', 'admin'].includes(section)) throw new BadRequestException('Invalid sidebar section');
          if (Object.values(object(options)).some((value) => typeof value !== 'boolean')) throw new BadRequestException('Sidebar preferences must be booleans');
        }
      }
    }
    return this.database.transaction(async (client) => {
      const row = (await client.query('SELECT * FROM users WHERE id=$1 AND deleted_at IS NULL FOR UPDATE', [current.user.id])).rows[0];
      if (!row) throw new NotFoundException('User not found');
      let setting: Input = {};
      try { setting = object(JSON.parse(String(row.setting || '{}'))); } catch { throw new ConflictException('Stored user settings must be repaired before modification'); }
      for (const key of ['language', 'sidebar_modules']) if (body[key] !== undefined) setting[key] = body[key];
      const username = body.username === undefined ? String(row.username) : this.username(body);
      const displayName = string(body, 'display_name', String(row.display_name), 128);
      const updated = await client.query('UPDATE users SET username=$2,display_name=$3,setting=$4,updated_at=now() WHERE id=$1 AND deleted_at IS NULL RETURNING *', [current.user.id, username, displayName, JSON.stringify(setting)]);
      return this.auth.serializeUser(updated.rows[0]!);
    });
  }

  /**
   * 查询分页用户；所有过滤值参数化，排序使用固定列白名单。
   * @param req root 认证请求。
   * @param query HTTP 查询参数，包含分页和可选搜索过滤。
   * @returns 精确数量、分页信息与白名单用户数组。
   * @throws 未授权、分页错误或不支持的排序时拒绝请求。
   */
  async list(req: Request, query: Record<string, string>) {
    await this.auth.requireRoot(req);
    // page/page_size/offset 是验证后的分页边界。
    const { page, page_size, offset } = pagination(query);
    if (!Number.isSafeInteger(offset)) throw new BadRequestException('Invalid pagination offset');
    // orderColumn/orderDirection 来自固定值，不接受任意 SQL。
    const orderColumn = sortableColumns[query.sort_by ?? 'id'];
    const orderDirection = query.sort_order ?? 'desc';
    if (!orderColumn || !['asc', 'desc'].includes(orderDirection)) throw new BadRequestException('Unsupported user sort');
    // builder 使用真实实体查询；列名来自上方白名单，筛选值由 QueryBuilder 绑定。
    const builder = this.database.repository(UserEntity).createQueryBuilder('account');
    if (query.keyword) builder.andWhere('(account.username ILIKE :keyword OR account.display_name ILIKE :keyword OR account.email ILIKE :keyword)', { keyword: `%${query.keyword}%` });
    if (query.group) builder.andWhere('account.group_name=:group', { group: query.group });
    for (const field of ['role', 'status'] as const) {
      if (query[field]) builder.andWhere(`account.${field}=:${field}`, { [field]: id(query[field]) });
    }
    // direction 只允许 ASC/DESC；records/total 来自 Repository 的分页与计数查询。
    const direction = orderDirection === 'asc' ? 'ASC' : 'DESC';
    const [records, total] = await builder.orderBy(`account.${orderColumn}`, direction).addOrderBy('account.id', direction).skip(offset).take(page_size).getManyAndCount();
    if (!Number.isSafeInteger(total)) throw new Error('Unsafe user count');
    return { items: records.map((row) => this.present(row)), total, page, page_size };
  }

  /**
   * 读取指定用户资料。
   * @param req root 请求。
   * @param userId 已验证的正安全整数 ID。
   * @returns 用户白名单资料，不存在返回 404。
   */
  async get(req: Request, userId: number): Promise<UserRecord> {
    await this.auth.requireRoot(req);
    // row 通过实体 Repository 按主键读取，口令派生列默认不选入。
    const row = await this.database.repository(UserEntity).findOneBy({ id: userId });
    if (!row) throw new NotFoundException('User not found');
    return this.present(row);
  }

  /**
   * root 创建实际可登录普通用户；先插入零余额，再由Billing同事务按当前政策发放基额。
   * @param req root 请求；普通用户无权创建其它账户。
   * @param input 原始前端用户表单。
   * @returns 创建后白名单用户资料。
   * @throws 用户名重复 409，口令不合格 400，委派管理员 501，提权 400。
   */
  async create(req: Request, input: unknown): Promise<UserRecord> {
    // actor绑定当前root认证版本，密码派生/邮箱锁等待后仍须事务内重验。
    const actor = await this.auth.requireRoot(req);
    // body 为已确认的普通对象；role 仅允许普通用户创建。
    const body = object(input);
    this.supportedFields(body);
    const role = integer(body.role, 1, 1, 100);
    if (role === 10) unsupported('Creating delegated administrators is not supported');
    if (role !== 1) throw new BadRequestException('Only ordinary users may be created');
    if (body.quota !== undefined && body.quota !== 0) throw new BadRequestException('Use user/manage to assign quota after creation');
    // username/displayName/email/remark 均来自有长度限制的表单字段。
    const username = this.username(body);
    const displayName = string(body, 'display_name', username, 128);
    const email = normalizeEmail(string(body, 'email', '', 50));
    const remark = string(body, 'remark', '', 1024);
    // passwordHash 只从实际非空口令派生，不创建无法登录的空口令账户。
    const passwordHash = await this.auth.hashPassword(string(body, 'password', undefined, 512));
    try {
      return await this.database.transaction(async (client) => {
        // 固定顺序设置shared→邮箱→actor→新用户；不能持有actor后再等待管理员设置exclusive。
        await this.billing.readAccountCreationPolicy(client, this.secrets);
        await lockNormalizedEmail(client, email); const currentActor = await this.auth.assertSecurityActor(client, actor);
        if (Number(currentActor.role) !== 100) throw new ForbiddenException('Root permission required');
        // 保留已有重复用户名409优先级；同一表单同时重复邮箱时不改成邮箱业务错误。
        if ((await client.query('SELECT id FROM users WHERE username=$1 LIMIT 1', [username])).rows[0]) throw new ConflictException('Username already exists');
        await ensureEmailAvailable(client, email);
        // result先插入quota0，仅主键交给Billing；返回重新读取的真实入账后余额。
        const result = await client.query('INSERT INTO users(username,display_name,password_hash,email,remark,quota) VALUES($1,$2,$3,$4,$5,0) RETURNING id', [username, displayName, passwordHash, email, remark]);
        const userId = Number(result.rows[0]!.id);
        await this.billing.applyAccountCreationCredits({ creationId: randomUUID(), userId, entrypoint: 'admin_create', actorId: Number(currentActor.id) }, client, this.secrets);
        return this.present((await client.query('SELECT * FROM users WHERE id=$1', [userId])).rows[0]!);
      });
    } catch (error) {
      if (typeof error === 'object' && error && 'code' in error && error.code === '23505') throw new ConflictException('Username already exists');
      throw error;
    }
  }

  /**
   * 更新用户基本资料；修改密码必须单次 proof 且提交时撤销该用户所有会话。
   * @param req root 请求，密码修改还需要绑定 user_id 的授权头。
   * @param input 用户 ID 与可选资料字段。
   * @returns 更新完成后的用户白名单资料。
   * @throws 缺少 proof 403、角色/额度静默变更 400、未实现权限矩阵 501。
   */
  async update(req: Request, input: unknown): Promise<UserRecord> {
    let actor = await this.auth.requireRoot(req);
    // body/userId 对应实际更新目标，proof context 必须由此处构建。
    const body = object(input);
    const userId = integer(body.id, 0, 1);
    this.supportedFields(body, true);
    // passwordHash 为可选新口令派生值，空串兼容前端“保持原口令”。
    let passwordHash: string | undefined;
    if (body.password !== undefined && body.password !== '') {
      passwordHash = await this.auth.hashPassword(string(body, 'password', undefined, 512));
      actor = await this.auth.consumeProof(req, 'admin.user.update', { user_id: userId });
    }
    // newEmail只在显式修改邮箱时规范化；省略时保留锁定目标的原值，不覆盖并发变更。
    const newEmail = body.email === undefined ? undefined : normalizeEmail(string(body, 'email', '', 50));
    try {
      return await this.database.transaction(async (client) => {
        // 所有邮箱写入先取得新邮箱锁，再锁actor/目标，不能形成user→email反序。
        if (newEmail !== undefined) await lockNormalizedEmail(client, newEmail);
        // 敏感proof消费后再次锁定actor，撤销/降权竞态不能重置他人凭证。
        const currentActor = await this.auth.assertSecurityActor(client, actor);
        if (Number(currentActor.role) !== 100) throw new ForbiddenException('Root permission required');
        // result/row 锁定用户，避免资料写入覆盖并发状态变更。
        const result = await client.query('SELECT * FROM users WHERE id=$1 AND deleted_at IS NULL FOR UPDATE', [userId]);
        const row = result.rows[0];
        if (!row) throw new NotFoundException('User not found');
        if (body.group !== undefined && body.group !== row.group_name) unsupported('Changing a user group is not implemented');
        if (body.role !== undefined && body.role !== Number(row.role)) throw new BadRequestException('Changing roles is not supported');
        if (body.quota !== undefined && body.quota !== Number(row.quota)) throw new BadRequestException('Use user/manage to adjust quota');
        // username/displayName/email/remark 在省略时沿用当前锁定记录。
        const username = this.username(body, String(row.username));
        const displayName = string(body, 'display_name', String(row.display_name), 128);
        const email = newEmail ?? String(row.email);
        if (newEmail !== undefined) await ensureEmailAvailable(client, email, userId);
        const remark = string(body, 'remark', String(row.remark), 1024);
        const updated = await client.query('UPDATE users SET username=$2,display_name=$3,email=$4,remark=$5,password_hash=COALESCE($6,password_hash),auth_version=auth_version+CASE WHEN $6::text IS NULL THEN 0 ELSE 1 END,updated_at=now() WHERE id=$1 RETURNING *', [userId, username, displayName, email, remark, passwordHash ?? null]);
        if (passwordHash) await client.query('UPDATE auth_sessions SET revoked=true WHERE user_id=$1', [userId]);
        return this.present(updated.rows[0]!);
      });
    } catch (error) {
      if (typeof error === 'object' && error && 'code' in error && error.code === '23505') throw new ConflictException('Username already exists');
      throw error;
    }
  }

  /**
   * 人工分配额度或启停普通账户；不实现财务账户硬删除/角色委派。
   * @param req quota允许Admin>=10；启停仍Root并要求精确绑定动作的proof。
   * @param input 目标 ID、action 和额度调整参数。
   * @param requestId 服务器新建的Go trace，不作为资金幂等键。
   * @returns 启停返回用户资料；quota按Go成功无data，钱包允许安全整数范围内债务。
   * @throws 认证401/403；quota业务错误由Controller转换Go200失败信封，其它动作保留既有错误。
   */
  async manage(req: Request, input: unknown, requestId?:string): Promise<UserRecord|undefined> {
    // quota分支按Go AdminAuth>=10；其它管理仍保留既有Root/proof合同。
    if(input && typeof input==='object' && !Array.isArray(input) && (input as Input).action==='add_quota'){
      const actor=await this.auth.requireUser(req);
      if(actor.user.role<10)throw new ForbiddenException('Administrator permission required');
      const body=input as Input;
      await this.billing.adjustUserWallet({operationId:randomUUID(),userId:body.id as number,actorId:actor.user.id,mode:body.mode as 'add'|'subtract'|'override',value:(body.value===undefined||body.value===null?0:body.value) as number,requestId,authMethod:actor.credentialKind??'session',admissionActor:{username:actor.user.username,role:actor.user.role},authorize:async client=>{await this.auth.assertSecurityActor(client,actor);}});
      // 已提交成功不再依赖额外查询；用户详情由独立GET读取，不将投影故障误报资金失败。
      return undefined;
    }
    // auth 用于禁止禁用当前管理员自己的账户。
    let auth = await this.auth.requireRoot(req);
    const body = object(input);
    const userId = integer(body.id, 0, 1);
    const action = string(body, 'action');
    if (!['add_quota', 'enable', 'disable'].includes(action)) unsupported('Role changes and account deletion are not supported');
    if (action === 'disable' && userId === auth.user.id) throw new ForbiddenException('Cannot disable the current root account');
    if (action !== 'add_quota') auth = await this.auth.consumeProof(req, 'admin.user.manage', { user_id: userId, action });
    return this.database.transaction(async (client) => {
      // proof消费后在资金/状态事务内重验actor，撤销或降权不能穿过已完成的入口认证。
      const actor = await this.auth.assertSecurityActor(client, auth);
      if (Number(actor.role) !== 100) throw new ForbiddenException('Root permission required');
      // result/row 是行锁保护的当前余额和状态，所有额度算术在此事务内执行。
      const result = await client.query('SELECT * FROM users WHERE id=$1 AND deleted_at IS NULL FOR UPDATE', [userId]);
      const row = result.rows[0];
      if (!row) throw new NotFoundException('User not found');
      if (action !== 'add_quota') {
        if (Number(row.role) === 100) throw new ForbiddenException('Cannot change root account status');
        const updated = await client.query('UPDATE users SET status=$2,auth_version=auth_version+CASE WHEN status<>$2::integer THEN 1 ELSE 0 END,updated_at=now() WHERE id=$1 RETURNING *', [userId, action === 'enable' ? 1 : 2]);
        if (action === 'disable') await client.query('UPDATE auth_sessions SET revoked=true WHERE user_id=$1', [userId]);
        return this.present(updated.rows[0]!);
      }
      throw new BadRequestException('Invalid management action');
    });
  }

  /**
   * 明确拒绝硬删除，保留所有账务关联数据。
   * @param req 必须先确认 root，避免向匿名请求暴露管理能力。
   * @throws 已授权 root 返回 501，其它身份返回 401/403。
   */
  async remove(req: Request): Promise<never> {
    await this.auth.requireRoot(req);
    return unsupported('Hard deletion of financial user accounts is not supported; disable the account instead');
  }

  /**
   * 提供已实现的唯一分组。
   * @param req root 请求。
   * @returns 原Go GroupRatio配置中的具体组名数组。
   */
  async groups(req: Request): Promise<string[]> { await this.auth.requireRoot(req); return Object.keys(resolveGroupPolicy(await readGoOptions(this.database, this.secrets), '').ratios).sort(); }

  /**
   * 返回当前实际角色目录，不伪造委派权限矩阵。
   * @param req root 请求。
   * @returns 无可编辑资源、root 超级用户和普通用户基线。
   */
  async catalog(req: Request) {
    await this.auth.requireRoot(req);
    return { resources: [], roles: [{ key: 'root', name: 'Root', built_in: true, superuser: true, grants: {} }, { key: 'user', name: 'User', built_in: true, superuser: false, grants: {} }] };
  }
}
