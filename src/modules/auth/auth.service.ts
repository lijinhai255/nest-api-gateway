import {
    BadRequestException,
    ConflictException,
    ForbiddenException,
    Injectable,
    HttpException,
    NotImplementedException,
    Logger,
    NotFoundException,
    UnauthorizedException,
    type OnModuleInit,
} from "@nestjs/common";
import {assertAdminSecurityTarget,parseAdminSecurityTarget,parseAdminBindingProofContext,AdminUserSecurityBusinessError,AdminUserSecurityContextError} from "../security/admin-user-security.protocol.js";
import {planAdminSecurityWrite,assertAdminSecurityWritten,recordAdminSecurityLegacy,type AdminSecurityWriteKind,type AdminSecurityWritePlan} from "../security/admin-user-security.integrity.js";
import {GO_OPTIONS_LOCK} from "../../infrastructure/settings/go-options.js";
import { createHash, randomBytes } from "node:crypto";
import type { Request, Response } from "express";
import type { SqlTransaction } from "../../infrastructure/database/database.types.js";
import { DatabaseService } from "../../infrastructure/database/database.service.js";
import { readGoOptions } from "../../infrastructure/settings/go-options.js";
import { SecretsService } from "../../common/secrets.service.js";
import { assertMinimumRole, authenticatePersonalToken } from "../security/access-token-auth.js";
import { CriticalRateLimitService } from "../security/critical-rate-limit.service.js";
import { factorError, TwoFactorService } from "../security/two-factor.service.js";
import { normalizeScopeNames } from "../security/access-token-policy.js";
import type { AuthBundle, AuthContext, GatewayUser, SecurityActorIdentity } from "./auth.types.js";
import { verifyAccountPassword, hashGoAccountPassword } from "./account-password.js";
import { normalizeEmail } from "../recovery/recovery-policy.js";
import { BillingService } from "../billing/billing.service.js";
import { lockSetup, markSetup, persistSetupModes, readSetupStatus, repairSetupMarker, type SetupStatus } from "./setup-state.js";
import type { PrimaryLoginFacts } from "../oauth/oauth.types.js";
import { lockGithubSubjects, migrateGithubIdentity } from "../oauth/github-identity.store.js";
import { AccountMailService } from "../notifications/account-mail.service.js";
import { AuditWriterService, auditActorFacts, auditRequestFacts, type AuditRequestFacts } from "../audit-storage/audit-writer.service.js";
import { captureSecurityAudit, loginAuditEvent, securityAuditEvent, securityAuditFailure, type SecurityAuditFacts, type AuthAuditAction } from "./auth-audit.js";
import {AccountLifecycleService} from '../account-lifecycle/account-lifecycle.service.js';
import {AccountLifecycleBusinessError} from '../account-lifecycle/account-lifecycle.policy.js';
import { AuthorizationService } from "../authorization/authorization.service.js";

/** accessLifetime 是访问凭证有效期，单位秒。 */
const accessLifetime = 600;
/** 只记录兼容审计故障固定消息，不输出账户/凭证/driver原文。 */
const authAuditLogger=new Logger('AuthService');
/** sessionLifetime 是登录会话最长有效期，单位秒。 */
const sessionLifetime = 30 * 24 * 60 * 60;
/** supportedScopes 只枚举当前业务实际消费的 proof 范围。 */
const supportedScopes = new Set([
    "channel.key.read",
    "admin.user.create",
    "admin.user.update",
    "admin.user.delete",
    "admin.user.manage",
    "account.password.change",
    "account.password.set",
    "account.delete",
    "account.binding.bind",
    "access_token.generate",
    "access_token.update",
    "access_token.revoke",
    "2fa.setup",
    "2fa.disable",
    "2fa.backup_codes.regenerate",
    "admin.user.2fa.disable",
    "admin.user.binding.clear",
]);

/**
 * 生成用于存储或比较的 SHA-256 摘要，不返回输入明文。
 * @param secret 随机高熵凭证或节流键。
 * @returns 小写十六进制摘要。
 */
function digest(secret: string): string {
    return createHash("sha256").update(secret).digest("hex");
}

/**
 * 按稳定键序列化 proof context，拒绝多余字段和异常数字。
 * @param scope 已声明的 proof 范围。
 * @param input 从 HTTP 请求得到的 context；没有上下文时视为空对象。
 * @returns 规范化 JSON，用于签发/消费时精确匹配。
 * @throws 不支持范围、缺少必需字段或存在额外字段时返回 400。
 */
function canonicalContext(scope: string, input: unknown): string {
    if (!supportedScopes.has(scope)) throw new BadRequestException("Unsupported verification scope");
    if(scope==='admin.user.binding.clear'){
        try{
            // 内置type规范化与custom识别复用固定Go协议；proof可签不等于业务host存在。
            const parsed=parseAdminBindingProofContext(input);
            if(parsed.kind==='custom_unsupported')throw new NotImplementedException('Custom OAuth binding verification is not implemented');
            return JSON.stringify({binding_type:parsed.context.binding_type,user_id:parsed.context.user_id});
        }catch(error){if(error instanceof AdminUserSecurityContextError)throw new BadRequestException({code:'SECURITY_CONTEXT_INVALID',message:'The action details are invalid.'});throw error;}
    }
    input ??= {};
    if (typeof input !== "object" || Array.isArray(input)) throw new BadRequestException("Verification context is required");
    // context 仅允许下面逐一列出的 JSON 字段，避免模糊匹配和原型字段混淆。
    const context = input as Record<string, unknown>;
    // 长期令牌上下文只绑定已规范化的授权集合/期限/所有权目标。
    const fields =
        scope === "account.binding.bind" ? context.provider === "github" ? ["provider"] : ["email", "provider"] : scope === "access_token.generate"
            ? ["expires_at", "scopes"]
            : scope === "access_token.update"
              ? ["scopes", "token_id"]
              : scope === "access_token.revoke"
                ? context.legacy === true
                    ? ["legacy"]
                    : ["token_id"]
                : scope.startsWith("account.") || scope.startsWith("2fa.")
                  ? []
                  : scope === "channel.key.read"
                    ? ["channel_id"]
                    : scope === "admin.user.create"
                      ? ["role"]
                      : scope === "admin.user.manage"
                        ? ["action", "user_id"]
                        : ["user_id"];
    if (Object.keys(context).sort().join(",") !== [...fields].sort().join(","))
        throw new BadRequestException("Invalid verification context");
    for (const field of fields) {
        if (field === "provider") { if (!["email", "github"].includes(String(context[field]))) throw new BadRequestException("Unsupported binding provider"); }
        else if (field === "email") { context[field] = normalizeEmail(context[field]); if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/u.test(String(context[field]))) throw new BadRequestException("Invalid verification context"); }
        else if (field === "scopes") context[field] = normalizeScopeNames(context[field]);
        else if (field === "legacy") {
            if (context[field] !== true) throw new BadRequestException("Invalid verification context");
        } else if (field === "action") {
            if (!["disable", "enable", "promote", "demote"].includes(String(context[field])))
                throw new BadRequestException("Invalid user action");
        } else if (!Number.isSafeInteger(context[field]) || Number(context[field]) < (field === "expires_at" ? 0 : 1))
            throw new BadRequestException("Invalid verification context");
    }
    if (scope === "admin.user.create" && ![10, 100].includes(Number(context.role)))
        throw new BadRequestException("Only administrator creation requires this proof");
    return JSON.stringify(Object.fromEntries(fields.sort().map((field) => [field, context[field]])));
}

/** 认证服务：负责密码、服务器会话、单次敏感操作 proof；不接受 API Key 作为管理端身份。 */
@Injectable()
export class AuthService implements OnModuleInit {
    /** publicOrigin 是部署者配置的浏览器来源，不从 Host/X-Forwarded-* 推断。 */
    private readonly publicOrigin: string;
    /** secureCookies 在公开入口使用 HTTPS 时为 true。 */
    private readonly secureCookies: boolean;

    /**
     * 初始化认证配置。
     * @param database 已完成迁移的数据库服务。
     * @param factors 真实TOTP、恢复码与flow服务。
     * @param critical Go配置的IP/用户关键请求固定窗。
     * @param secrets 解密当前Go认证配置，不把选项明文发送给浏览器。
     * @param billing 首次Root固定资金的唯一写入口，不使用注册奖励宿主。
     * @param mail 共享唯一账号邮件服务，绑定/迁移提交后才发送通知。
     * @param authorization 无进程权限缓存的当前规则读取器，公开投影不取得策略锁。
     * @param audit 独立DB-only GoAudit writer；业务提交后await一次best-effort，不反向影响业务。
     * @param lifecycle 无Auth反向依赖的统一删除内核；只在proof后执行同池生命周期。
     * @throws PUBLIC_ORIGIN 缺失或不是标准 HTTP(S) origin 时阻止启动。
     */
    constructor(
        private readonly database: DatabaseService,
        private readonly factors: TwoFactorService,
        private readonly critical: CriticalRateLimitService,
        private readonly secrets: SecretsService,
        private readonly billing: BillingService,
        private readonly mail: AccountMailService,
        private readonly authorization: AuthorizationService,
        private readonly audit: AuditWriterService,
        private readonly lifecycle:AccountLifecycleService,
    ) {
        // configuredOrigin 来自环境，仅允许一个精确浏览器来源。
        const configuredOrigin = process.env.PUBLIC_ORIGIN;
        if (!configuredOrigin) throw new Error("PUBLIC_ORIGIN is required");
        // parsedOrigin 只接受 origin，不允许带凭证、路径、query 或 fragment。
        const parsedOrigin = new URL(configuredOrigin);
        if (!["http:", "https:"].includes(parsedOrigin.protocol) || configuredOrigin !== parsedOrigin.origin)
            throw new Error("PUBLIC_ORIGIN must be an HTTP(S) origin");
        this.publicOrigin = parsedOrigin.origin;
        this.secureCookies = parsedOrigin.protocol === "https:";
    }

