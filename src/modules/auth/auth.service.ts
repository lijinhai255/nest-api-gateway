import { BadRequestException, ConflictException, ForbiddenException, HttpException, Injectable, UnauthorizedException } from '@nestjs/common';
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { Request, Response } from 'express';
import type { SqlTransaction } from '../../infrastructure/database/database.types.js';
import { DatabaseService } from '../../infrastructure/database/database.service.js';
import type { AuthBundle, AuthContext, GatewayUser } from './auth.types.js';

/** accessLifetime 是访问凭证有效期，单位秒。 */
const accessLifetime = 600;
/** sessionLifetime 是登录会话最长有效期，单位秒。 */
const sessionLifetime = 30 * 24 * 60 * 60;
/** supportedScopes 只枚举当前业务实际消费的 proof 范围。 */
const supportedScopes = new Set(['channel.key.read', 'admin.user.create', 'admin.user.update', 'admin.user.delete', 'admin.user.manage']);

/**
 * 生成用于存储或比较的 SHA-256 摘要，不返回输入明文。
 * @param secret 随机高熵凭证或节流键。
 * @returns 小写十六进制摘要。
 */
function digest(secret: string): string { return createHash('sha256').update(secret).digest('hex'); }

/**
 * 按稳定键序列化 proof context，拒绝多余字段和异常数字。
 * @param scope 已声明的 proof 范围。
 * @param input 从 HTTP 请求得到的 context；没有上下文时视为空对象。
 * @returns 规范化 JSON，用于签发/消费时精确匹配。
 * @throws 不支持范围、缺少必需字段或存在额外字段时返回 400。
 */
function canonicalContext(scope: string, input: unknown): string {
  if (!supportedScopes.has(scope)) throw new BadRequestException('Unsupported verification scope');
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('Verification context is required');
  // context 仅允许下面逐一列出的 JSON 字段，避免模糊匹配和原型字段混淆。
  const context = input as Record<string, unknown>;
  // fields 按固定业务结构选择，最终统一按名称排序。
  const fields = scope === 'channel.key.read' ? ['channel_id'] : scope === 'admin.user.create' ? ['role'] : scope === 'admin.user.manage' ? ['action', 'user_id'] : ['user_id'];
  if (Object.keys(context).sort().join(',') !== [...fields].sort().join(',')) throw new BadRequestException('Invalid verification context');
  // field 按当前 scope 必需字段逐一执行类型/枚举检查。
  for (const field of fields) {
    if (field === 'action') {
      if (!['disable', 'enable', 'promote', 'demote'].includes(String(context[field]))) throw new BadRequestException('Invalid user action');
    } else if (!Number.isSafeInteger(context[field]) || Number(context[field]) <= 0) throw new BadRequestException('Invalid verification context');
  }
  if (scope === 'admin.user.create' && context.role !== 10) throw new BadRequestException('Only administrator creation requires this proof');
  return JSON.stringify(Object.fromEntries(fields.sort().map((field) => [field, context[field]])));
}

/** 认证服务：负责密码、服务器会话、单次敏感操作 proof；不接受 API Key 作为管理端身份。 */
@Injectable()
export class AuthService {
  /** publicOrigin 是部署者配置的浏览器来源，不从 Host/X-Forwarded-* 推断。 */
  private readonly publicOrigin: string;
  /** secureCookies 在公开入口使用 HTTPS 时为 true。 */
  private readonly secureCookies: boolean;

