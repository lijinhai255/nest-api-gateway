import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { Request } from 'express';
import { DatabaseService } from '../../infrastructure/database/database.service.js';
import { SecretsService, keyHash } from '../../common/secrets.service.js';
import { readGoOptions } from '../../infrastructure/settings/go-options.js';
import { resolveGroupPolicy } from '../../infrastructure/settings/group-policy.js';
import type { SqlTransaction } from '../../infrastructure/database/database.types.js';
import { AuthorizationService } from '../authorization/authorization.service.js';
import { decideUserAction } from '../authorization/user-role.policy.js';
import type { PermissionUpdate, UserAdminAction, UserActionInput, UserFacts, UserPermissionWritePlan } from '../authorization/authorization.types.js';
import { permissionCatalog, authorizationRoles } from '../authorization/permission.catalog.js';
import { administratorAccountPreferencesJSON, ordinaryAccountPreferencesJSON } from '../../common/account-preferences.js';
import { allocateAccountAffiliateCode } from '../../common/account-affiliate.js';
import { parseAdminUserForm, parseAdminUserQuery, parseGoUsername, UserAdministrationError } from './user-admin.input.js';
import { AuthService } from '../auth/auth.service.js';
import { integer, object, string, unsupported, type Input } from '../../common/input.js';
import type { AuthContext, GatewayUser } from '../auth/auth.types.js';
import { BillingService } from '../billing/billing.service.js';
import { recordUserManagementAudit, userManagementActor } from './user-admin.audit.js';
import { AuditWriterService, auditRequestFacts } from '../audit-storage/audit-writer.service.js';
import { randomUUID } from 'node:crypto';
import {AccountLifecycleService} from '../account-lifecycle/account-lifecycle.service.js';
import {AccountLifecycleBusinessError,preflightAccountDeletion} from '../account-lifecycle/account-lifecycle.policy.js';
import {assertManagedUserState,decideUserManage,parseUserManage,projectManagedUser} from './user-manage.protocol.js';

/** UserRecord 是管理用户页白名单，不暴露登录提示或权限内部结构。 */
type UserRecord = Pick<GatewayUser, 'id' | 'username' | 'display_name' | 'role' | 'status' | 'quota' | 'used_quota' | 'request_count' | 'group' | 'aff_count' | 'aff_quota' | 'aff_history_quota' | 'email' | 'github_id' | 'setting'> & { /** Go omitempty：空备注不进入管理JSON。 */ remark?: string } & Record<string, unknown>;
/** sortableColumns为服务端固定表达式；Go created_at是整数秒，Nest微秒不能破坏同秒id-desc次序。 */
const sortableColumns: Record<string, string> = { id: 'id', username: 'username', quota: 'quota', group: 'group_name', created_at: 'floor(extract(epoch FROM created_at))', last_login_at: 'last_login_at' };

/** Go Admin普通用户管理与人工额度调整；敏感委派/角色/删除保留独立门控。 */
@Injectable()
export class UsersService {
  /**
   * 注入认证与持久化服务。
   * @param database 共享 PostgreSQL 服务，事务保证额度调整原子性。
   * @param auth 管理端认证、口令派生与单次 proof 服务。
   * @param secrets 解密Go分组设置，不向用户响应输出密文或主密钥。
   * @param billing 账户创建同一事务发放初始额度的唯一资金入口。
   * @param authorization 纯角色合同、实时矩阵及同池shared/exclusive策略锁，无凭证写入。
   * @param audit Root只依DB的提交后Go Writer，不把Reader引入认证依赖。
   * @param lifecycle 独立同池生命周期内核，不引入Auth/Users依赖或持有HTTP请求。
   */
  constructor(private readonly database: DatabaseService, private readonly auth: AuthService, private readonly secrets: SecretsService, private readonly billing: BillingService, private readonly authorization: AuthorizationService, private readonly audit:AuditWriterService,private readonly lifecycle:AccountLifecycleService) {}