    /**
     * 把数据库记录转换成前端白名单资料，BIGINT 转换后必须仍然精确。
     * @param row users 表查询结果，可包含内部字段但不会被透传。
     * @returns 不含密码、凭证和管理员备注的本人公开资料；管理字段必须在独立DTO显式投影。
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
        // setting 是来源偏好对象；删除外部通知凭证后才允许进入浏览器用户对象。
        let setting: Record<string, unknown> = {};
        try {
            const parsed: unknown = JSON.parse(String(row.setting || "{}"));
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
                setting = { ...(parsed as Record<string, unknown>) };
        } catch {
            /* 来源损坏设置不覆盖数据库，只返回空视图。 */
        }
        for (const secret of ["webhook_secret", "gotify_token", "webhook_url", "bark_url", "gotify_url"]) delete setting[secret];
        return {
            id: integer("id"),
            username: String(row.username),
            display_name: String(row.display_name),
            role: integer("role"),
            status: integer("status"),
            quota: integer("quota"),
            used_quota: integer("used_quota"),
            request_count: integer("request_count"),
            group: String(row.group_name),
            aff_count: integer("aff_count"),
            aff_quota: integer("aff_quota"),
            aff_history_quota: integer("aff_history_quota"),
            email: String(row.email ?? ""),
            github_id: String(row.github_id ?? ""),
            has_password: Boolean(row.password_hash),
            setting: JSON.stringify(setting),
            sidebar_modules: typeof setting.sidebar_modules === "string" ? setting.sidebar_modules : "",
            permissions: {
                sidebar_settings: Number(row.role) !== 100,
                admin_permissions: {},
            },
        };
    }

    /**
     * 读取当前有效权限后投影本人资料；只读视图不能作为业务写授权凭据。
     * @param row 服务器真实users行；只把同步白名单送给浏览器。
     * @param client 可选同池活动事务；省略时用唯一池读取，不在深层取得策略锁。
     * @returns 含完整安全布尔矩阵的本人DTO，每次调用重新读取当前规则。
     * @throws 规则读取/校验失败时抛错，宿主交易必须回滚，不得返回旧权限或新Cookie。
     */
    async projectSelfUser(row: Record<string, unknown>, client?: SqlTransaction): Promise<GatewayUser> {
        // user固定白名单与当前角色；matrix是此次读取时点视图，不替换PAT原grant。
        const user = this.serializeUser(row);
        const matrix = await this.authorization.capabilities(user.id, user.role, client);
        return { ...user, permissions: { ...user.permissions, admin_permissions: matrix } };
    }

    /**
     * 按 Go 新写策略派生 Argon2id，旧 scrypt 仅用于读取校验。
     * @param password 新设口令，8–128 个 Unicode 字符。
     * @returns 带算法和随机盐的派生值。
     * @throws 不符合策略时返回 400。
     */
    async hashPassword(password: string): Promise<string> {
        if (typeof password !== "string" || [...password].length < 8 || [...password].length > 128)
            throw new BadRequestException("Password must contain 8 to 128 characters");
        return hashGoAccountPassword(password);
    }

    /**
     * 验证来源 Argon2id/历史bcrypt或既有scrypt，不改变已保存密码。
     * @param password 原始登录输入。
     * @param stored 数据库派生值；缺失时执行原有 dummy 校验。
     * @returns 是否匹配受支持格式。
     */
    private passwordMatches(password: string, stored?: string): Promise<boolean> {
        return verifyAccountPassword(password, stored);
    }

    /** @param req 真实已认证请求；@param owner 省略仅IP桶，提供时还计入scope用户桶；@param scope 服务器固定用户范围。 */
    async limitCritical(req: Request, owner?: number, scope = "security-verification") {
        await this.critical.check(req, { userId: owner, scope });
    }

    /** @param req 已认证setup/enable请求；@param owner 可信用户主键；只计Go共享security-verification用户桶。 */
    async limitFactorEnrollment(req: Request, owner: number) {
        await this.critical.check(req, { ip: false, userId: owner, scope: "security-verification" });
    }

    /**
     * 浏览器带 Origin 时精确比对部署配置；无 Origin 允许受控 CLI。
     * @param req 当前 Cookie 写入/消费请求。
     * @throws Origin 不匹配，包括字符串 null 时返回 403。
     */
    checkOrigin(req: Request): void {
        if (req.headers.origin !== undefined && req.headers.origin !== this.publicOrigin)
            throw new ForbiddenException("Origin is not allowed");
    }

    /**
     * 对应Go启动CheckSetup；显式等数据库迁移完成，已有Root只补marker，不补款/改模式。
     * @returns 初始化状态检查完成；数据库/marker故障阻止启动，不假装初始化已完成。
     */
    async onModuleInit(): Promise<void> {
        await this.database.onModuleInit();
        await this.database.transaction(async (client) => { await lockSetup(client); await repairSetupMarker(client); });
    }

    /** @returns Go GetSetup形状；完成后root_init/database_type保持false/空串。 */
    setupStatus(): Promise<SetupStatus> { return readSetupStatus(this.database); }

    /**
     * 仅在空users库首次初始化Root，所有资金/加密模式/marker由同一事务提交。
     * @param req 初始化来源请求，必须通过当前Origin边界。
     * @param input Go表单标量；固定Root金额/角色不从客户端取得。
     * @returns Go成功data:null，不签发会话或默认Key。
     * @throws 输入400，已初始化/非空409；迟资金/模式/marker故障全部回滚。
     */
    async setup(req: Request, input: Record<string, unknown>): Promise<null> {
        this.checkOrigin(req);
        // 已有marker/用户在昂贵口令派生前快速关闭；锁内仍重新核对，不能据快照授权。
        const state = await this.setupStatus();
        if (state.status) throw new ConflictException("Setup already completed");
        if (state.root_init) {
            await this.database.transaction(async (client) => { await lockSetup(client); await repairSetupMarker(client); });
            throw new ConflictException("Setup already completed");
        }
        if ((await this.database.query("SELECT 1 FROM users LIMIT 1")).rowCount) throw new ConflictException("Setup already completed");
        // scalar来自原始首次表单；安全拒绝空白/控制名，仍保持Go的UTF8十二字节边界。
        const { username, password, confirmPassword } = input;
        const selfUse = input.SelfUseModeEnabled ?? false, demo = input.DemoSiteEnabled ?? false;
        if (typeof username !== "string" || !username.trim() || username !== username.trim() || /[\x00-\x1f\x7f]/u.test(username) || Buffer.byteLength(username, "utf8") > 12 || typeof password !== "string" || confirmPassword !== password || typeof selfUse !== "boolean" || typeof demo !== "boolean") throw new BadRequestException("Invalid setup credentials or modes");
        // passwordHash在事务外计算；创建时再取设置→setup锁重新检查空库。
        const passwordHash = await this.hashPassword(password);
        const created = await this.database.transaction(async (client) => {
            await lockSetup(client);
            if ((await readSetupStatus(client)).status) return false;
            if ((await client.query("SELECT 1 FROM users LIMIT 1")).rowCount) { await repairSetupMarker(client); return false; }
            const user = (await client.query("INSERT INTO users(username,display_name,password_hash,role,status,quota) VALUES($1,'Root User',$2,100,1,0) RETURNING id", [username, passwordHash])).rows[0]!;
            await this.billing.bootstrapRootCredits({ userId: Number(user.id) }, client);
            await persistSetupModes(client, this.secrets, { SelfUseModeEnabled: selfUse, DemoSiteEnabled: demo });
            await markSetup(client);
            return true;
        });
        // marker修复需要真实提交后才报冲突，不能在事务内throw撤销兼容修复。
        if (!created) throw new ConflictException("Setup already completed");
        return null;
    }

    /**
     * 签发一个数据库会话；只能由成功登录或锁定旧会话后的刷新调用。
     * @param client 当前原子事务连接。
     * @param req 用于记录直接来源 IP 和用户代理的请求。
     * @param row 已认证 users 行。
     * @param expiresAt 可选原会话绝对过期时间；刷新不得无限延期。
     * @param loginMethod 真实主认证方式，省略时保留原会话方法或默认password。
     * @returns 严格前端 bundle 与仅用于 Cookie 的 refresh 明文。
     */
    private async issueSession(
        client: SqlTransaction,
        req: Request,
        row: Record<string, unknown>,
        expiresAt?: Date,
        loginMethod = String(row.session_login_method ?? row.login_method ?? "password"),
    ): Promise<{ bundle: AuthBundle; refresh: string }> {
        // user先完成同事务权限投影，失败不能落新会话或向调用方交付Cookie。
        const user = await this.projectSelfUser(row, client);
        // access/refresh/sid 独立随机生成，数据库仅保存凭证摘要。
        const access = randomBytes(32).toString("base64url");
        const refresh = randomBytes(48).toString("base64url");
        const sid = randomBytes(24).toString("base64url");
        // now/accessExpires/expiry 均使用服务器时钟，前端时间统一为 Unix 秒。
        const now = Math.floor(Date.now() / 1000);
        const expiry = expiresAt ?? new Date((now + sessionLifetime) * 1000);
        const accessExpires = Math.min(now + accessLifetime, Math.floor(expiry.getTime() / 1000));
        // ip遵守入口的trust proxy策略而非手读XFF；userAgent限制长度以控制存储。
        const ip = req.ip ?? req.socket?.remoteAddress ?? "";
        const userAgent = String(req.headers["user-agent"] ?? "").slice(0, 512);
        await client.query(
            "INSERT INTO auth_sessions(id,user_id,access_hash,refresh_hash,access_expires_at,expires_at,ip,user_agent,user_auth_version,login_method) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
            [
                sid,
                row.id,
                digest(access),
                digest(refresh),
                new Date(accessExpires * 1000),
                expiry,
                ip,
                userAgent,
                row.auth_version,
                loginMethod,
            ],
        );
        return {
            refresh,
            bundle: {
                access_token: access,
                token_type: "Bearer",
                access_expires_at: accessExpires,
                user,
                session: {
                    sid,
                    current: true,
                    login_method: loginMethod,
                    ip,
                    user_agent: userAgent,
                    created_at: now,
                    last_active_at: now,
                    expires_at: Math.floor(expiry.getTime() / 1000),
                },
            },
        };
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
        response.cookie("new_api_refresh", refresh, {
            httpOnly: true,
            secure: this.secureCookies,
            sameSite: "strict",
            path: "/api/user/auth",
            maxAge,
        });
        response.cookie("new_api_has_session", "1", {
            httpOnly: false,
            secure: this.secureCookies,
            sameSite: "strict",
            path: "/",
            maxAge,
        });
        response.setHeader("Cache-Control", "no-store");
    }

    /**
     * 校验用户名口令并创建会话，错误使用相同 HTTP 状态/文案。
     * @param req 当前登录请求。
     * @param response 用于设置安全 Cookie 的响应。
     * @param input 用户提交的用户名和明文口令。
     * @returns 登录 bundle，不包含 refresh 或密码派生值。
     * @throws 输入无效 400，错误凭证/禁用账户 401，过多尝试 429。
     */
    async login(req: Request, response: Response, input: Record<string, unknown>) {
        // requestFacts在首次限流/数据库等待前冻结，不保留原始请求对象。
        const requestFacts = auditRequestFacts(req, "/api/user/login");
        this.checkOrigin(req);
        await this.critical.check(req);
        // options只来自当前加密Go选项；关闭口令登录时不继续读取密码或签发会话。
        const options = await readGoOptions(this.database, this.secrets);
        if ((options.PasswordLoginEnabled ?? "true") !== "true")
            factorError("PASSWORD_LOGIN_DISABLED", "Password login has been disabled by administrator");
        if (
            typeof input.username !== "string" ||
            input.username.length > 64 ||
            typeof input.password !== "string" ||
            [...input.password].length > 128
        )
            throw new BadRequestException("Invalid login request");
        // result/row 为用户名精确查询结果，尚不代表认证成功。
        const result = await this.database.query("SELECT * FROM users WHERE username=$1 AND deleted_at IS NULL", [
            input.username,
        ]);
        const row = result.rows[0];
        // matched 是恒定成本口令校验结果，仍需要同时检查账户启用状态。
        const matched = await this.passwordMatches(input.password, row?.password_hash as string | undefined);
        if (!matched || !row || Number(row.status) !== 1 || row.deleted_at)
            throw new UnauthorizedException("Invalid username or password");
        // issued 在数据库提交成功后才用于设置 Cookie。
        const issued = await this.database.transaction(async (client) => {
            // 密码校验后重新锁定同一认证版本；此期间改密不能用旧口令创建新flow/session。
            const current = (
                await client.query(
                    "SELECT * FROM users WHERE id=$1 AND auth_version=$2 AND status=1 AND deleted_at IS NULL FOR UPDATE",
                    [row.id, row.auth_version],
                )
            ).rows[0];
            if (!current) throw new UnauthorizedException("Invalid username or password");
            return this.completePrimaryLogin(client, req, current, { method: "password" }, requestFacts);
        });
        return this.writePrimaryLoginResponse(response, issued);
    }

    /**
     * 解析当前 Cookie 中唯一刷新凭证，不依赖 cookie-parser。
     * @param req 原始 HTTP 请求。
     * @returns 合法随机凭证；缺失、重复或格式不合法时返回 undefined。
     */
    private refreshCookie(req: Request): string | undefined {
        // matches 只接受本服务签发的 base64url 长度，重复 Cookie 拒绝解析。
        const matches = (req.headers.cookie ?? "")
            .split(";")
            .map((part) => part.trim())
            .filter((part) => part.startsWith("new_api_refresh="));
        if (matches.length !== 1) return undefined;
        // value 是唯一 Cookie 中的原始 token，格式不匹配时不参与数据库查询。
        const value = matches[0]!.slice("new_api_refresh=".length);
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
        if (!refresh) throw new UnauthorizedException("Authentication required");
        // preview只定位owner，不授予刷新；先锁当前user，再锁旧session，避免与删除user→session反序。
        const preview=(await this.database.query('SELECT user_id FROM auth_sessions WHERE refresh_hash=$1',[digest(refresh)])).rows[0];
        if(!preview)throw new UnauthorizedException("Authentication required");
        const issued=await this.database.transaction(async client=>{
            const user=(await client.query('SELECT * FROM users WHERE id=$1 AND status=1 AND deleted_at IS NULL FOR UPDATE',[preview.user_id])).rows[0];
            if(!user)throw new UnauthorizedException("Authentication required");
            const session=(await client.query('SELECT * FROM auth_sessions WHERE refresh_hash=$1 AND user_id=$2 AND NOT revoked AND expires_at>clock_timestamp() AND user_auth_version=$3 FOR UPDATE',[digest(refresh),user.id,user.auth_version])).rows[0];
            if(!session)throw new UnauthorizedException("Authentication required");
            // WHERE可能在行锁等待前求值，锁后实时时钟再验绝对期限；access过期仍可合法refresh。
            if((await client.query('SELECT 1 FROM auth_sessions WHERE id=$1 AND expires_at>clock_timestamp()',[session.id])).rowCount!==1)throw new UnauthorizedException("Authentication required");
            if(req.headers['x-auth-session']!==undefined&&req.headers['x-auth-session']!==session.id)throw new ConflictException({success:false,code:'AUTH_SESSION_MISMATCH',message:'Authentication session changed'});
            const revoked=await client.query('UPDATE auth_sessions SET revoked=true WHERE id=$1 RETURNING id',[session.id]);
            if(revoked.rowCount!==1)throw new Error('Refresh session was not revoked');
            return this.issueSession(client,req,{...user,session_login_method:session.login_method},session.expires_at as Date);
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
        if (refresh)
            await this.database.transaction(async (client) => {
                // result/row 保存锁定的现有会话，避免注销与刷新并发重复使用。
                const result = await client.query(
                    "SELECT id FROM auth_sessions WHERE refresh_hash=$1 AND NOT revoked FOR UPDATE",
                    [digest(refresh)],
                );
                const row = result.rows[0];
                if (row) {
                    if (req.headers["x-auth-session"] !== undefined && req.headers["x-auth-session"] !== row.id)
                        throw new ConflictException({
                            success: false,
                            code: "AUTH_SESSION_MISMATCH",
                            message: "Authentication session changed",
                        });
                    await client.query("UPDATE auth_sessions SET revoked=true WHERE id=$1", [row.id]);
                }
            });
        response.clearCookie("new_api_refresh", {
            httpOnly: true,
            secure: this.secureCookies,
            sameSite: "strict",
            path: "/api/user/auth",
        });
        response.clearCookie("new_api_has_session", { secure: this.secureCookies, sameSite: "strict", path: "/" });
        response.setHeader("Cache-Control", "no-store");
    }

    /**
     * 校验管理端 Bearer，每次关联当前用户状态，禁用立即生效。
     * @param req 带 Authorization: Bearer 的请求。
     * @param minRole 宿主代码角色下限，省略为普通用户1；非法内部配置抛错。
     * @returns 当前用户和服务器会话 ID。
     * @throws 凭证缺失/格式错误/过期/失效/用户禁用时返回 401。
     */
    async requireUser(req: Request, minRole = 1): Promise<AuthContext> {
        assertMinimumRole(minRole);
        // authorization 只接受管理端签发的 32 字节 opaque token。
        const authorization = req.headers.authorization;
        if (authorization?.startsWith("Bearer nap_"))
            return authenticatePersonalToken(this.database, req, (row) => this.projectSelfUser(row), minRole);
        if (!authorization || !/^Bearer [A-Za-z0-9_-]{43}$/.test(authorization))
            throw new UnauthorizedException("Authentication required");
        // result/row 关联会话及最新用户状态，避免缓存权限导致禁用不生效。
        const result = await this.database.query(
            "SELECT u.*,s.id AS session_id FROM auth_sessions s JOIN users u ON u.id=s.user_id WHERE s.access_hash=$1 AND NOT s.revoked AND s.access_expires_at>now() AND s.expires_at>now() AND u.status=1 AND u.deleted_at IS NULL AND s.user_auth_version=u.auth_version",
            [digest(authorization.slice(7))],
        );
        const row = result.rows[0];
        if (!row) throw new UnauthorizedException("Authentication required");
        if (Number(row.role) < minRole) throw new ForbiddenException({ code: "AUTH_INSUFFICIENT_PRIVILEGE", message: "Unauthorized, insufficient privileges" });
        return {
            user: await this.projectSelfUser(row),
            sessionId: String(row.session_id),
            credentialKind: "session",
            authVersion: Number(row.auth_version),
        };
    }

    /** @param req 真实请求；返回浏览器会话身份，PAT 无法管理会话或自身授权。 */
    async requireBrowserUser(req: Request): Promise<AuthContext> {
        const identity = await this.requireUser(req);
        if (identity.credentialKind === "access_token")
            throw new ForbiddenException({ code: "AUTH_SESSION_REQUIRED", message: "A dashboard login session is required" });
        return identity;
    }

    /**
     * 要求当前用户是 root；不会将 role=10 自动提升为超级管理员。
     * @param req 当前管理端请求。
     * @returns 已验证 root 用户与会话。
     * @throws 未登录 401，非 root 403。
     */
    async requireRoot(req: Request): Promise<AuthContext> {
        // context 是已经验证的用户身份，角色检查必须使用服务器记录。
        const context = await this.requireUser(req, 100);
        if (context.user.role !== 100) throw new ForbiddenException("Root permission required");
        return context;
    }

    /**
     * 返回本地已实现的敏感操作验证方式，禁止声明未实现方法。
     * @param req 当前用户请求。
     * @param scope 前端请求的精确验证范围。
     * @returns 实际password/2fa方式；强制factor范围无factor时为空，不因锁定降级。
     */
    async verificationMethods(req: Request, scope: string): Promise<unknown> {
        if (!supportedScopes.has(scope)) throw new BadRequestException("Unsupported verification scope");
        const identity = await this.proofIdentity(req, scope);
        return {
            scope,
            methods: (await this.factors.methods(identity.user.id, scope)).map(method=>method.method==='oauth'&&identity.credentialKind==='access_token'?{...method,available:false,reason:'OAuth verification requires a browser sign-in.'}:method),
            oauth_providers: identity.credentialKind === "access_token" ? [] : await this.factors.oauthProviders(identity.user.id),
            password_encryption_enabled: false,
        };
    }

    /**
     * 重新验证当前actor密码/TOTP并签发60秒单次proof。
     * @param req 当前 Bearer 请求。
     * @param input 验证方法、scope、context及password或code。
     * @returns 不含口令的 proof token、到期时间与范围。
     * @throws 方法/上下文错误 400，越权 403，口令错误 401，节流 429。
     */
    async verify(req: Request, input: Record<string, unknown>): Promise<unknown> {
        // auth 来自服务器 Bearer 认证，不使用请求体中的用户或角色字段。
        const requestFacts = auditRequestFacts(req, "/api/verify");
        const actor = await this.requireUser(req);
        // auditFacts是入场身份，后续proof/因素仍按原流程重验，不用审计事实授予权限。
        const auditFacts = {...captureSecurityAudit(req, actor, "/api/verify"), request: requestFacts};
        await this.critical.check(req, { userId: actor.user.id, scope: "security-verification" });
        const auth = await this.proofIdentity(req, String(input.scope));
        if (!["password", "2fa"].includes(String(input.method)) || typeof input.scope !== "string")
            throw new BadRequestException("Unsupported verification request");
        const contextJSON = canonicalContext(input.scope, input.context);
        const methods = await this.factors.methods(auth.user.id, input.scope);
        const method = methods.find((entry) => entry.method === input.method);
        if (!method) factorError("SECURITY_PROOF_METHOD_MISMATCH", "This verification method is not allowed for this action.");
        if (!method.available) factorError("SECURITY_VERIFICATION_LOCKED", "Two-factor authentication is temporarily locked.");
        if (input.method === "password") {
            if (typeof input.password !== "string" || [...input.password].length > 128)
                throw new BadRequestException("Invalid password");
            const result = await this.database.query("SELECT password_hash FROM users WHERE id=$1", [auth.user.id]);
            if (!(await this.passwordMatches(input.password, result.rows[0]?.password_hash as string | undefined)))
                throw new UnauthorizedException("Verification failed");
        } else {
            if (
                input.scope === "2fa.backup_codes.regenerate" &&
                (typeof input.code !== "string" || !/^\d{6}$/u.test(input.code.replaceAll(" ", "")))
            )
                factorError("SECURITY_VERIFICATION_FAILED", "Verification failed.");
            await this.factors.verifyCode(auth.user.id, input.code, input.scope !== "2fa.backup_codes.regenerate");
        }
        // proof 为高熵单次凭证，expiresAt 是一分钟有效期。
        const proof = randomBytes(32).toString("base64url");
        const expiresAt = Math.floor(Date.now() / 1000) + 60;
        await this.database.transaction(async client=>{
            // 不在因素验证期间持user锁；但最终INSERT必须在当前user/原credential重验之后。
            const current=await this.assertSecurityActor(client,auth);
            this.assertProofRole(Number(current.role),input.scope as string);
            const inserted=await client.query(
            "INSERT INTO auth_proofs(proof_hash,user_id,session_id,scope,context_json,expires_at,access_token_id,user_auth_version,method) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING proof_hash",
            [
                digest(proof),
                auth.user.id,
                auth.credentialKind === "access_token" ? null : auth.sessionId,
                input.scope,
                contextJSON,
                new Date(expiresAt * 1000),
                auth.accessTokenId ?? null,
                auth.authVersion,
                input.method,
            ],
        );
            if(inserted.rowCount!==1||inserted.rows.length!==1||inserted.rows[0]?.proof_hash!==digest(proof))throw new Error('Security proof was not persisted');
        });
        await this.recordSecurityAudit(auditFacts, "user.security_verify", {method: input.method, scope: input.scope});
        return { proof_token: proof, expires_at: expiresAt, method: input.method, scope: input.scope };
    }

    /**
     * 原子消费 X-Security-Proof，完整绑定用户/会话/范围/规范上下文。
     * @param req 业务请求，包含管理端 Bearer 和单次 proof header。
     * @param scope 业务服务代码指定的范围，不信任客户端 scope。
     * @param context 业务服务按实际操作目标构建的上下文。
     * @returns 当前操作允许的真实actor；无效或重放proof不产生成功结果。
     * @throws 未登录 401，权限或 proof 不匹配/过期/重放 403，上下文错误 400。
     */
    async consumeProof(req: Request, scope: string, context?: Record<string, unknown>): Promise<AuthContext> {
        // auth 来自服务器 Bearer 认证，不使用请求体中的用户或角色字段。
        const auth = await this.proofIdentity(req, scope);
        // contextJSON 用同一规范序列化器保证签发与消费精确绑定。
        const contextJSON = canonicalContext(scope, context);
        // proof 来自业务请求的单次授权头，严格限制为本服务随机凭证格式。
        const proof = req.headers["x-security-proof"];
        if (proof === undefined || proof === "")
            throw new ForbiddenException({ code: "SECURITY_PROOF_REQUIRED", message: "Additional verification required" });
        if (typeof proof !== "string" || !/^[A-Za-z0-9_-]{43}$/u.test(proof))
            throw new ForbiddenException({
                code: "SECURITY_PROOF_INVALID",
                message: "Security verification is no longer valid. Please verify again.",
            });
        // 先检查未消费记录和当前method策略，再原子UPDATE；拒绝锁定factor不能烧掉仍合法的proof。
        const record = (
            await this.database.query("SELECT *,expires_at>now() AS unexpired FROM auth_proofs WHERE proof_hash=$1", [
                digest(proof),
            ])
        ).rows[0];
        if (
            !record ||
            Number(record.user_id) !== auth.user.id ||
            record.session_id !== (auth.credentialKind === "access_token" ? null : auth.sessionId) ||
            (record.access_token_id === null ? null : Number(record.access_token_id)) !== (auth.accessTokenId ?? null) ||
            Number(record.user_auth_version) !== auth.authVersion
        )
            throw new ForbiddenException({
                code: "SECURITY_PROOF_INVALID",
                message: "Security verification is no longer valid. Please verify again.",
            });
        if (record.scope !== scope)
            throw new ForbiddenException({
                code: "SECURITY_PROOF_SCOPE_MISMATCH",
                message: "Verification does not match this action.",
            });
        if (record.context_json !== contextJSON)
            throw new ForbiddenException({
                code: "SECURITY_PROOF_CONTEXT_MISMATCH",
                message: "Verification does not match this action's details. Please verify again.",
            });
        if (!record.unexpired)
            throw new ForbiddenException({
                code: "SECURITY_PROOF_EXPIRED",
                message: "Security verification has expired. Please verify again.",
            });
        if (record.consumed_at)
            throw new ForbiddenException({
                code: "SECURITY_PROOF_CONSUMED",
                message: "This verification has already been used. Please verify again.",
            });
        const method = (await this.factors.methods(auth.user.id, scope)).find((entry) => entry.method === record.method);
        if (!method)
            throw new ForbiddenException({
                code: "SECURITY_PROOF_METHOD_MISMATCH",
                message: "This verification method is not allowed for this action.",
            });
        if (!method.available)
            throw new ForbiddenException({
                code: "SECURITY_METHOD_UNAVAILABLE",
                message: "This verification method is currently unavailable.",
            });
        // result只在actor/context/version/过期状态仍匹配时消费一次，竞态失败不能重复完成动作。
        const result = await this.database.query(
            "UPDATE auth_proofs SET consumed_at=now() WHERE proof_hash=$1 AND user_id=$2 AND session_id IS NOT DISTINCT FROM $3 AND scope=$4 AND context_json=$5 AND expires_at>now() AND consumed_at IS NULL AND access_token_id IS NOT DISTINCT FROM $6 AND user_auth_version=$7 RETURNING proof_hash",
            [
                digest(proof),
                auth.user.id,
                auth.credentialKind === "access_token" ? null : auth.sessionId,
                scope,
                contextJSON,
                auth.accessTokenId ?? null,
                auth.authVersion,
            ],
        );
        if (result.rowCount !== 1)
            throw new ForbiddenException({
                code: "SECURITY_PROOF_CONSUMED",
                message: "This verification has already been used. Please verify again.",
            });
        return {...auth, proofMethod: String(record.method)};
    }
    /**
     * 先确认身份，按Go区分Admin用户操作、Root渠道秘密及本人操作。
     * @param req 当前登录请求。
     * @param scope 服务器认可的精确动作范围。
     * @returns 通过proof前置要求的身份；目标/矩阵权限仍由业务宿主校验。
     */
    private async proofIdentity(req: Request, scope: string): Promise<AuthContext> {
        if (!supportedScopes.has(scope)) throw new BadRequestException("Unsupported verification scope");
        const identity = await this.requireUser(req);
        if (scope.startsWith("access_token.") && identity.credentialKind === "access_token")
            throw new ForbiddenException("A dashboard login session is required");
        if (identity.credentialKind === "access_token") {
            const required =
                scope.startsWith("account.") || scope.startsWith("2fa.")
                    ? "account_security:write"
                    : scope === "channel.key.read"
                      ? "channel:secret_view"
                      : "user:write";
            if (!identity.scopes?.includes(required)) throw new ForbiddenException("Access token scope is insufficient");
        }
        this.assertProofRole(identity.user.role,scope);
        return identity;
    }

    /** @param role 已由服务器验证的当前系统角色。 @param scope 原支持的精确proof范围。 @returns 原Go角色前置要求通过；不查矩阵或新增PAT动态scope。 */
    private assertProofRole(role:number,scope:string):void{
        if (
            !scope.startsWith("account.") &&
            !scope.startsWith("2fa.") &&
            !scope.startsWith("access_token.") &&
            (scope.startsWith("admin.user.") ? role < 10 : role !== 100)
        )
            throw new ForbiddenException("Root permission required");
        if (scope === "account.delete" && role === 100)
            factorError("SECURITY_ACTION_FORBIDDEN", "You do not have permission to perform this action.", 403);
    }

    /**
     * 返回活跃本人会话，字段按 Go LoginSessionView 序列化且不含凭证摘要。
     * @param req 当前管理会话。
     * @returns 最多 100 条活跃会话。
     */
    async listSessions(req: Request) {
        const identity = await this.requireBrowserUser(req);
        const rows = await this.database.query(
            "SELECT s.* FROM auth_sessions s JOIN users u ON u.id=s.user_id WHERE s.user_id=$1 AND NOT s.revoked AND s.expires_at>now() AND s.user_auth_version=u.auth_version ORDER BY s.last_active_at DESC LIMIT 100",
            [identity.user.id],
        );
        return rows.rows.map((row) => {
            const seconds = (value: unknown) =>
                Math.floor((value instanceof Date ? value.getTime() : Date.parse(String(value))) / 1000);
            return {
                sid: String(row.id),
                current: row.id === identity.sessionId,
                login_method: String(row.login_method),
                ip: String(row.ip),
                user_agent: String(row.user_agent),
                created_at: seconds(row.created_at),
                last_active_at: seconds(row.last_active_at),
                expires_at: seconds(row.expires_at),
            };
        });
    }

    /**
     * 撤销指定本人会话；仅 Cookie 真正属于该 sid 时清除，避免旧标签页退出新登录。
     * @param req 当前管理会话和可选刷新 Cookie。
     * @param response 用于按需清 Cookie。
     * @param sid 待撤销的非空会话标识。
     * @returns 撤销的 sid 与是否为当前 Bearer 的会话。
     */
    async revokeSession(req: Request, response: Response, sid: string) {
        const identity = await this.requireBrowserUser(req);
        if (typeof sid !== "string" || !sid.trim() || sid.length > 128) throw new BadRequestException("Session id is required");
        const row = await this.database.transaction(async (client) => {
            // user/原credential先行，随后session写及兼容审计FK不会与生命周期user→session形成环。
            await this.assertSecurityActor(client,identity);
            const revoked = await client.query(
                "UPDATE auth_sessions SET revoked=true WHERE id=$1 AND user_id=$2 AND NOT revoked RETURNING refresh_hash",
                [sid, identity.user.id],
            );
            if (!revoked.rows[0]) throw new NotFoundException({ code: "AUTH_SESSION_NOT_FOUND", message: "Session not found" });
            await client.query(
                "INSERT INTO security_audit_events(user_id,event_key,params_json) VALUES($1,'user.session_revoke',$2)",
                [identity.user.id, JSON.stringify({ sid })],
            );
            return revoked.rows[0];
        });
        const refresh = this.refreshCookie(req);
        if (refresh && digest(refresh) === row.refresh_hash) this.clearCookies(response);
        return { revoked_sid: sid, current: sid === identity.sessionId };
    }

    /** @param req 保留的本人会话；返回实际撤销其它活跃会话的数量。 */
    async revokeOtherSessions(req: Request) {
        const identity = await this.requireBrowserUser(req);
        return this.database.transaction(async (client) => {
            // 与指定sid撤销同序：先锁当前owner/原credential，再修改其它会话及其审计。
            await this.assertSecurityActor(client,identity);
            const result = await client.query(
                "UPDATE auth_sessions SET revoked=true WHERE user_id=$1 AND id<>$2 AND NOT revoked AND expires_at>now()",
                [identity.user.id, identity.sessionId],
            );
            await client.query(
                "INSERT INTO security_audit_events(user_id,event_key,params_json) VALUES($1,'user.sessions_revoke_others',$2)",
                [identity.user.id, JSON.stringify({ revoked_count: result.rowCount })],
            );
            return { revoked_count: result.rowCount };
        });
    }

    /** @param response 待清理的浏览器响应；不修改其它账号或会话。 */
    private clearCookies(response: Response): void {
        response.clearCookie("new_api_refresh", {
            httpOnly: true,
            secure: this.secureCookies,
            sameSite: "strict",
            path: "/api/user/auth",
        });
        response.clearCookie("new_api_has_session", { secure: this.secureCookies, sameSite: "strict", path: "/" });
        response.setHeader("Cache-Control", "no-store");
    }

    /**
     * 锁定并重验敏感操作 actor；取锁后再按DB实时时钟检查凭证，防止锁等待跨过到期。
     * @param client 当前事务；@param identity 入口已授权身份，可选已消费proof；本方法不消费proof。
     * @returns 当前用户及原浏览器过期时间/login_method（PAT 无此字段）；不创建用户或资金。
     * @throws 当前状态/认证版本/scope/凭证失效或锁等待后已到期时401，调用事务不得继续敏感副作用。
     */
    async assertSecurityActor(client: SqlTransaction, identity: SecurityActorIdentity) {
        // personalToken固定凭证类型；userId/credentialId为原用户及session/PAT主键，首次await前冻结供两次SQL一致使用。
        const personalToken = identity.credentialKind === "access_token";
        const userId = identity.user.id, credentialId = personalToken ? identity.accessTokenId : identity.sessionId;
        const row =
            personalToken
                ? (
                      await client.query(
                          "SELECT u.* FROM users u JOIN user_access_tokens t ON t.user_id=u.id WHERE u.id=$1 AND t.id=$2 AND (t.expires_at=0 OR t.expires_at>extract(epoch FROM clock_timestamp())) AND u.auth_version=$3 AND t.scopes=$4::jsonb AND u.status=1 AND u.deleted_at IS NULL FOR UPDATE OF u,t",
                          [userId, credentialId, identity.authVersion, JSON.stringify(identity.scopes)],
                      )
                  ).rows[0]
                : (
                      await client.query(
                          "SELECT u.*,s.expires_at AS session_expires_at,s.login_method AS session_login_method FROM users u JOIN auth_sessions s ON s.user_id=u.id WHERE u.id=$1 AND s.id=$2 AND NOT s.revoked AND s.access_expires_at>clock_timestamp() AND s.expires_at>clock_timestamp() AND u.status=1 AND u.deleted_at IS NULL AND s.user_auth_version=u.auth_version AND u.auth_version=$3 FOR UPDATE OF u,s",
                          [userId, credentialId, identity.authVersion],
                      )
                  ).rows[0];
        if (!row) throw new UnauthorizedException("Authentication required");
        // WHERE可能在FOR UPDATE真正获得行锁前已计算；即使tuple未改变，也不能把那次时钟视为锁后事实。
        // 第二条语句读取本事务已锁的同一credential，clock_timestamp不固定在BEGIN或前一语句开始时。
        const currentCredential = await client.query(
            personalToken
                ? "SELECT 1 FROM user_access_tokens WHERE user_id=$1 AND id=$2 AND (expires_at=0 OR expires_at>extract(epoch FROM clock_timestamp()))"
                : "SELECT 1 FROM auth_sessions WHERE user_id=$1 AND id=$2 AND access_expires_at>clock_timestamp() AND expires_at>clock_timestamp()",
            [userId, credentialId],
        );
        if (currentCredential.rowCount !== 1) throw new UnauthorizedException("Authentication required");
        return row;
    }

    /**
     * 在同一事务中锁actor、执行凭证变更、推进版本并轮换当前浏览器会话；PAT只返回操作数据。
     * @param req 当前真实请求；@param response Cookie出口；@param identity 已授权actor。
     * @param event 服务器固定审计事件；@param action 服务端factor事务回调；@param rotate false仅用于pending setup，不失效当前会话。
     * @returns 操作数据与按需签发的新AuthBundle，不把PAT变成浏览器凭证。
     */
    async mutateSecurity(
        req: Request,
        response: Response,
        identity: AuthContext,
        event: string,
        action: (client: SqlTransaction, user: Record<string, unknown>) => Promise<Record<string, unknown>>,
        rotate = true,
    ) {
        // 已实现factor动作与真实路由逐项绑定，不能把未知event写成成功。
        const routes: Record<string,string> = {"user.2fa_setup":"/api/user/2fa/setup","user.2fa_enable":"/api/user/2fa/enable","user.2fa_disable_self":"/api/user/2fa/disable","user.2fa_backup_codes":"/api/user/2fa/backup_codes"};
        const route = routes[event];
        if (!route) throw new Error("Unsupported factor audit action");
        const auditFacts = captureSecurityAudit(req, identity, route);
        const changed = await this.database.transaction(async (client) => {
            const user = await this.assertSecurityActor(client, identity);
            const output = await action(client, user);
            await client.query("INSERT INTO security_audit_events(user_id,event_key) VALUES($1,$2)", [identity.user.id, event]);
            if (!rotate) return { output };
            const updated = (
                await client.query("UPDATE users SET auth_version=auth_version+1,updated_at=now() WHERE id=$1 RETURNING *", [
                    identity.user.id,
                ])
            ).rows[0]!;
            await client.query("UPDATE auth_sessions SET revoked=true WHERE user_id=$1", [identity.user.id]);
            if (identity.credentialKind === "access_token") return { output };
            return { output, issued: await this.issueSession(client, req, updated, user.session_expires_at as Date,String(user.session_login_method??'password')) };
        });
        await this.recordSecurityAudit(auditFacts, event as AuthAuditAction);
        if (!changed.issued) return changed.output;
        this.writeCookies(response, changed.issued.refresh, changed.issued.bundle.session.expires_at);
        return { ...changed.issued.bundle, ...changed.output };
    }

    /**
     * 完成匿名五分钟登录flow的真实第二因子校验，原子消费flow后才签发会话。
     * @param req 来源与节流信息；@param response 新Cookie出口；@param input flow_token及2fa code。
     * @returns 完整登录AuthBundle；重放/过期/版本变化不会签发任何凭证。
     */
    async verifyLogin(req: Request, response: Response, input: Record<string, unknown>) {
        // 两个固定alias均由服务器选择，不把query/originalUrl持久化。
        const requestFacts = auditRequestFacts(req, req.path === "/api/user/login/2fa" ? "/api/user/login/2fa" : "/api/user/login/verify");
        this.checkOrigin(req);
        if (
            Object.keys(input).some((key) => !["flow_token", "method", "code"].includes(key)) ||
            (input.method !== undefined && input.method !== "2fa")
        )
            throw new BadRequestException("Invalid verification request");
        await this.critical.check(req);
        const user = await this.factors.loginIdentity(input.flow_token);
        // loginActor复制本次真实主认证用户，后续事务等待不改变入场角色/名称。
        const loginActor = auditActorFacts({user:{id:Number(user.id),username:String(user.username),role:Number(user.role)}});
        const facts = await this.factors.loginFacts(String(input.flow_token));
        await this.factors.verifyCode(Number(user.id), input.code);
        const issued = await this.database.transaction(async (client) => {
            if(facts.pendingGithubMigration)await lockGithubSubjects(client,[facts.pendingGithubMigration.legacyId,facts.pendingGithubMigration.subject]);
            const consumed = await this.factors.consumeLogin(client, String(input.flow_token), user.auth_version);
            if(JSON.stringify(consumed.facts)!==JSON.stringify(facts))factorError('AUTH_FLOW_INVALID','Verification flow expired');
            const current=consumed.user;
            const githubMigrated=facts.pendingGithubMigration?await migrateGithubIdentity(client,Number(current.id),facts.pendingGithubMigration.legacyId,facts.pendingGithubMigration.subject):false;
            if(githubMigrated){current.github_id=facts.pendingGithubMigration!.subject;await client.query("INSERT INTO security_audit_events(user_id,event_key,params_json)VALUES($1,'user.binding_bind',$2)",[current.id,JSON.stringify({provider:'github',success:true,legacy_migration:true})]);}
            await client.query("UPDATE users SET last_login_at=$2 WHERE id=$1", [current.id, Math.floor(Date.now() / 1000)]);
            return {...await this.issueSession(client, req, current,undefined,facts.method),githubMigrated,user:current};
        });
        if(issued.githubMigrated) {
            const notificationFailed = await this.notifyGithubBinding(issued.user);
            await this.recordSecurityAudit({actor:loginActor,request:requestFacts}, "user.binding_bind", {provider:"github",legacy_migration:true,success:true,legacy_id:facts.pendingGithubMigration!.legacyId,provider_user_id:facts.pendingGithubMigration!.subject,verification_method:"2fa",notification_failed:notificationFailed});
        }
        this.writeCookies(response, issued.refresh, issued.bundle.session.expires_at);
        await this.audit.recordAfterCommit(loginAuditEvent(loginActor, requestFacts, facts.method, "2fa"));
        return issued.bundle;
    }

    /** @param client 同一主认证事务。 @param req 真实登录请求。 @param user 已经验证并锁定的活跃用户。 @param facts 服务器固定主认证方法和可选延迟迁移。 @param requestFacts 入场冻结事实，缺省从当前真实请求复制；密码/OAuth宿主应在等待前提供。 @returns 待提交会话或MFA挑战，事务失败不得写Cookie。 */
    async completePrimaryLogin(client: SqlTransaction, req: Request, user: Record<string, unknown>, facts: PrimaryLoginFacts, requestFacts: AuditRequestFacts = auditRequestFacts(req, facts.method === "github" ? "/api/oauth/:provider" : "/api/user/login")) {
        if (!client.manager.queryRunner?.isTransactionActive || client.manager.dataSource !== this.database.dataSource || user.status !== 1 || user.deleted_at)
            throw new UnauthorizedException('Authentication required');
        // admissionActor在因子/会话等待前复制；只用于成功后的审计，不改变任何授权判断。
        const admissionActor = auditActorFacts({user:{id:Number(user.id),username:String(user.username),role:Number(user.role)}});
        const challenge = await this.factors.startLogin(client, user, facts);
        if (challenge)
            return { challenge };
        if (facts.pendingGithubMigration)
            factorError('SECURITY_METHOD_UNAVAILABLE', 'This verification method is currently unavailable.');
        await client.query('UPDATE users SET last_login_at=$2 WHERE id=$1', [user.id, Math.floor(Date.now() / 1000)]);
        return {...await this.issueSession(client, req, user, undefined, facts.method), loginAudit:loginAuditEvent(admissionActor,requestFacts,facts.method)};
    }

    /** @param response 已提交事务后的响应。 @param result 服务器主认证结果，不能从HTTP body传入。 @returns 真实bundle或challenge；只在bundle分支设置原安全Cookie。 */
    async writePrimaryLoginResponse(response: Response, result: Awaited<ReturnType<AuthService['completePrimaryLogin']>>) {
        response.setHeader('Cache-Control', 'no-store');
        if ('challenge' in result) return result.challenge;
        this.writeCookies(response, result.refresh, result.bundle.session.expires_at);
        await this.audit.recordAfterCommit(result.loginAudit);
        return result.bundle;
    }

    /**
     * 已提交安全动作的唯一Auth审计出口；不得在未提交SqlTransaction中调用。
     * @param facts 入场冻结actor/request/PAT引用。
     * @param action 已实现服务器动作；不接受任意HTTP动作名。
     * @param params 逐项构造的业务结果白名单，省略为空；不能含密码/proof/body。
     * @param status 最终HTTP状态，省略200。
     * @param managed 来源明确带管理员投影时true，缺省普通security。
     * @returns await一次Writer best-effort完成；业务结果不因审计存储失败改变。
     */
    async recordSecurityAudit(facts:SecurityAuditFacts, action:AuthAuditAction, params:Readonly<Record<string,unknown>>={}, status=200, managed=false):Promise<void> {
        await this.audit.recordAfterCommit(securityAuditEvent(facts,action,params,status,managed));
    }

    /** @param req 原browser bearer。 @param scope 实际操作范围。 @param context 原操作上下文。 @returns 已规范操作与身份，不能使用PAT完成OAuth。 */
    async prepareOAuthVerification(req: Request, scope: string, context: unknown) { const identity = await this.requireBrowserUser(req); await this.proofIdentity(req, scope); const operation = JSON.parse(canonicalContext(scope, context)) as Record<string, unknown>; const method = (await this.factors.methods(identity.user.id, scope)).find(entry => entry.method === 'oauth'); if (!method?.available)
        factorError('SECURITY_METHOD_UNAVAILABLE', 'This verification method is currently unavailable.'); return { identity, scope, context: operation }; }

    /** @param req Github bind发起请求。 @returns 已单次消费的原授权及其真实验证方法，方法仅从数据库取得。 */
    async consumeGithubBindingProof(req: Request) { await this.requireBrowserUser(req); const identity = await this.consumeProof(req, 'account.binding.bind', { provider: 'github' }); const record = (await this.database.query('SELECT method FROM auth_proofs WHERE proof_hash=$1', [digest(String(req.headers['x-security-proof']))])).rows[0]; if (!record)
        throw new ForbiddenException('Security verification is no longer valid'); return { identity, method: String(record.method) }; }

    /** @param identity 原state中服务器身份。 @param method 原已消费proof方法。 @returns 方法仍被当前actor策略允许，新增TOTP后不能降级旧password/OAuth授权。 */
    async assertGithubBindingMethod(identity: AuthContext, method: string): Promise<void> { const option = (await this.factors.methods(identity.user.id, 'account.binding.bind')).find(entry => entry.method === method); if (!option?.available)
        throw new ForbiddenException('Security verification is no longer valid'); }

    /** @param client 已取设置/身份/actor锁的同一事务。 @param req 当前browser会话。 @param identity 发起state原身份。 @param scope 冻结操作。 @param context 规范上下文。 @param subject GitHub响应subject，不能来自HTTP参数。 @returns 一分钟单次OAuth proof，不登录、不发奖。 */
    async issueOAuthProof(client: SqlTransaction, req: Request, identity: AuthContext, scope: string, context: Record<string, unknown>, subject: string) { const current = await this.prepareOAuthVerification(req, scope, context); if (current.identity.sessionId !== identity.sessionId || current.identity.authVersion !== identity.authVersion)
        throw new ForbiddenException('State parameter is empty or mismatched'); const user = await this.assertSecurityActor(client, identity); if (user.github_id !== subject)
        throw new ForbiddenException('The OAuth account does not match the account linked to your profile.'); const proof = randomBytes(32).toString('base64url'), expiresAt = Math.floor(Date.now() / 1000) + 60; await client.query('INSERT INTO auth_proofs(proof_hash,user_id,session_id,scope,context_json,expires_at,user_auth_version,method)VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [digest(proof), identity.user.id, identity.sessionId, scope, canonicalContext(scope, context), new Date(expiresAt * 1000), identity.authVersion, 'oauth']); return { proof_token: proof, expires_at: expiresAt, method: 'oauth', scope }; }

    /** @param user 已提交绑定/迁移的用户白名单。 @returns 仅真实投递失败为warning；通知失败不撤销安全更改，无邮箱无需通知。 */
    async notifyGithubBinding(user: Record<string, unknown>): Promise<boolean> { if (!user.email)
        return false; try {
        await this.mail.send({ to: String(user.email), subject: 'GitHub account linked', html: '<p>A GitHub sign-in method was linked to your account.</p><p>If you did not authorize this change, contact the administrator.</p>' });
        return false;
    }
    catch {
        return true;
    } }

    /**
     * 已实现Admin安全写的共享同池宿主，不导入OAuth/Recovery服务或另写proof。
     * @param identity 已消费精确proof的真实身份；原grant在首次await前固定。
     * @param targetId 已通过source预读的安全目标ID。
     * @param kind 固定TOTP/GitHub/email分支。
     * @param lockNamespaces 仅服务器提供的现有provider命名空间SQL，在user锁之前执行。
     * @param action 原宿主实际DML；不能自行提交、发信或另开池。
     * @returns 全部当前身份及完整终态验证并提交；故意Root自重置按expected核验。
     */
    async mutateAdminSecurity(identity:AuthContext,targetId:number,kind:AdminSecurityWriteKind,lockNamespaces:(client:SqlTransaction)=>Promise<void>,action:(client:SqlTransaction,target:Readonly<{id:number;role:number;email:string;github_id:string}>,plan:AdminSecurityWritePlan)=>Promise<void>):Promise<void>{
        // frozen只保留Auth敏感事务需要的原credential，不把公开权限/财务当授权来源。
        const frozen:SecurityActorIdentity=Object.freeze({user:Object.freeze({id:identity.user.id,username:identity.user.username,role:identity.user.role}),sessionId:identity.sessionId,credentialKind:identity.credentialKind,accessTokenId:identity.accessTokenId,authVersion:identity.authVersion,...(identity.scopes?{scopes:Object.freeze([...identity.scopes])}:{})});
        try{await this.database.transaction(async client=>{
            await client.query('SELECT pg_advisory_xact_lock_shared($1)',[GO_OPTIONS_LOCK]);
            await this.authorization.lockPolicy(client,'exclusive');
            await lockNamespaces(client);
            // ids稳定升序，避免Root/目标互相操作时按请求先后形成用户行锁环。
            const ids=[...new Set([frozen.user.id,targetId])].sort((a,b)=>a-b),rows=(await client.query('SELECT * FROM users WHERE id=ANY($1::bigint[]) ORDER BY id FOR UPDATE',[ids])).rows;
            // rows仍锁完整actor/target；Scoped缺失传undefined，不把pg Date强断言给纯协议。
            const actor=await this.assertSecurityActor(client,frozen),target=rows.find(row=>Number(row.id)===targetId&&row.deleted_at===null&&row.purged_at===null);
            if(Number(actor.role)<10)throw new ForbiddenException({code:'AUTH_INSUFFICIENT_PRIVILEGE',message:'Unauthorized, insufficient privileges'});
            await this.authorization.assertPermissions(client,{id:Number(actor.id),role:Number(actor.role)},[]);
            assertAdminSecurityTarget(kind==='twofa'?'twofa_disable':'binding_clear',Number(actor.role),target?{id:Number(target.id),role:Number(target.role),deletedAt:target.deleted_at as string|null,purgedAt:target.purged_at as string|null}:undefined);
            const plan=await planAdminSecurityWrite(client,this.authorization,frozen.user.id,targetId,kind);
            await action(client,Object.freeze({id:Number(target!.id),role:Number(target!.role),email:String(target!.email),github_id:String(target!.github_id)}),plan);
            if(kind!=='twofa'||targetId!==frozen.user.id)await this.assertSecurityActor(client,frozen);
            await assertAdminSecurityWritten(client,this.authorization,plan);
        });}catch(error){if(error instanceof HttpException||error instanceof AdminUserSecurityBusinessError)throw error;throw new Error('Admin security operation could not be completed');}
    }

    /**
     * 按Go目标/层级先于proof重置真实TOTP，事务后才记录成功管理审计。
     * @param req Admin10+原浏览器/PAT及目标bound proof。
     * @param rawTarget 原始路由ID，认证先于解析，不由Pipe抢先400。
     * @returns 真实提交，不签新浏览器凭证/Cookie；source业务错误由Controller投影200。
     */
    async adminDisableFactor(req:Request,rawTarget:unknown):Promise<void>{
        const requestFacts=auditRequestFacts(req,'/api/user/:id/2fa'),admission=await this.requireUser(req,10),auditFacts={...captureSecurityAudit(req,admission,'/api/user/:id/2fa'),request:requestFacts};
        const target=parseAdminSecurityTarget(rawTarget,'twofa_disable'),targetUser=(await this.database.query('SELECT * FROM users WHERE id=$1 AND deleted_at IS NULL AND purged_at IS NULL',[target])).rows[0];
        assertAdminSecurityTarget('twofa_disable',admission.user.role,targetUser?{id:Number(targetUser.id),role:Number(targetUser.role),deletedAt:null,purgedAt:null}:undefined);
        const identity=await this.consumeProof(req,'admin.user.2fa.disable',{user_id:target});
        await this.mutateAdminSecurity(identity,target,'twofa',async()=>{},async(client,_user,plan)=>{
            const factor=(await client.query('SELECT id FROM two_fas WHERE user_id=$1 AND is_enabled AND deleted_at IS NULL FOR UPDATE',[target])).rows[0];
            if(!factor)throw new AdminUserSecurityBusinessError('Two-factor authentication is not enabled.');
            await this.factors.disable(client,target);
            const updated=await client.query('UPDATE users SET auth_version=$2 WHERE id=$1 RETURNING auth_version',[target,plan.nextVersion]);
            if(updated.rowCount!==1||updated.rows.length!==1||Number(updated.rows[0]?.auth_version)!==plan.nextVersion)throw new Error('Admin TOTP version was not persisted');
            await client.query('UPDATE auth_sessions SET revoked=true WHERE user_id=$1',[target]);
        });
        await recordAdminSecurityLegacy(this.database,identity.user.id,'user.2fa_disable',{target_user_id:target});
        await this.recordSecurityAudit(auditFacts,'user.2fa_disable',{username:String(targetUser!.username),verification_method:identity.proofMethod,...(target!==admission.user.id?{target_user_id:target}:{})},200,true);
    }

    /**
     * 原子修改当前口令，消费绑定会话 proof，递增认证版本并轮换当前会话。
     * @param req 本人 Bearer 和 account.password.change proof。
     * @param response 提交成功后写入新刷新 Cookie。
     * @param input 新口令、原口令及可选非敏感资料，不接受角色/额度字段。
     * @returns 新 AuthBundle；邮件未配置时如有通知邮箱明确标记 warning。
     */
    async changeOwnPassword(req: Request, response: Response, input: Record<string, unknown>) {
        const requestFacts = auditRequestFacts(req,"/api/user/self");
        const allowed = ["password", "original_password", "display_name", "username"];
        // 首次设置由当前真实密码状态决定，客户端不能选set分支来绕过旧密码。
        const currentIdentity=await this.requireUser(req),firstPassword=!currentIdentity.user.has_password;
        const auditFacts = {...captureSecurityAudit(req,currentIdentity,"/api/user/self"),request:requestFacts};
        // Go只对非空/非null password字段（含错误非字符串类型）记录口令尝试。
        const passwordRequested = input.password !== undefined && input.password !== null && input.password !== "";
        try {
        if (Object.keys(input).some((key) => !allowed.includes(key))) throw new BadRequestException("Unsupported password change field");
        if (
            typeof input.password !== "string" ||
            [...input.password].length < 8 ||
            [...input.password].length > 128 ||
            (!firstPassword&&typeof input.original_password!=="string") ||
            (input.original_password!==undefined&&(typeof input.original_password!=="string"||[...input.original_password].length>128))
        )
            throw new BadRequestException({
                code: "PASSWORD_POLICY_REJECTED",
                message: "Password must contain between 8 and 128 characters.",
            });
        if (
            input.username !== undefined &&
            (typeof input.username !== "string" || !/^[A-Za-z0-9_.@-]{3,64}$/u.test(input.username))
        )
            throw new BadRequestException("Invalid username");
        if (input.display_name !== undefined && (typeof input.display_name !== "string" || input.display_name.length > 128))
            throw new BadRequestException("Invalid display name");
        const identity = await this.consumeProof(req, firstPassword?"account.password.set":"account.password.change", {});
        const hash = await hashGoAccountPassword(input.password);
        const issued = await this.database.transaction(async (client) => {
            const row = await this.assertSecurityActor(client, identity);
            if(Boolean(row.password_hash)===firstPassword)factorError('ACCOUNT_PASSWORD_STATE','Password settings have changed. Reload the page and try again.');
            if (!firstPassword&&!(await this.passwordMatches(String(input.original_password), String(row.password_hash))))
                throw new BadRequestException({ code: "CURRENT_PASSWORD_INVALID", message: "Current password is incorrect." });
            if (await this.passwordMatches(String(input.password), String(row.password_hash)))
                throw new BadRequestException({
                    code: "PASSWORD_POLICY_REJECTED",
                    message: "New password must be different from current password",
                });
            const updated = (
                await client.query(
                    "UPDATE users SET password_hash=$2,auth_version=auth_version+1,username=$3,display_name=$4,updated_at=now() WHERE id=$1 RETURNING *",
                    [identity.user.id, hash, input.username ?? row.username, input.display_name || row.display_name],
                )
            ).rows[0]!;
            await client.query("UPDATE auth_sessions SET revoked=true WHERE user_id=$1", [identity.user.id]);
            await client.query("INSERT INTO security_audit_events(user_id,event_key) VALUES($1,'user.password_change')", [
                identity.user.id,
            ]);
            return identity.credentialKind === "access_token"
                ? { user: await this.projectSelfUser(updated, client) }
                : this.issueSession(client, req, updated, row.session_expires_at as Date,String(row.session_login_method??'password'));
        });
        // 现有宿主有邮箱但未投递口令通知时真实warning保留，不伪称通知成功。
        const notificationFailed = Boolean("user" in issued ? issued.user.email : issued.bundle.user.email);
        await this.recordSecurityAudit(auditFacts,"user.password_change",{success:true,notification_failed:notificationFailed});
        if ("user" in issued) return { has_password: true, notification_warning: notificationFailed };
        this.writeCookies(response, issued.refresh, issued.bundle.session.expires_at);
        return { ...issued.bundle, has_password: true, notification_warning: notificationFailed };
        } catch (error) {
            const failure = securityAuditFailure(error);
            if (passwordRequested) await this.recordSecurityAudit(auditFacts,"user.password_change",{success:false,notification_failed:false,...(failure.code?{code:failure.code}:{})},failure.status);
            throw error;
        }
    }

    /**
     * 普通账号经 account.delete proof 后软删除并撤会话/PAT；模型Key完整保留但owner认证失效。
     * @param req 本人的当前会话和单次 proof。
     * @param response 成功后清理本人 Cookie。
     * @returns 事务提交后完成；root 始终拒绝注销。
     */
    async deleteOwnAccount(req: Request, response: Response): Promise<void> {
        const requestFacts = auditRequestFacts(req,"/api/user/self");
        const identity = await this.requireUser(req);
        const auditFacts = {...captureSecurityAudit(req,identity,"/api/user/self"),request:requestFacts};
        try {
        // proof方法先决定Root SECURITY_ACTION_FORBIDDEN/403；不能用Core业务错误提前覆盖。
        const authorized=await this.consumeProof(req,"account.delete",{});
        const deleted=await this.lifecycle.execute({entry:'self',targetId:authorized.user.id,identity:authorized},(client,frozen)=>this.assertSecurityActor(client,frozen));
        // 生命周期已经提交，兼容审计故障不得把真实注销报成可重试失败。
        try{
            const recorded=await this.database.query("INSERT INTO security_audit_events(user_id,event_key)VALUES($1,'user.account_delete') RETURNING id",[identity.user.id]);
            if(recorded.rowCount!==1||recorded.rows.length!==1)throw new Error('Account deletion audit was not stored');
        }catch{authAuditLogger.warn('Account deletion compatibility audit could not be stored');}
        await this.recordSecurityAudit(auditFacts,"user.account_delete",{success:true,revoked_access_tokens:deleted.revokedAccessTokens});
        // Go成功后无条件清现有refresh Cookie，PAT仅收到expired cookie，绝不mint浏览器身份。
        this.clearCookies(response);
        } catch(error) {
            const failure:{status:number;code?:string}=error instanceof AccountLifecycleBusinessError?{status:200}:securityAuditFailure(error);
            await this.recordSecurityAudit(auditFacts,"user.account_delete",{success:false,...(failure.code?{code:failure.code}:{})},failure.status);
            throw error;
        }
    }
}