  /**
   * 初始化认证配置。
   * @param database 已完成迁移的数据库服务。
   * @throws PUBLIC_ORIGIN 缺失或不是标准 HTTP(S) origin 时阻止启动。
   */
  constructor(private readonly database: DatabaseService) {
    // configuredOrigin 来自环境，仅允许一个精确浏览器来源。
    const configuredOrigin = process.env.PUBLIC_ORIGIN;
    if (!configuredOrigin) throw new Error('PUBLIC_ORIGIN is required');
    // parsedOrigin 只接受 origin，不允许带凭证、路径、query 或 fragment。
    const parsedOrigin = new URL(configuredOrigin);
    if (!['http:', 'https:'].includes(parsedOrigin.protocol) || configuredOrigin !== parsedOrigin.origin) throw new Error('PUBLIC_ORIGIN must be an HTTP(S) origin');
    this.publicOrigin = parsedOrigin.origin;
    this.secureCookies = parsedOrigin.protocol === 'https:';
  }

  /**
   * 把数据库记录转换成前端白名单资料，BIGINT 转换后必须仍然精确。
   * @param row users 表查询结果，可包含内部字段但不会被透传。
   * @returns 不含密码和凭证的用户资料。
   * @throws 任一整数字段超出 JS 安全范围时拒绝序列化。
   */
  serializeUser(row: Record<string, unknown>): GatewayUser {
    /**
     * 转换单个数据库整数，避免 pg BIGINT 字符串泄漏到 JSON。
     * @param field users 行的整数字段名称。
     * @returns 可安全传给前端的整数。
     * @throws 超出 JS 安全整数范围时抛出。
     */
    const integer = (field: string): number => {
      // value 是指定用户字段转换后的数值。
      const value = Number(row[field]);
      if (!Number.isSafeInteger(value)) throw new Error(`Unsafe database integer: ${field}`);
      return value;
    };
    return {
      id: integer('id'), username: String(row.username), display_name: String(row.display_name), role: integer('role'), status: integer('status'),
      quota: integer('quota'), used_quota: integer('used_quota'), request_count: integer('request_count'), group: String(row.group_name),
      email: String(row.email ?? ''), remark: String(row.remark ?? ''), has_password: true,
      permissions: { sidebar_settings: false, admin_permissions: Number(row.role) === 100 ? { channel: { read: true, operate: true, write: true, sensitive_write: true, secret_view: true }, audit: { read: true }, task_plugin: {} } : {} },
    };
  }

  /**
   * 用随机盐和 scrypt 派生口令，允许长 passphrase，不静默截断。
   * @param password 新设口令，15–128 个 Unicode 字符。
   * @returns 带算法和盐的存储字符串，绝不返回原口令。
   * @throws 长度不符合要求或派生失败时抛出。
   */
  async hashPassword(password: string): Promise<string> {
    if (typeof password !== 'string' || [...password].length < 15 || [...password].length > 128) throw new BadRequestException('Password must contain 15 to 128 characters');
    // salt 是每次设定口令生成的独立随机盐；key 是内存中的派生结果。
    const salt = randomBytes(16).toString('hex');
    const key = await this.derivePassword(password, salt);
    return `scrypt$131072$8$1$${salt}$${key.toString('hex')}`;
  }