  /**
   * 序列化列表资料，仅保留现有前端 User 契约允许的字段。
   * @param row 原始 users 数据库行。
   * @returns 无密码/凭证/会话数据的管理端用户资料。
   */
  private present(row: Record<string, unknown>): UserRecord {
    // 当前用户序列化器继续过滤setting通知秘密；管理字段另按Go白名单补齐，不透传整行。
    const user = this.auth.serializeUser(row);
    // remark是管理员字段，仅从当前行显式投影；绝不把self DTO新增字段自动带入管理JSON。
    const remark = String(row.remark ?? '');
    /** @param field 当前白名单整数。 @returns 安全整数，否则拒绝伪造精度。 */
    const number = (field: string): number => { const value = Number(row[field] ?? 0); if (!Number.isSafeInteger(value)) throw new Error('Unsafe user metadata'); return value; };
    // createdAt为Go秒时间；DeletedAt保留来源大写字段和null/非null语义。
    const createdAt = new Date(row.created_at as string | Date).getTime();
    if (!Number.isFinite(createdAt)) throw new Error('Invalid user creation time');
    return { id: user.id, username: user.username, display_name: user.display_name, role: user.role, status: user.status, quota: user.quota, used_quota: user.used_quota, request_count: user.request_count, group: user.group, aff_count: user.aff_count, aff_quota: user.aff_quota, aff_history_quota: user.aff_history_quota, email: user.email, github_id: user.github_id, setting: user.setting, ...(remark ? { remark } : {}), password: '', original_password: '', verification_code: '', DeletedAt: row.deleted_at ?? null,
      created_at: Math.floor(createdAt / 1000), last_login_at: number('last_login_at'), aff_code: String(row.aff_code ?? ''), inviter_id: number('inviter_id'),
      discord_id: String(row.discord_id ?? ''), oidc_id: String(row.oidc_id ?? ''), wechat_id: String(row.wechat_id ?? ''), telegram_id: String(row.telegram_id ?? ''), linux_do_id: String(row.linux_do_id ?? ''), stripe_customer: String(row.stripe_customer ?? '') };
  }

  /** @param req 当前真实管理凭证。 @returns 有效Admin/Root身份；角色不能由body提供。 */
  private async requireAdmin(req: Request): Promise<AuthContext> {
    return this.auth.requireUser(req,10);
  }
  /** @param role 锁内当前角色。 @returns 仍满足Go AdminAuth min10，否则返回带Auth稳定码的403。 */
  private assertAdmin(role:number):void{if(role<10)throw new ForbiddenException({success:false,message:'Unauthorized, insufficient privileges',code:'AUTH_INSUFFICIENT_PRIVILEGE'});}
  /**
   * Go权限副作用发生在资料写入同Tx末尾；不得用纯策略早拒绝替代已消费proof的来源顺序。
   * @param client 宿主先持exclusive策略锁的同池事务。
   * @param role 当前锁内操作者角色，不取请求role。
   * @param targetId 真实创建/更新ID。
   * @param targetRole 当前锁定目标角色，普通用户永不因规则行变成管理员。
   * @param matrix nil省略时Root清普通目标known规则；显式{}不全清，resource:null清对应override。
   * @returns 发生规则写时返回不可变终态计划供宿主最后复核，无规则写为undefined；非Root显式矩阵整Tx回滚但proof不恢复。
   */
  private async applyPermissions(client:SqlTransaction,role:number,targetId:number,targetRole:number,matrix:PermissionUpdate|undefined):Promise<UserPermissionWritePlan|undefined>{
    if(matrix===undefined)return role===100&&targetRole<10?this.authorization.clearUserPermissions(client,targetId):undefined;
    if(role!==100)throw new UserAdministrationError('only root can update admin permissions',false);
    return targetRole<10?this.authorization.clearUserPermissions(client,targetId):this.authorization.replaceUserPermissions(client,targetId,matrix);
  }
  /** @param row 锁定数据库行。 @returns 纯合同只读事实，不包含密码或任何令牌。 */
  private facts(row: Record<string, unknown>): UserFacts {
    return { id: Number(row.id), role: Number(row.role), status: Number(row.status), deletedAt: row.deleted_at == null ? null : String(row.deleted_at), authVersion: Number(row.auth_version) };
  }
  /** @param actor 当前库身份。 @param target 当前目标或创建时省略。 @param action 固定操作。 @param input 角色/敏感输入事实。 @returns 仅层级通过；proof与副作用仍由宿主执行。 */
  private assertAction(actor: Record<string, unknown>, target: Record<string, unknown> | undefined, action: UserAdminAction, input: UserActionInput = {}): void {
    // decision只消费服务器当前行事实，不从客户端body读取actor身份。
    const decision = decideUserAction(this.facts(actor), target ? this.facts(target) : undefined, action, input);
    if (decision.allowed) return;
    // message保留Go稳定业务文案，绝不把SQL/凭证错误当HTTP200成功。
    const message = decision.reason === 'target_unavailable' ? 'record not found' : decision.reason === 'role_change_requires_manage' || decision.reason === 'invalid_role' ? 'Invalid parameters' : action === 'create' ? 'Cannot create users with permission level equal to or higher than yourself' : action === 'detail' ? 'No permission to access users of same or higher level' : 'No permission to update users of same or higher permission level';
    throw new UserAdministrationError(message, decision.reason !== 'target_unavailable');
  }
  /** @param client 同池活动事务。 @param ids actor/target真实ID。 @returns 按升序先锁所有用户，再由Auth锁会话/PAT，避免两管理员互改形成user反序。 */
  private async lockUsers(client: SqlTransaction, ids: number[]): Promise<Record<string, unknown>[]> {
    // ordered先去重再按数值升序，任何target/actor ID顺序都获得同一行锁顺序。
    const ordered = [...new Set(ids)].sort((left, right) => left - right);
    return (await client.query('SELECT * FROM users WHERE id=ANY($1::bigint[]) AND purged_at IS NULL ORDER BY id FOR UPDATE', [ordered])).rows;
  }

