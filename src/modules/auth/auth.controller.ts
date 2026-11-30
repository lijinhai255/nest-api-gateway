import { Body, Controller, Get, Header, HttpCode, Post, Query, Req, Res } from "@nestjs/common";
import { ApiBearerAuth, ApiBody, ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import type { Request, Response } from "express";
import { AuthService } from "./auth.service.js";

/** successEnvelope 是管理端统一成功响应的 OpenAPI 描述。 */
const successEnvelope = {
    type: "object" as const,
    properties: {
        success: { type: "boolean" as const, example: true },
        message: { type: "string" as const },
        data: { type: "object" as const, additionalProperties: true },
    },
};
/** loginSchema只描述口令入口；GitHub仪式使用独立state/callback端点。 */
const loginSchema = {
    type: "object" as const,
    required: ["username", "password"],
    properties: {
        username: { type: "string" as const, maxLength: 64 },
        password: { type: "string" as const, maxLength: 128, format: "password" },
    },
};

/** Go初始化状态只在未完成时提供Root存在性与数据库类型。 */
const setupEnvelope = { type: "object" as const, required: ["success", "data"], properties: { success: { type: "boolean" as const }, data: { type: "object" as const, required: ["status", "root_init", "database_type"], properties: { status: { type: "boolean" as const }, root_init: { type: "boolean" as const }, database_type: { type: "string" as const, enum: ["postgres", ""] } } } } };
/** Go POST setup成功data固定null，不声明会话或用户对象。 */
const setupSuccessEnvelope = { ...successEnvelope, properties: { ...successEnvelope.properties, data: { type: "object" as const, nullable: true, enum: [null] } } };

/** 前端兼容认证 HTTP 入口；业务授权由 AuthService 执行。 */
@ApiTags("Authentication")
@Controller("api")
export class AuthController {
    /**
     * 注入唯一认证服务。
     * @param auth 数据库支持的认证服务。
     */
    constructor(private readonly auth: AuthService) {}

    /**
     * 查询当前数据库是否完成首次 root 初始化。
     * @returns 前端 setup 状态信封。
     */
    @Get("setup")
    @Header("Cache-Control", "no-store")
    @ApiOperation({ summary: "Read first-run setup state" })
    @ApiResponse({ status: 200, schema: setupEnvelope })
    async setupStatus() {
        return { success: true, data: await this.auth.setupStatus() };
    }

    /**
     * 首次空库创建 root；不会自动登录。
     * @param req 浏览器来源请求。
     * @param body 初始化用户名、口令和模式开关。
     * @returns Go成功data:null，初始化不签发任何会话或默认Key。
     */
    @Post("setup")
    @HttpCode(200)
    @Header("Cache-Control", "no-store")
    @ApiOperation({ summary: "Atomically initialize first root with fixed Go quota in an empty user database" })
    @ApiBody({
        schema: {
            ...loginSchema,
            required: ["username", "password", "confirmPassword"],
            properties: {
                ...loginSchema.properties,
                username: { type: "string", minLength: 1, maxLength: 12, description: "At most 12 UTF-8 bytes; blank/control or surrounding whitespace is rejected" },
                password: { type: "string", minLength: 8, maxLength: 128, format: "password" },
                confirmPassword: { type: "string", format: "password" },
                SelfUseModeEnabled: { type: "boolean" },
                DemoSiteEnabled: { type: "boolean" },
            },
        },
    })
    @ApiResponse({ status: 200, schema: setupSuccessEnvelope })
    @ApiResponse({ status: 409, description: "Database already initialized or nonempty" })
    async setup(@Req() req: Request, @Body() body: Record<string, unknown>) {
        return { success: true, message: "System initialized successfully", data: await this.auth.setup(req, body ?? {}) };
    }

    /**
     * 口令登录并设置服务器刷新 Cookie。
     * @param req 登录请求，用于来源与节流。
     * @param response 写安全 Cookie 的响应。
     * @param body 用户名和口令，不透传多余权限字段。
     * @returns 前端严格 AuthBundle。
     */
    @Post("user/login")
    @HttpCode(200)
    @ApiOperation({ summary: "Sign in with username and password; issue opaque Bearer and refresh Cookie", description: "The authenticated self user excludes administrator-only remarks." })
    @ApiBody({ schema: loginSchema })
    @ApiResponse({ status: 200, schema: successEnvelope })
    @ApiResponse({ status: 401, description: "Invalid username/password or disabled user" })
    @ApiResponse({ status: 429, description: "Authentication throttled" })
    async login(@Req() req: Request, @Res({ passthrough: true }) response: Response, @Body() body: Record<string, unknown>) {
        return { success: true, message: "", data: await this.auth.login(req, response, body ?? {}) };
    }

    /** @param req 匿名flow请求；@param response 第二因子成功后写Cookie；@param body 五分钟flow及TOTP/备用码。 */
    @Post(["user/login/verify", "user/login/2fa"])
    @HttpCode(200)
    @Header("Cache-Control", "no-store")
    @ApiOperation({ summary: "Complete version-bound login challenge with TOTP or one-use recovery code" })
    @ApiBody({
        schema: {
            type: "object",
            required: ["flow_token", "code"],
            additionalProperties: false,
            properties: {
                flow_token: { type: "string" },
                method: { type: "string", enum: ["2fa"], default: "2fa" },
                code: { type: "string", maxLength: 128 },
            },
        },
    })
    async verifyLogin(
        @Req() req: Request,
        @Res({ passthrough: true }) response: Response,
        @Body() body: Record<string, unknown>,
    ) {
        return { success: true, message: "", data: await this.auth.verifyLogin(req, response, body ?? {}) };
    }

    /**
     * 消费刷新 Cookie，轮换访问凭证及服务器会话 ID。
     * @param req 携带 Cookie、可选 X-Auth-Session 的请求。
     * @param response 写轮换后 Cookie 的响应。
     * @returns 新前端 AuthBundle。
     */
    @Post("user/auth/refresh")
    @HttpCode(200)
    @ApiOperation({ summary: "Rotate refresh Cookie and session; reject replay", description: "The rotated AuthBundle preserves the safe self user projection and excludes administrator-only remarks." })
    @ApiResponse({ status: 200, schema: successEnvelope })
    @ApiResponse({ status: 401, description: "Refresh Cookie missing, expired, revoked or reused" })
    @ApiResponse({ status: 403, description: "Browser Origin mismatch" })
    @ApiResponse({ status: 409, description: "X-Auth-Session mismatch; AUTH_SESSION_MISMATCH" })
    async refresh(@Req() req: Request, @Res({ passthrough: true }) response: Response) {
        return { success: true, message: "", data: await this.auth.refresh(req, response) };
    }

    /**
     * 失效当前刷新 Cookie 对应会话并清理 Cookie。
     * @param req 携带 Cookie 的请求。
     * @param response 用于清 Cookie 的响应。
     * @returns 幂等注销成功信封。
     */
    @Post("user/auth/logout")
    @HttpCode(200)
    @ApiOperation({ summary: "Revoke current Cookie session and clear authentication Cookies" })
    @ApiResponse({ status: 200, schema: successEnvelope })
    async logout(@Req() req: Request, @Res({ passthrough: true }) response: Response) {
        await this.auth.logout(req, response);
        return { success: true, message: "" };
    }

    /**
     * 查询已认证用户资料。
     * @param req 包含 Bearer 的请求。
     * @returns 白名单用户字段，不含口令/会话摘要。
     */
    @Get("user/self")
    @Header("Cache-Control", "no-store")
    @ApiBearerAuth("session")
    @ApiOperation({ summary: "Read authenticated user profile and capabilities", description: "Returns the safe self user DTO; administrator-only remarks are intentionally omitted." })
    @ApiResponse({ status: 200, schema: successEnvelope })
    async self(@Req() req: Request) {
        return { success: true, message: "", data: (await this.auth.requireUser(req)).user };
    }

    /**
     * 查询明确范围支持的重新验证方式。
     * @param req 已登录actor请求，管理范围另行检查root。
     * @param scope 前端指定的敏感操作范围。
     * @returns 实际password/2fa状态；强制factor范围无factor时为空。
     */
    @Get("verify/methods")
    @Header("Cache-Control", "no-store")
    @ApiBearerAuth("session")
    @ApiOperation({ summary: "List supported step-up verification methods for an authorized scope" })
    @ApiResponse({ status: 200, schema: successEnvelope })
    async methods(@Req() req: Request, @Query("scope") scope: string) {
        return { success: true, message: "", data: await this.auth.verificationMethods(req, scope) };
    }

    /**
     * 重新验证口令并签发绑定操作的一分钟单次 proof。
     * @param req 已登录actor请求，管理范围另行检查root。
     * @param body password、scope 与操作目标 context。
     * @returns 不可重放的 proof 元数据。
     */
    @Post("verify")
    @HttpCode(200)
    @Header("Cache-Control", "no-store")
    @ApiBearerAuth("session")
    @ApiOperation({ summary: "Issue a 60-second, single-use, context-bound step-up proof" })
    @ApiBody({
        schema: {
            type: "object",
            required: ["method", "scope"],
            properties: {
                method: { type: "string", enum: ["password", "2fa"] },
                password: { type: "string", format: "password", maxLength: 128 },
                code: { type: "string", maxLength: 128 },
                scope: {
                    type: "string",
                    enum: [
                        "channel.key.read",
                        "admin.user.create",
                        "admin.user.update",
                        "admin.user.delete",
                        "admin.user.manage",
                        "account.password.change",
                        "account.password.set",
                        "admin.user.binding.clear",
                        "account.delete",
                        "account.binding.bind",
                        "access_token.generate",
                        "access_token.update",
                        "access_token.revoke",
                        "2fa.setup",
                        "2fa.disable",
                        "2fa.backup_codes.regenerate",
                        "admin.user.2fa.disable",
                    ],
                },
                context: { type: "object", additionalProperties: true },
            },
        },
    })
    @ApiResponse({ status: 200, schema: successEnvelope })
    async verify(@Req() req: Request, @Body() body: Record<string, unknown>) {
        return { success: true, message: "", data: await this.auth.verify(req, body ?? {}) };
    }
}