  /**
   * 固定资源参数派生 scrypt，防止存储值操控成本。
   * @param password 用户输入原口令。
   * @param salt 数据库保存的随机盐。
   * @returns 64 字节派生值。
   */
  private derivePassword(password: string, salt: string): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      scrypt(password, salt, 64, { N: 131072, r: 8, p: 1, maxmem: 192 * 1024 * 1024 }, (error, key) => error ? reject(error) : resolve(key));
    });
  }

  /**
   * 恒定时间比较口令派生值；未知账户仍执行相同成本派生。
   * @param password 外部登录/验证输入。
   * @param stored 数据库派生值；不存在时使用固定假值执行同样工作。
   * @returns true 代表口令匹配，false 代表错误或未支持的存储格式。
   */
  private async passwordMatches(password: string, stored?: string): Promise<boolean> {
    // parts 是受支持格式字段；未知用户的 dummy 仍具有合法盐/摘要长度。
    const parts = (stored ?? `scrypt$131072$8$1$${'0'.repeat(32)}$${'0'.repeat(128)}`).split('$');
    if (parts.length !== 6 || parts.slice(0, 4).join('$') !== 'scrypt$131072$8$1' || !/^[a-f0-9]{32}$/.test(parts[4]!) || !/^[a-f0-9]{128}$/.test(parts[5]!)) return false;
    // actual 为本次派生，expected 为已存派生，长度一致后使用恒定时间比较。
    const actual = await this.derivePassword(password, parts[4]!);
    const expected = Buffer.from(parts[5]!, 'hex');
    return timingSafeEqual(actual, expected) && stored !== undefined;
  }

  /**
   * 限制每个 IP 和账户的认证尝试；计数原子存储，不依赖单进程内存。
   * @param req 当前请求，用直接 socket 地址而非转发头。
   * @param account 用户名/用户ID，仅保存其摘要。
   * @param purpose 区分登录与敏感操作验证桶。
   * @returns 两个桶均未超限时完成。
   * @throws 五分钟内账户超过 5 次或 IP 超过 30 次时返回 429。
   */
  private async throttle(req: Request, account: string, purpose: string): Promise<void> {
    // kind 区分 IP/账户；value 是来源标识；limit 是该维度五分钟计数上限。
    for (const [kind, value, limit] of [['ip', req.socket?.remoteAddress ?? 'unknown', 30], ['account', account.toLowerCase(), 5]] as const) {
      // bucket 不可逆地绑定用途、维度和来源；row 为原子递增后的尝试数。
      const bucket = digest(`${purpose}:${kind}:${value}`);
      const row = await this.database.query<{ attempts: number }>(`INSERT INTO auth_throttles(bucket,attempts) VALUES($1,1)
        ON CONFLICT(bucket) DO UPDATE SET attempts=CASE WHEN auth_throttles.window_start < now()-interval '5 minutes' THEN 1 ELSE auth_throttles.attempts+1 END,
        window_start=CASE WHEN auth_throttles.window_start < now()-interval '5 minutes' THEN now() ELSE auth_throttles.window_start END RETURNING attempts`, [bucket]);
      if (row.rows[0]!.attempts > limit) throw new HttpException('Too many authentication attempts', 429);
    }
  }

  /**
   * 浏览器带 Origin 时精确比对部署配置；无 Origin 允许受控 CLI。
   * @param req 当前 Cookie 写入/消费请求。
   * @throws Origin 不匹配，包括字符串 null 时返回 403。
   */
  private checkOrigin(req: Request): void {
    if (req.headers.origin !== undefined && req.headers.origin !== this.publicOrigin) throw new ForbiddenException('Origin is not allowed');
  }

  /**
   * 查询初始化状态，无敏感信息。
   * @returns 前端 setup 状态，status/root_init 均反映 root 是否存在。
   */
  async setupStatus(): Promise<{ status: boolean; root_init: boolean; database_type: string }> {
    // result 只查询是否已有 root，不暴露任何用户记录。
    const result = await this.database.query('SELECT 1 FROM users WHERE role=100 LIMIT 1');
    return { status: result.rowCount === 1, root_init: result.rowCount === 1, database_type: 'postgres' };
  }

  /**
   * 仅在空库原子初始化 root；并发请求由数据库 advisory lock 串行化。
   * @param req 初始化请求，用于校验 Origin。
   * @param input 原始 setup JSON，禁止额外的权限或额度字段。
   * @returns 提交完成后的初始化状态。
   * @throws 输入无效返回 400，已初始化或非空数据库返回 409。
   */
  async setup(req: Request, input: Record<string, unknown>): Promise<unknown> {
    this.checkOrigin(req);
    // username/password 来自首次启动表单，仅允许明确的标量字段。
    const { username, password, confirmPassword } = input;
    if (typeof username !== 'string' || !/^[A-Za-z0-9_.@-]{3,64}$/.test(username) || typeof password !== 'string' || confirmPassword !== password) throw new BadRequestException('Invalid setup credentials');
    // passwordHash 在事务外计算，避免持有数据库锁等待高成本运算。
    const passwordHash = await this.hashPassword(password);
    await this.database.transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(739201002)');
      // existing 防止任意非空库被 setup 提权为 root。
      const existing = await client.query('SELECT 1 FROM users LIMIT 1');
      if (existing.rowCount) throw new ConflictException('Setup already completed');
      await client.query('INSERT INTO users(username,display_name,password_hash,role) VALUES($1,$1,$2,100)', [username, passwordHash]);
      await client.query('INSERT INTO gateway_settings(key,value) VALUES($1,$2::jsonb)', ['usage_mode', JSON.stringify({ SelfUseModeEnabled: input.SelfUseModeEnabled === true, DemoSiteEnabled: input.DemoSiteEnabled === true })]);
    });
    return this.setupStatus();
  }

  /**
   * 签发一个数据库会话；只能由成功登录或锁定旧会话后的刷新调用。
   * @param client 当前原子事务连接。
   * @param req 用于记录直接来源 IP 和用户代理的请求。
   * @param row 已认证 users 行。
   * @param expiresAt 可选原会话绝对过期时间；刷新不得无限延期。
   * @returns 严格前端 bundle 与仅用于 Cookie 的 refresh 明文。
   */
  private async issueSession(client: SqlTransaction, req: Request, row: Record<string, unknown>, expiresAt?: Date): Promise<{ bundle: AuthBundle; refresh: string }> {
    // access/refresh/sid 独立随机生成，数据库仅保存凭证摘要。
    const access = randomBytes(32).toString('base64url');
    const refresh = randomBytes(48).toString('base64url');
    const sid = randomBytes(24).toString('base64url');
    // now/accessExpires/expiry 均使用服务器时钟，前端时间统一为 Unix 秒。
    const now = Math.floor(Date.now() / 1000);
    const expiry = expiresAt ?? new Date((now + sessionLifetime) * 1000);
    const accessExpires = Math.min(now + accessLifetime, Math.floor(expiry.getTime() / 1000));
    // ip/userAgent 不相信任意 X-Forwarded-*；userAgent 限制长度以控制存储。
    const ip = req.socket?.remoteAddress ?? '';
    const userAgent = String(req.headers['user-agent'] ?? '').slice(0, 512);
    await client.query('INSERT INTO auth_sessions(id,user_id,access_hash,refresh_hash,access_expires_at,expires_at,ip,user_agent) VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [sid, row.id, digest(access), digest(refresh), new Date(accessExpires * 1000), expiry, ip, userAgent]);
    return { refresh, bundle: { access_token: access, token_type: 'Bearer', access_expires_at: accessExpires, user: this.serializeUser(row), session: { sid, current: true, login_method: 'password', ip, user_agent: userAgent, created_at: now, last_active_at: now, expires_at: Math.floor(expiry.getTime() / 1000) } } };
  }

  /**
   * 写入 refresh Cookie 和只读提示 Cookie；不把 refresh 放入 JSON。
   * @param response Express HTTP 响应。
   * @param refresh 随机刷新凭证。
   * @param expiresAt 会话绝对到期 Unix 秒。
   */
  private writeCookies(response: Response, refresh: string, expiresAt: number): void {
    // maxAge 以毫秒传给 Express，与原会话剩余时间一致。
    const maxAge = Math.max(0, expiresAt * 1000 - Date.now());
    response.cookie('new_api_refresh', refresh, { httpOnly: true, secure: this.secureCookies, sameSite: 'strict', path: '/api/user/auth', maxAge });
    response.cookie('new_api_has_session', '1', { httpOnly: false, secure: this.secureCookies, sameSite: 'strict', path: '/', maxAge });
    response.setHeader('Cache-Control', 'no-store');
  }

  /**
   * 校验用户名口令并创建会话，错误使用相同 HTTP 状态/文案。
   * @param req 当前登录请求。
   * @param response 用于设置安全 Cookie 的响应。
   * @param input 用户提交的用户名和明文口令。
   * @returns 登录 bundle，不包含 refresh 或密码派生值。
   * @throws 输入无效 400，错误凭证/禁用账户 401，过多尝试 429。
   */
  async login(req: Request, response: Response, input: Record<string, unknown>): Promise<AuthBundle> {
    this.checkOrigin(req);
    if (typeof input.username !== 'string' || input.username.length > 64 || typeof input.password !== 'string' || [...input.password].length > 128) throw new BadRequestException('Invalid login request');
    await this.throttle(req, input.username, 'login');
    // result/row 为用户名精确查询结果，尚不代表认证成功。
    const result = await this.database.query('SELECT * FROM users WHERE username=$1', [input.username]);
    const row = result.rows[0];
    // matched 是恒定成本口令校验结果，仍需要同时检查账户启用状态。
    const matched = await this.passwordMatches(input.password, row?.password_hash as string | undefined);
    if (!matched || !row || Number(row.status) !== 1) throw new UnauthorizedException('Invalid username or password');
    await this.database.query('DELETE FROM auth_throttles WHERE bucket=$1', [digest(`login:account:${input.username.toLowerCase()}`)]);
    // issued 在数据库提交成功后才用于设置 Cookie。
    const issued = await this.database.transaction((client) => this.issueSession(client, req, row));
    this.writeCookies(response, issued.refresh, issued.bundle.session.expires_at);
    return issued.bundle;
  }

  /**
   * 解析当前 Cookie 中唯一刷新凭证，不依赖 cookie-parser。
   * @param req 原始 HTTP 请求。
   * @returns 合法随机凭证；缺失、重复或格式不合法时返回 undefined。
   */
  private refreshCookie(req: Request): string | undefined {
    // matches 只接受本服务签发的 base64url 长度，重复 Cookie 拒绝解析。
    const matches = (req.headers.cookie ?? '').split(';').map((part) => part.trim()).filter((part) => part.startsWith('new_api_refresh='));
    if (matches.length !== 1) return undefined;
    // value 是唯一 Cookie 中的原始 token，格式不匹配时不参与数据库查询。
    const value = matches[0]!.slice('new_api_refresh='.length);
    return /^[A-Za-z0-9_-]{64}$/.test(value) ? value : undefined;
  }

  /**
   * 在事务内锁定旧凭证、核对 sid、失效旧会话并创建新会话。
   * @param req 带 refresh Cookie 和可选 X-Auth-Session 的请求。
   * @param response 写新 Cookie 的响应。
   * @returns 新登录 bundle；旧 access/refresh/proof 立即不能再使用。
   * @throws Origin 错误 403，Cookie 无效/重放 401，sid 不匹配 409。
   */
  async refresh(req: Request, response: Response): Promise<AuthBundle> {
    this.checkOrigin(req);
    // refresh 是 Cookie 明文，只用于摘要查询和本次轮换，不写日志。
    const refresh = this.refreshCookie(req);
    if (!refresh) throw new UnauthorizedException('Authentication required');
    // issued 仅在撤销旧会话和创建新会话都提交后返回。
    const issued = await this.database.transaction(async (client) => {
      // result 使用行锁保证同一 refresh 仅能成功轮换一次。
      const result = await client.query('SELECT u.*,s.id AS session_id,s.expires_at FROM auth_sessions s JOIN users u ON u.id=s.user_id WHERE s.refresh_hash=$1 AND NOT s.revoked AND s.expires_at>now() AND u.status=1 FOR UPDATE OF s', [digest(refresh)]);
      const row = result.rows[0];
      if (!row) throw new UnauthorizedException('Authentication required');
      if (req.headers['x-auth-session'] !== undefined && req.headers['x-auth-session'] !== row.session_id) throw new ConflictException({ success: false, code: 'AUTH_SESSION_MISMATCH', message: 'Authentication session changed' });
      await client.query('UPDATE auth_sessions SET revoked=true WHERE id=$1', [row.session_id]);
      return this.issueSession(client, req, row, row.expires_at as Date);
    });
    this.writeCookies(response, issued.refresh, issued.bundle.session.expires_at);
    return issued.bundle;
  }

  /**
   * 注销 Cookie 对应会话；已匿名时幂等成功。
   * @param req 当前刷新 Cookie 与可选会话 sid。
   * @param response 清理 Cookie 的响应。
   * @returns 数据库失效已完成后返回。
   * @throws Origin 不匹配 403，匹配现有会话但 sid 错误时 409。
   */
  async logout(req: Request, response: Response): Promise<void> {
    this.checkOrigin(req);
    // refresh 缺失时仍清 Cookie，但不会使用无效输入查询其他会话。
    const refresh = this.refreshCookie(req);
    if (refresh) await this.database.transaction(async (client) => {
      // result/row 保存锁定的现有会话，避免注销与刷新并发重复使用。
      const result = await client.query('SELECT id FROM auth_sessions WHERE refresh_hash=$1 AND NOT revoked FOR UPDATE', [digest(refresh)]);
      const row = result.rows[0];
      if (row) {
        if (req.headers['x-auth-session'] !== undefined && req.headers['x-auth-session'] !== row.id) throw new ConflictException({ success: false, code: 'AUTH_SESSION_MISMATCH', message: 'Authentication session changed' });
        await client.query('UPDATE auth_sessions SET revoked=true WHERE id=$1', [row.id]);
      }
    });
    response.clearCookie('new_api_refresh', { httpOnly: true, secure: this.secureCookies, sameSite: 'strict', path: '/api/user/auth' });
    response.clearCookie('new_api_has_session', { secure: this.secureCookies, sameSite: 'strict', path: '/' });
    response.setHeader('Cache-Control', 'no-store');
  }

  /**
   * 校验管理端 Bearer，每次关联当前用户状态，禁用立即生效。
   * @param req 带 Authorization: Bearer 的请求。
   * @returns 当前用户和服务器会话 ID。
   * @throws 凭证缺失/格式错误/过期/失效/用户禁用时返回 401。
   */
  async requireUser(req: Request): Promise<AuthContext> {
    // authorization 只接受管理端签发的 32 字节 opaque token。
    const authorization = req.headers.authorization;
    if (!authorization || !/^Bearer [A-Za-z0-9_-]{43}$/.test(authorization)) throw new UnauthorizedException('Authentication required');
    // result/row 关联会话及最新用户状态，避免缓存权限导致禁用不生效。
    const result = await this.database.query('SELECT u.*,s.id AS session_id FROM auth_sessions s JOIN users u ON u.id=s.user_id WHERE s.access_hash=$1 AND NOT s.revoked AND s.access_expires_at>now() AND s.expires_at>now() AND u.status=1', [digest(authorization.slice(7))]);
    const row = result.rows[0];
    if (!row) throw new UnauthorizedException('Authentication required');
    return { user: this.serializeUser(row), sessionId: String(row.session_id) };
  }

  /**
   * 要求当前用户是 root；不会将 role=10 自动提升为超级管理员。
   * @param req 当前管理端请求。
   * @returns 已验证 root 用户与会话。
   * @throws 未登录 401，非 root 403。
   */
  async requireRoot(req: Request): Promise<AuthContext> {
    // context 是已经验证的用户身份，角色检查必须使用服务器记录。
    const context = await this.requireUser(req);
    if (context.user.role !== 100) throw new ForbiddenException('Root permission required');
    return context;
  }

  /**
   * 返回本地已实现的敏感操作验证方式，禁止声明未实现方法。
   * @param req 当前用户请求。
   * @param scope 前端请求的精确验证范围。
   * @returns 仅 password 可用；范围不可识别或用户无权时拒绝。
   */
  async verificationMethods(req: Request, scope: string): Promise<unknown> {
    if (!supportedScopes.has(scope)) throw new BadRequestException('Unsupported verification scope');
    await this.requireRoot(req);
    return { scope, methods: [{ method: 'password', available: true }], oauth_providers: [], password_encryption_enabled: false };
  }

  /**
   * 重新验证当前 root 口令并签发 120 秒单次 proof。
   * @param req 当前 Bearer 请求。
   * @param input 验证方法、scope、context 和口令。
   * @returns 不含口令的 proof token、到期时间与范围。
   * @throws 方法/上下文错误 400，越权 403，口令错误 401，节流 429。
   */
  async verify(req: Request, input: Record<string, unknown>): Promise<unknown> {
    // auth 来自服务器 Bearer 认证，不使用请求体中的用户或角色字段。
    const auth = await this.requireRoot(req);
    if (input.method !== 'password' || typeof input.scope !== 'string' || typeof input.password !== 'string' || [...input.password].length > 128) throw new BadRequestException('Unsupported verification request');
    // contextJSON 用同一规范序列化器保证签发与消费精确绑定。
    const contextJSON = canonicalContext(input.scope, input.context);
    await this.throttle(req, String(auth.user.id), 'verify');
    // result 仅在内存中读取当前账户口令派生值，绝不透传到响应。
    const result = await this.database.query('SELECT password_hash FROM users WHERE id=$1', [auth.user.id]);
    if (!await this.passwordMatches(input.password, result.rows[0]?.password_hash as string | undefined)) throw new UnauthorizedException('Verification failed');
    // proof 为高熵单次凭证，expiresAt 是两分钟有效期。
    const proof = randomBytes(32).toString('base64url');
    const expiresAt = Math.floor(Date.now() / 1000) + 120;
    await this.database.query('INSERT INTO auth_proofs(proof_hash,user_id,session_id,scope,context_json,expires_at) VALUES($1,$2,$3,$4,$5,$6)', [digest(proof), auth.user.id, auth.sessionId, input.scope, contextJSON, new Date(expiresAt * 1000)]);
    return { proof_token: proof, expires_at: expiresAt, method: 'password', scope: input.scope };
  }

  /**
   * 原子消费 X-Security-Proof，完整绑定用户/会话/范围/规范上下文。
   * @param req 业务请求，包含管理端 Bearer 和单次 proof header。
   * @param scope 业务服务代码指定的范围，不信任客户端 scope。
   * @param context 业务服务按实际操作目标构建的上下文。
   * @returns 已验证 root 身份；无效或重放 proof 不产生成功结果。
   * @throws 未登录 401，权限或 proof 不匹配/过期/重放 403，上下文错误 400。
   */
  async consumeProof(req: Request, scope: string, context?: Record<string, unknown>): Promise<AuthContext> {
    // auth 来自服务器 Bearer 认证，不使用请求体中的用户或角色字段。
    const auth = await this.requireRoot(req);
    // contextJSON 用同一规范序列化器保证签发与消费精确绑定。
    const contextJSON = canonicalContext(scope, context);
    // proof 来自业务请求的单次授权头，严格限制为本服务随机凭证格式。
    const proof = req.headers['x-security-proof'];
    if (typeof proof !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(proof)) throw new ForbiddenException('Security verification required');
    // result 是原子消费结果；只有一条有效匹配记录才允许继续业务操作。
    const result = await this.database.query('UPDATE auth_proofs SET consumed_at=now() WHERE proof_hash=$1 AND user_id=$2 AND session_id=$3 AND scope=$4 AND context_json=$5 AND expires_at>now() AND consumed_at IS NULL RETURNING proof_hash', [digest(proof), auth.user.id, auth.sessionId, scope, contextJSON]);
    if (result.rowCount !== 1) throw new ForbiddenException('Security verification required');
    return auth;
  }
}