  /**
   * 读取并验证登录名，允许表单省略时保留原值。
   * @param body 创建/更新表单。
   * @param fallback 更新时原用户名；创建时省略则必填。
   * @returns 非空Go用户名，最多20 Unicode码点；本人错误仍沿原400合同。
   */
  private username(body: Input, fallback?: string): string {
    // 管理员已可创建Go短/Unicode名称，本人表单回传同名不能被旧ASCII规则拒绝。
    const value = body.username === undefined ? fallback : body.username;
    try { return parseGoUsername(value); }
    catch (error) { if (error instanceof UserAdministrationError) throw new BadRequestException('Invalid username'); throw error; }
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
      // Self也先policy、后user/credential；既不从深层投影补锁，也不允许旧浏览器在等待撤销后写资料。
      await this.authorization.lockPolicy(client,'shared');
      await this.lockUsers(client,[current.user.id]);
      const row=await this.auth.assertSecurityActor(client,current);
      let setting: Input = {};
      try { setting = object(JSON.parse(String(row.setting || '{}'))); } catch { throw new ConflictException('Stored user settings must be repaired before modification'); }
      for (const key of ['language', 'sidebar_modules']) if (body[key] !== undefined) setting[key] = body[key];
      const username = body.username === undefined ? String(row.username) : this.username(body);
      const displayName = string(body, 'display_name', String(row.display_name), 128);
      const updated = await client.query('UPDATE users SET username=$2,display_name=$3,setting=$4,updated_at=now() WHERE id=$1 AND deleted_at IS NULL RETURNING *', [current.user.id, username, displayName, JSON.stringify(setting)]);
      // actual核对真实终态，self资料写不能被触发器伪装成改余额/角色/凭证成功。
      const actual=(await client.query('SELECT * FROM users WHERE id=$1',[current.user.id])).rows[0],protectedFields=['password_hash','role','status','quota','used_quota','request_count','aff_count','aff_quota','aff_history_quota','group_name','auth_version','email','github_id','discord_id','oidc_id','wechat_id','telegram_id','linux_do_id','stripe_customer','aff_code','inviter_id'];
      if(updated.rowCount!==1||updated.rows.length!==1||!actual||actual.deleted_at||actual.username!==username||actual.display_name!==displayName||actual.setting!==JSON.stringify(setting)||protectedFields.some(field=>actual[field]!==row[field]))throw new Error('Self profile update was not applied');
      return this.auth.projectSelfUser(actual,client);
    });
  }

  /**
   * 查询分页用户；所有过滤值参数化，排序使用固定列白名单。
   * @param req 真实Admin/Root请求，事务内重验当前角色与凭证。
   * @param query HTTP查询参数，外部值只进入绑定参数。
   * @param search true才应用search过滤；普通list忽略keyword/group/role/status。
   * @returns 精确数量、分页信息与白名单用户数组。
   * @throws 认证失败401/403，无法安全表示的分页为Go业务失败；未知排序回id desc。
   */
  async list(req: Request, query: Record<string, string>, search = false) {
    const identity = await this.requireAdmin(req), parsed = parseAdminUserQuery(query, search);
    return this.database.transaction(async (client) => {
      await this.authorization.lockPolicy(client, 'shared');
      await this.lockUsers(client, [identity.user.id]);
      const actor = await this.auth.assertSecurityActor(client, identity);
      this.assertAdmin(Number(actor.role));
      // clauses与params逐项绑定外部值，列/排序只来自固定映射；普通list不接受search过滤。
      const clauses: string[] = ['purged_at IS NULL'], params: unknown[] = [];
      /** @param value 过滤参数。 @returns 本查询唯一占位符，不拼接外部SQL。 */
      const bind = (value: unknown) => { params.push(value); return '$' + params.length; };
      if (search) {
        const pattern = bind('%' + parsed.keyword + '%');
        clauses.push('(' + (parsed.keywordId === undefined ? '' : 'id=' + bind(parsed.keywordId) + ' OR ') + `username LIKE ${pattern} OR display_name LIKE ${pattern} OR email LIKE ${pattern})`);
        if (parsed.group) clauses.push('group_name=' + bind(parsed.group));
        if (parsed.role !== undefined) clauses.push('role=' + bind(parsed.role));
        if (parsed.status !== undefined) clauses.push(parsed.status === -1 ? 'deleted_at IS NOT NULL' : 'deleted_at IS NULL AND status=' + bind(parsed.status));
      }
      const where = clauses.length ? ' WHERE ' + clauses.join(' AND ') : '';
      const total = Number((await client.query('SELECT count(*) AS total FROM users' + where, params)).rows[0]!.total);
      if (!Number.isSafeInteger(total)) throw new Error('Unsafe user count');
      const column = sortableColumns[parsed.sortColumn]!;
      const records = await client.query('SELECT * FROM users' + where + ` ORDER BY ${column} ${parsed.sortDirection}` + (column === 'id' ? '' : ',id DESC') + ` LIMIT ${bind(parsed.pageSize)} OFFSET ${bind(parsed.offset)}`, params);
      return { items: records.rows.map(row => this.present(row)), total, page: parsed.page, page_size: parsed.pageSize };
    });
  }

  /** @param req 有效Admin凭证。 @param userId 路径ID。 @returns Go层级允许的非软删用户和只读有效矩阵；委派写在独立敏感入口处理。 */
  async get(req: Request, userId: number | string): Promise<UserRecord> {
    const identity = await this.requireAdmin(req);
    // 先认证再解析路径，匿名/普通用户不能用坏ID绕过Go AdminAuth入口错误。
    const targetId = typeof userId === 'number' || /^[-+]?\d+$/u.test(userId) ? Number(userId) : NaN;
    if (!Number.isSafeInteger(targetId) || targetId < 1) throw new UserAdministrationError('Invalid parameters', false);
    return this.database.transaction(async client => {
      await this.authorization.lockPolicy(client, 'shared');
      const users = await this.lockUsers(client, [identity.user.id, targetId]);
      const actor = await this.auth.assertSecurityActor(client, identity), row = users.find(user => Number(user.id) === targetId);
      this.assertAdmin(Number(actor.role));
      this.assertAction(actor, row, 'detail');
      return { ...this.present(row!), admin_permissions: await this.authorization.capabilities(targetId, Number(row!.role), client) };
    });
  }

  /**
   * Go cleanUser普通创建：客户端group/财务/绑定丢弃，role0明确归一为1；初始资金仅Billing。
   * @param req Admin/Root真实请求；创建Admin10必须精确role proof；Root100仍受严格低级创建门。
   * @param input 原JSON，先同步固定字段，再派生口令。
   * @returns 真实创建资料只供内部调用；Controller严格返回Go无data成功信封。
   */
  async create(req: Request, input: unknown): Promise<UserRecord> {
    let identity = await this.requireAdmin(req);
    const form = parseAdminUserForm(input, 'create');
    this.assertAction({ id: identity.user.id, role: identity.user.role, status: 1, deleted_at: null, auth_version: identity.authVersion }, undefined, 'create', { requestedRole: form.role });
    // audit事实来自第一次入场；proof重验不改变当时显示名称、角色或请求元数据。
    const auditActor = userManagementActor(identity), auditRequest = auditRequestFacts(req, '/api/user/');
    let proofHash: string | undefined;
    if (form.role >= 10) {
      identity = await this.auth.consumeProof(req, 'admin.user.create', { role: form.role });
      proofHash = keyHash(String(req.headers['x-security-proof']));
    }
    // 只初始化本入口新账号；role0归一1，管理员10使用真实Go双层JSON，不提供Root工厂。
    const role = form.role === 0 ? 1 : form.role, initialSetting = role === 10 ? administratorAccountPreferencesJSON() : ordinaryAccountPreferencesJSON();
    const passwordHash = await this.auth.hashPassword(form.password);
    try {
      const created = await this.database.transaction(async client => {
        // GO→exclusive策略→空邮箱→邀请码分配→actor→session/PAT；规则写不可在user锁之后升级shared。
        await this.billing.readAccountCreationPolicy(client, this.secrets);
        await this.authorization.lockPolicy(client, 'exclusive');
        const affiliateCode = await allocateAccountAffiliateCode(client);
        await this.lockUsers(client, [identity.user.id]);
        const actor = await this.auth.assertSecurityActor(client, identity);
        this.assertAdmin(Number(actor.role));
        await this.authorization.assertPermissions(client, {id:Number(actor.id),role:Number(actor.role)}, []);
        this.assertAction(actor, undefined, 'create', { requestedRole: form.role });
        if ((await client.query('SELECT id FROM users WHERE username=$1 AND purged_at IS NULL LIMIT 1', [form.username])).rows[0]) throw new UserAdministrationError('Username already exists', false);
        const inserted = await client.query("INSERT INTO users(username,display_name,password_hash,role,status,group_name,email,remark,quota,aff_code,setting)VALUES($1,$2,$3,$4,1,'default','','',0,$5,$6) RETURNING *", [form.username, form.displayName, passwordHash, role, affiliateCode, initialSetting]);
        const row = inserted.rows[0], userId = Number(row?.id);
        /** @param current 本事务真实行。 @returns 创建的身份/资金零值不被触发器改写。 */
        const validIdentity = (current: Record<string, unknown> | undefined): boolean => Boolean(current && Number.isSafeInteger(Number(current.id)) && Number(current.id) === userId && current.username === form.username && current.display_name === form.displayName && current.password_hash === passwordHash && Number(current.role) === role && Number(current.status) === 1 && current.group_name === 'default' && current.email === '' && current.remark === '' && current.aff_code === affiliateCode && current.setting === initialSetting && Number(current.auth_version) === 1 && !current.deleted_at && ['used_quota', 'request_count', 'aff_count', 'aff_quota', 'aff_history_quota', 'inviter_id'].every(field => Number(current[field]) === 0));
        if (inserted.rowCount !== 1 || inserted.rows.length !== 1 || userId < 1 || !validIdentity(row) || Number(row!.quota) !== 0) throw new Error('User creation was not applied');
        // 与Go一样先插入再处理显式矩阵；Admin错误整Tx回滚，不能提前绕过来源错误优先级。
        // permissionWrite保存规则写计划，创建奖励等剩余副作用之后还须同client核验。
        const permissionWrite=await this.applyPermissions(client, Number(actor.role), userId, role, form.adminPermissions);
        const receipt = await this.billing.applyAccountCreationCredits({ creationId: randomUUID(), userId, entrypoint: 'admin_create', actorId: Number(actor.id) }, client, this.secrets);
        const actual = (await client.query('SELECT * FROM users WHERE id=$1', [userId])).rows[0];
        if (!validIdentity(actual) || Number(actual!.quota) !== receipt.policy.quotaForNewUser) throw new Error('Created user identity was changed');
        if(permissionWrite)await this.authorization.assertUserPermissionsWritten(client,permissionWrite);
        return this.present(actual!);
      });
      await recordUserManagementAudit(this.database, { actor: auditActor, action: 'user.create', targetUserId: created.id, username: created.username, requestedRole: form.role, ...(proofHash ? {proofHash} : {}) }, {writer:this.audit,request:auditRequest});
      return created;
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === '23505') throw new UserAdministrationError('Username already exists', false);
      throw error;
    }
  }

  /**
   * 普通资料仅写Go EditWithTx map；缺省group清空，实际改组推进认证版本并撤销浏览器会话。
   * @param req 当前Admin/Root；密码与非null矩阵需精确proof；矩阵写仅Root且与资料同事务。
   * @param input Go User表单，所有财务/status/绑定/setting客户端字段只校验类型后忽略。
   * @returns 内部真实提交资料；Controller返回success/message，无data。
   */
  async update(req: Request, input: unknown): Promise<UserRecord> {
    let identity = await this.requireAdmin(req);
    const form = parseAdminUserForm(input, 'update'), auditActor = userManagementActor(identity), auditRequest = auditRequestFacts(req, '/api/user/');
    // 层级/角色检查先于proof；显式矩阵的Root条件必须留在Edit同Tx之后，不能用U0早拒绝替代消费。
    let passwordHash: string | undefined, proofHash: string | undefined;
    if (form.password || form.matrixPresent) {
      const target = (await this.database.query('SELECT * FROM users WHERE id=$1 AND deleted_at IS NULL', [form.userId])).rows[0];
      this.assertAction({ id: identity.user.id, role: identity.user.role, status: 1, deleted_at: null, auth_version: identity.authVersion }, target, 'profile_update', { requestedRole: form.role, passwordChanged: Boolean(form.password) });
      identity = await this.auth.consumeProof(req, 'admin.user.update', { user_id: form.userId });
      proofHash = keyHash(String(req.headers['x-security-proof']));
    }
    if (form.password) {
      // Go StructExceptPassword在proof前，真正长度校验在消费之后，失败仍不能复用该proof。
      if ([...form.password].length < 8 || [...form.password].length > 128) throw new UserAdministrationError('Password must contain between 8 and 128 characters.', false);
      passwordHash = await this.auth.hashPassword(form.password);
    }
    try {
      const changed = await this.database.transaction(async client => {
        await this.authorization.lockPolicy(client, 'exclusive');
        // 本入口不写email；按用户ID升序锁actor/target，然后Auth当前凭证，再写实体和规则。
        const users = await this.lockUsers(client, [identity.user.id, form.userId]);
        const actor = await this.auth.assertSecurityActor(client, identity), row = users.find(user => Number(user.id) === form.userId);
        this.assertAdmin(Number(actor.role));
        await this.authorization.assertPermissions(client, {id:Number(actor.id),role:Number(actor.role)}, []);
        this.assertAction(actor, row, 'profile_update', { requestedRole: form.role, passwordChanged: Boolean(passwordHash) });
        const version = Number(row!.auth_version) + (passwordHash || row!.group_name !== form.group ? 1 : 0);
        if (!Number.isSafeInteger(version)) throw new Error('Unsafe authentication version');
        const updated = await client.query('UPDATE users SET username=$2,display_name=$3,group_name=$4,remark=$5,password_hash=COALESCE($6,password_hash),auth_version=$7,updated_at=now() WHERE id=$1 AND deleted_at IS NULL RETURNING *', [form.userId, form.username, form.displayName, form.group, form.remark, passwordHash ?? null, version]);
        const returned = updated.rows[0];
        if (updated.rowCount !== 1 || updated.rows.length !== 1 || !returned) throw new Error('User profile update was not applied');
        // AFTER触发器另写行也不能用RETURNING旧候选伪造成功；资料写不得覆盖财务、绑定、设置。
        const actual = (await client.query('SELECT * FROM users WHERE id=$1', [form.userId])).rows[0];
        const protectedFields = ['role', 'status', 'email', 'github_id', 'discord_id', 'oidc_id', 'wechat_id', 'telegram_id', 'linux_do_id', 'stripe_customer', 'setting', 'quota', 'used_quota', 'request_count', 'aff_count', 'aff_quota', 'aff_history_quota', 'aff_code', 'inviter_id'];
        /** @param candidate 真实终态；每个事务内副作用后都须保持profile/凭证版本及旧保护字段。 @returns true表示这次资料写没有越界改变账户。 */
        const validProfile = (candidate:Record<string,unknown>|undefined):boolean => Boolean(candidate && candidate.username === form.username && candidate.display_name === form.displayName && candidate.group_name === form.group && candidate.remark === form.remark && candidate.password_hash === (passwordHash ?? row!.password_hash) && Number(candidate.auth_version) === version && !candidate.deleted_at && protectedFields.every(field => candidate[field] === row![field]));
        if (!validProfile(actual)) throw new Error('User profile identity was changed');
        // permissionWrite绑定本client和完整规则终态，不能只依赖每个resource当时的检查。
        const permissionWrite=await this.applyPermissions(client, Number(actor.role), form.userId, Number(actual.role), form.adminPermissions);
        // 权限矩阵本身不推进认证版本；密码/改组继续撤销浏览器，不删除保留PAT或API keys。
        if (version !== Number(row!.auth_version)) await client.query('UPDATE auth_sessions SET revoked=true WHERE user_id=$1', [form.userId]);
        // 规则/撤会话也可能有AFTER触发器：所有事务副作用后再次读取，而非复用UPDATE后的旧候选。
        const final = (await client.query('SELECT * FROM users WHERE id=$1', [form.userId])).rows[0];
        if (!validProfile(final)) throw new Error('User profile identity was changed');
        if(permissionWrite)await this.authorization.assertUserPermissionsWritten(client,permissionWrite);
        return { user: this.present(final!), previousUsername: String(row!.username) };
      });
      await recordUserManagementAudit(this.database, { actor: auditActor, action: 'user.update', targetUserId: form.userId, username: changed.previousUsername, passwordReset:Boolean(form.password),adminPermissionsUpdated:form.matrixPresent, ...(proofHash ? { proofHash } : {}) }, {writer:this.audit,request:auditRequest});
      return changed.user;
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === '23505') throw new UserAdministrationError('Username already exists', false);
      throw error;
    }
  }

  /**
   * 人工分配额度或按Go执行四个状态/角色动作；财务硬删除仍为独立能力。
   * @param req Admin>=10真实凭证；四动作需精确user_id/action单次proof，并在锁内重验当前身份。
   * @param input 目标 ID、action 和额度调整参数。
   * @param requestId 服务器新建的Go trace，不作为资金幂等键。
   * @returns 四动作返回Go零User结构；quota按Go成功无data，钱包允许安全整数范围内债务。
   * @throws 认证401/403；Go业务拒绝由Controller转换200 false；真实写入/终态不符500并回滚，proof仍已消费。
   */
  async manage(req: Request, input: unknown, requestId?:string): Promise<Record<string,unknown>|undefined> {
    // quota分支按Go AdminAuth>=10保持原资金合同；四动作在下方独立消费proof。
    if(input && typeof input==='object' && !Array.isArray(input) && (input as Input).action==='add_quota'){
      const actor=await this.requireAdmin(req);
      const body=input as Input;
      await this.billing.adjustUserWallet({operationId:randomUUID(),userId:body.id as number,actorId:actor.user.id,mode:body.mode as 'add'|'subtract'|'override',value:(body.value===undefined||body.value===null?0:body.value) as number,requestId,authMethod:actor.credentialKind??'session',admissionActor:{username:actor.user.username,role:actor.user.role},authorize:async client=>{await this.auth.assertSecurityActor(client,actor);}});
      // 已提交成功不再依赖额外查询；用户详情由独立GET读取，不将投影故障误报资金失败。
      return undefined;
    }
    // admission和form在proof前冻结，不能由后续等待或客户端role/status/财务字段偷换动作。
    let identity=await this.requireAdmin(req);
    if(input&&typeof input==='object'&&!Array.isArray(input)&&(input as Input).action==='delete'){
      await this.deleteAccount(req,input,'admin_manage');return undefined;
    }
    const form=parseUserManage(input),auditActor=userManagementActor(identity),auditRequest=auditRequestFacts(req,'/api/user/manage');
    // Go初读Unscoped；正ID查无行时仍保留role0占位并在proof后由scoped写报record-not-found。
    const initial=(await this.database.query('SELECT role FROM users WHERE id=$1 AND purged_at IS NULL',[form.userId])).rows[0];
    decideUserManage(identity.user.role,Number(initial?.role??0),form.action);
    identity=await this.auth.consumeProof(req,'admin.user.manage',{user_id:form.userId,action:form.action});
    // proofHash只供提交后查已消费method，不进入任何审计字段/返回值。
    const proofHash=keyHash(String(req.headers['x-security-proof']));
    // committed只在整个事务提交后提供零User响应与写前用户名，供安全postcommit审计使用。
    const committed=await this.database.transaction(async client=>{
      // demote会改规则，因此一开始取exclusive；禁止持user锁后再升级策略锁。
      await this.authorization.lockPolicy(client,'exclusive');
      // users是升序锁定的当前行；actor为同事务凭证复核结果；before/actorBefore保留目标和操作者完整原行。
      const users=await this.lockUsers(client,[identity.user.id,form.userId]),actor=await this.auth.assertSecurityActor(client,identity),before=users.find(user=>Number(user.id)===form.userId),actorBefore=users.find(user=>Number(user.id)===identity.user.id);
      this.assertAdmin(Number(actor.role));
      await this.authorization.assertPermissions(client,{id:Number(actor.id),role:Number(actor.role)},[]);
      if(!before||before.deleted_at)throw new UserAdministrationError('record not found',false);
      // change完全由锁内当前层级计算，preflight后的actor/target变化不能沿用旧结论。
      const change=decideUserManage(Number(actor.role),Number(before.role),form.action),role=change.role??Number(before.role),status=change.status??Number(before.status),changed=role!==Number(before.role)||status!==Number(before.status),version=Number(before.auth_version)+(changed?1:0);
      if(!Number.isSafeInteger(version))throw new Error('User authentication version cannot advance safely');
      // rulesSQL统一字段顺序且只绑定真实subject；会话/规则在目标DML之前固定，防UPDATE触发器先改保护事实。
      const rulesSQL='SELECT ptype,subject,resource,action,effect,legacy_scope,legacy_extra,source_ordinal FROM authorization_policy_rules WHERE subject=$1 ORDER BY id',subject=`user:${form.userId}`,beforeRules=(await client.query(rulesSQL,[subject])).rows,beforeSessions=(await client.query('SELECT * FROM auth_sessions WHERE user_id=$1 ORDER BY id FOR UPDATE',[form.userId])).rows;
      // updated必须证明目标实际一行写入；不以旧preflight或触发器抑制后的空RETURNING假成功。
      const updated=await client.query('UPDATE users SET role=$2,status=$3,auth_version=$4,updated_at=now() WHERE id=$1 AND deleted_at IS NULL RETURNING *',[form.userId,role,status,version]);
      if(updated.rowCount!==1||updated.rows.length!==1)throw new Error('User management update was not applied');
      assertManagedUserState(before,updated.rows[0],role,status,version);
      // permissionWrite绑定原client；末阶段复核不能只依赖clear当时的局部检查。
      const permissionWrite=form.action==='demote'?await this.authorization.clearUserPermissions(client,form.userId):undefined;
      // revoke仅真实认证变化或来源demote显式分支为true；同状态enable保留现有浏览器。
      const revoke=changed||form.action==='demote';
      if(revoke){const revoked=await client.query('UPDATE auth_sessions SET revoked=true WHERE user_id=$1 RETURNING id',[form.userId]);if(revoked.rowCount!==beforeSessions.length||revoked.rows.length!==beforeSessions.length)throw new Error('User sessions were not revoked');}
      // final完整用户行、原始规则多重集合及会话记录全部在最后一次业务DML后核对。
      const final=(await client.query('SELECT * FROM users WHERE id=$1',[form.userId])).rows[0],finalRules=(await client.query(rulesSQL,[subject])).rows,finalSessions=(await client.query('SELECT * FROM auth_sessions WHERE user_id=$1 ORDER BY id',[form.userId])).rows;
      assertManagedUserState(before,final,role,status,version);
      if(permissionWrite)await this.authorization.assertUserPermissionsWritten(client,permissionWrite);
      // known来自服务端目录；demote仅清known p规则，其余重复/legacy/source事实必须保持。
      const known=new Set(permissionCatalog().map(resource=>resource.resource)),expectedRules=form.action==='demote'?beforeRules.filter(rule=>rule.ptype!=='p'||!known.has(String(rule.resource))):beforeRules;
      /** @param rows 真实原始记录数组。 @returns 保留重复行、字段值与日期但忽略结果行顺序的比较文本；不向日志输出。 */
      const canonical=(rows:Record<string,unknown>[])=>JSON.stringify(rows.map(row=>JSON.stringify(row)).sort());
      if(canonical(finalRules)!==canonical(expectedRules)||canonical(finalSessions)!==canonical(beforeSessions.map(session=>revoke?{...session,revoked:true}:session)))throw new Error('User management side effects were not applied');
      // 目标副作用也不能改变操作者资料/凭证；Self Root enable仅允许本动作自己的updated_at差别。
      await this.auth.assertSecurityActor(client,identity);
      if(form.userId!==identity.user.id){const finalActor=(await client.query('SELECT * FROM users WHERE id=$1',[identity.user.id])).rows[0];if(!actorBefore||!finalActor||JSON.stringify(finalActor)!==JSON.stringify(actorBefore))throw new Error('User management actor was changed');}
      return{data:projectManagedUser(role,status),username:String(before.username)};
    });
    await recordUserManagementAudit(this.database,{actor:auditActor,action:'user.manage',targetUserId:form.userId,username:committed.username,manageAction:form.action,proofHash},{writer:this.audit,request:auditRequest});
    return committed.data;
  }

  /**
   * 共用Core纯preflight后消费精确delete proof，成功后记录原目标名及真实撤PAT数。
   * @param req Admin真实请求，scope/actor不从body提供。
   * @param input manage原JSON或hard路径id；本方法在认证后验证Go typed输入和安全正ID。
   * @param entry 固定宿主入口，不能由HTTP指定hard/soft组合。
   * @returns 真实生命周期已提交；不给公开响应返回任何tombstone或财务资料。
   * @throws Core业务错误由Controller映射Go200；凭证/proof/SQL异常保持真实401/403/500。
   */
  private async deleteAccount(req:Request,input:unknown,entry:'admin_manage'|'admin_delete'):Promise<void>{
    // admission固定入场审计身份；body仅同步读取允许字段，不能提交actor/余额覆盖。
    const admission=await this.requireAdmin(req),actor=userManagementActor(admission),request=auditRequestFacts(req,entry==='admin_manage'?'/api/user/manage':'/api/user/:id');
    let targetId:number;
    if(entry==='admin_manage'){
      const body=input as Record<string,unknown>;
      for(const field of ['id','value'])if(body[field]!==undefined&&body[field]!==null&&!Number.isSafeInteger(body[field]))throw new AccountLifecycleBusinessError('Invalid parameters');
      for(const field of ['action','mode'])if(body[field]!==undefined&&body[field]!==null&&typeof body[field]!=='string')throw new AccountLifecycleBusinessError('Invalid parameters');
      targetId=Number(body.id??0);
    }else targetId=typeof input==='number'?input:typeof input==='string'&&/^[-+]?\d+$/u.test(input)?Number(input):NaN;
    if(!Number.isSafeInteger(targetId)||targetId<1)throw new AccountLifecycleBusinessError('Invalid parameters');
    // row含soft供manage重复删除；hard必须Scoped；两入口都把purged按不存在处理。
    const row=(await this.database.query('SELECT id,username,role,deleted_at,purged_at FROM users WHERE id=$1 AND purged_at IS NULL'+(entry==='admin_delete'?' AND deleted_at IS NULL':''),[targetId])).rows[0];
    // targetUsername按Go handler在proof前的数据库初读冻结；Core较晚锁内名不覆盖来源审计时点。
    const targetUsername=String(row?.username??'');
    const preflight=preflightAccountDeletion(entry,{id:admission.user.id,role:admission.user.role},targetId,row?{id:Number(row.id),role:Number(row.role),deletedAt:row.deleted_at==null?null:String(row.deleted_at),purgedAt:row.purged_at==null?null:String(row.purged_at)}:undefined);
    const identity=await this.auth.consumeProof(req,preflight.scope,preflight.context),proofHash=keyHash(String(req.headers['x-security-proof']));
    const deleted=await this.lifecycle.execute({entry,targetId,identity},(client,frozen)=>this.auth.assertSecurityActor(client,frozen));
    await recordUserManagementAudit(this.database,{actor,action:entry==='admin_manage'?'user.manage':'user.delete',...(entry==='admin_manage'?{manageAction:'delete' as const}:{}),targetUserId:deleted.targetId,username:targetUsername,revokedAccessTokens:deleted.revokedAccessTokens,proofHash},{writer:this.audit,request});
  }

  /** @param req Admin真实身份与精确delete proof。 @param userId 外部路径ID。 @returns 释放live身份/凭证并保留私有财务父行，不返回空壳DTO。 */
  async remove(req:Request,userId:number|string):Promise<void>{await this.deleteAccount(req,userId,'admin_delete');}

  /**
   * 读取前端Users表格/表单需要的Go GroupRatio组名，不修改组策略。
   * @param req 有效Admin/Root；PAT仍需group:read。
   * @returns 原Go GroupRatio配置中的具体组名数组。
   */
  async groups(req: Request): Promise<string[]> { await this.requireAdmin(req); return Object.keys(resolveGroupPolicy(await readGoOptions(this.database, this.secrets), '').ratios).sort(); }

  /**
   * 返回Go固定资源/动作与Root/Admin角色目录。
   * @param req 当前Admin/Root请求；先角色10门，再PAT静态user:read，不需要proof。
   * @returns 三个资源的七项动作及Root超级用户/Admin基线，不包含任何用户私有规则。
   */
  async catalog(req: Request) {
    await this.requireAdmin(req);
    return { resources: permissionCatalog(), roles: authorizationRoles() };
  }
}
