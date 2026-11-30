import {
    BadRequestException,
    Body,
    Controller,
    Delete,
    Get,
    Header,
    HttpCode,
    Param,
    Post,
    Put,
    Query,
    Req,
} from "@nestjs/common";
import { ApiBearerAuth, ApiBody, ApiOperation, ApiQuery, ApiResponse, ApiTags } from "@nestjs/swagger";
import type { SchemaObject } from "@nestjs/swagger";
import type { Request } from "express";
import { id, integer, string, unsupported } from "../../common/input.js";
import { AuthService } from "../auth/auth.service.js";
import { batchIDs, fields, keyPolicy } from "./api-keys.input.js";
import { ApiKeysService } from "./api-keys.service.js";

/** 管理端固定成功信封，模型接口不会经过此控制器。 */
const envelope: SchemaObject = {
    type: "object",
    properties: { success: { type: "boolean", enum: [true] }, message: { type: "string" }, data: {} },
};
/** GET/创建/更新均返回完整前端令牌字段；key 永远为掩码。 */
const keySchema: SchemaObject = {
    type: "object",
    required: [
        "id",
        "name",
        "key",
        "status",
        "remain_quota",
        "used_quota",
        "unlimited_quota",
        "expired_time",
        "created_time",
        "accessed_time",
        "model_limits_enabled",
    ],
    properties: {
        id: { type: "integer", minimum: 1 },
        name: { type: "string" },
        key: { type: "string", description: "Masked secret without sk- prefix" },
        status: { type: "integer", enum: [1, 2, 3, 4] },
        remain_quota: { type: "integer" },
        used_quota: { type: "integer" },
        unlimited_quota: { type: "boolean" },
        expired_time: { type: "integer" },
        created_time: { type: "integer" },
        accessed_time: { type: "integer" },
        group: { type: "string", maxLength: 64 },
        auto_groups: { type: "array", items: { type: "string" }, nullable: true },
        cross_group_retry: { type: "boolean" },
        default_model: { type: "string" },
        last_used_model: { type: "string" },
        last_model_used_at: { type: "integer" },
        model_limits_enabled: { type: "boolean" },
        model_limits: { type: "string" },
        allow_ips: { type: "string" },
        allow_user_quota_query: { type: "boolean" },
    },
};
/**
 * 为每个成功响应声明具体 data，避免 Swagger 把令牌或批量响应标成任意对象。
 * @param data 当前接口的 JSON data 契约。
 * @returns 管理端 success/message/data 信封 Schema。
 */
function success(data: SchemaObject): SchemaObject {
    return { ...envelope, properties: { ...envelope.properties, data } };
}
/** 创建/修改默认模型时沿用Go的HTTP200业务失败，不能在Swagger中声明为必定成功。 */
const policyResultSchema: SchemaObject = {
    oneOf: [success(keySchema), {
        type: "object",
        required: ["success", "message"],
        properties: { success: { type: "boolean", enum: [false] }, message: { type: "string" }, code: { type: "string" } },
    }],
};
/** 带数量和前端分页字段的列表响应。 */
const listSchema = success({
    type: "object",
    properties: {
        items: { type: "array", items: keySchema },
        total: { type: "integer" },
        page: { type: "integer" },
        page_size: { type: "integer" },
    },
});
/** 前端策略表单；未实现的非默认选项会返回 501，不静默忽略。 */
const policySchema: SchemaObject = {
    type: "object",
    additionalProperties: false,
    required: ["name"],
    properties: {
        name: { type: "string", minLength: 1, maxLength: 256 },
        remain_quota: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER, default: 0 },
        expired_time: { type: "integer", minimum: -1, maximum: Number.MAX_SAFE_INTEGER, default: -1 },
        unlimited_quota: { type: "boolean", default: false },
        status: { type: "integer", enum: [1, 2], default: 1 },
        group: { type: "string", maxLength: 64, default: "", description: "Concrete group; empty inherits the current user group; Auto is unsupported" },
        auto_groups: { type: "array", items: { type: "string" }, nullable: true, maxItems: 0 },
        cross_group_retry: { type: "boolean", enum: [false] },
        default_model: { type: "string", maxLength: 256, description: "Exact inference pin from enabled billable models in the selected concrete group; empty disables the pin" },
        model_limits_enabled: { type: "boolean", default: false },
        model_limits: {
            type: "string",
            maxLength: 65536,
            description: "Comma-separated model names with Go finite alias and routing fallbacks; not arbitrary globs",
        },
        allow_ips: { type: "string", maxLength: 8192, description: "Newline-delimited IP/CIDR rules; empty means unrestricted; invalid nonempty entries never match" },
        allow_user_quota_query: { type: "boolean", default:false, description:"Permit this key to read the owner wallet through /api/usage/token/" },
    },
};
/** 批量请求最多 100 个唯一正整数 ID，整批拥有才执行。 */
const batchSchema: SchemaObject = {
    type: "object",
    required: ["ids"],
    additionalProperties: false,
    properties: {
        ids: {
            type: "array",
            minItems: 1,
            maxItems: 100,
            uniqueItems: true,
            items: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
        },
    },
};

/** 当前用户 API Key 管理，所有操作先校验管理会话并限制 owner。 */
@ApiTags("API keys")
@ApiBearerAuth("session")
@ApiResponse({ status: 200, schema: envelope })
@ApiResponse({ status: 401, description: "An active management session is required" })
@ApiResponse({ status: 404, description: "Token does not exist or is not owned by this user" })
@ApiResponse({ status: 501, description: "Requested non-default policy is not implemented" })
@Controller("api/token")
export class ApiKeysController {
    /**
     * 注入管理会话与令牌业务入口。
     * @param auth 校验会话，不接受模型 API Key 管理令牌。
     * @param keys 所有操作强制 owner 条件的服务。
     */
    constructor(
        private readonly auth: AuthService,
        private readonly keys: ApiKeysService,
    ) {}

    /**
     * 列出当前用户的掩码令牌。
     * @param req 当前管理端请求。
     * @param query 分页字段 p、size 或 page_size。
     * @returns items/total/page/page_size 成功信封。
     */
    @Get()
    @Header("Cache-Control", "no-store")
    @ApiOperation({ summary: "List only the current user’s masked API keys" })
    @ApiResponse({ status: 200, schema: listSchema })
    @ApiQuery({ name: "p", required: false, type: Number })
    @ApiQuery({ name: "size", required: false, type: Number })
    async list(@Req() req: Request, @Query() query: Record<string, string>) {
        const owner = await this.auth.requireUser(req);
        return { success: true, message: "", data: await this.keys.list(owner.user.id, query) };
    }

    /**
     * 在本人的令牌内搜索名称和密钥片段，响应保持掩码。
     * @param req 当前管理会话。
     * @param query keyword/token/p/size 查询字段。
     * @returns 与列表相同的分页信封。
     */
    @Get("search")
    @Header("Cache-Control", "no-store")
    @ApiOperation({ summary: "Search the current user’s keys by name or token fragment" })
    @ApiResponse({ status: 200, schema: listSchema })
    @ApiQuery({ name: "keyword", required: false, type: String })
    @ApiQuery({ name: "token", required: false, type: String })
    @ApiQuery({ name: "p", required: false, type: Number })
    @ApiQuery({ name: "size", required: false, type: Number })
    async search(@Req() req: Request, @Query() query: Record<string, string>) {
        return this.list(req, query);
    }

    /**
     * 返回当前仅有的 default 分组配置，不声明 Auto 路由可用。
     * @param req 当前管理会话。
     * @returns 与前端 TokenAutoGroupsConfig 匹配的静态能力。
     */
    @Get("auto-groups")
    @Header("Cache-Control", "no-store")
    @ApiOperation({ summary: "Read available token groups; only default is implemented" })
    @ApiResponse({
        status: 200,
        schema: success({
            type: "object",
            properties: {
                groups: { type: "array", items: { type: "string", maxLength: 64 } },
                max_count: { type: "integer", enum: [1] },
            },
        }),
    })
    async groups(@Req() req: Request) {
        await this.auth.requireUser(req);
        return { success: true, message: "", data: { groups: ["default"], max_count: 1 } };
    }

    /**
     * 查询当前具体组启用且有Go计费配置的模型，供模型限制/默认模型选择器使用。
     * @param req 当前管理会话。
     * @param query group为空继承本人组；model_limit可重复；Auto分组拒绝。
     * @returns 去重排序的渠道模型字符串数组。
     */
    @Get("policy-models")
    @Header("Cache-Control", "no-store")
    @ApiOperation({ summary: "List enabled billable concrete-group models for the policy selector" })
    @ApiResponse({ status: 200, schema: success({ type: "array", items: { type: "string" } }) })
    @ApiQuery({ name: "group", required: false, maxLength: 64 })
    @ApiQuery({ name: "model_limit", required: false, isArray: true, type: String })
    async models(@Req() req: Request, @Query() query: Record<string, string>) {
        const owner = await this.auth.requireUser(req);
        const group = string(query, "group", "", 64);
        if (query.auto_group !== undefined) unsupported("Explicit automatic groups are not implemented");
        // repeated保留空字符串与重复query，不能把显式空限制误作无限制。
        const repeated: unknown = query.model_limit;
        const limits = repeated === undefined ? [] : Array.isArray(repeated) ? repeated : [repeated];
        if (limits.length > 1000 || limits.some((value) => typeof value !== "string" || value.length > 65536)) throw new BadRequestException("Invalid model_limit");
        return { success: true, message: "", data: await this.keys.policyModels(owner.user.id, group, limits as string[]) };
    }

    /**
     * 读取自己的单个掩码令牌。
     * @param req 当前管理会话。
     * @param keyId URL 中的正整数令牌 ID。
     * @returns 完整前端令牌字段，key 始终为掩码。
     */
    @Get(":id")
    @Header("Cache-Control", "no-store")
    @ApiOperation({ summary: "Read one owned API key with a masked secret" })
    @ApiResponse({ status: 200, schema: success(keySchema) })
    async get(@Req() req: Request, @Param("id") keyId: string) {
        const owner = await this.auth.requireUser(req);
        return { success: true, message: "", data: await this.keys.get(owner.user.id, id(keyId)) };
    }

    /**
     * 签发本人的新令牌，响应仅包含掩码。
     * @param req 确定所有者的管理会话。
     * @param body 完整前端策略表单。
     * @returns 新建令牌白名单对象。
     */
    @Post()
    @HttpCode(200)
    @Header("Cache-Control", "no-store")
    @ApiOperation({ summary: "Create an owned high-entropy API key; return a masked key" })
    @ApiResponse({ status: 200, schema: policyResultSchema })
    @ApiBody({ schema: policySchema })
    async create(@Req() req: Request, @Body() body: unknown) {
        const owner = await this.auth.requireUser(req);
        return { success: true, message: "", data: await this.keys.create(owner.user.id, keyPolicy(body), owner) };
    }

    /**
     * 修改本人策略或只修改启停状态，不允许覆盖消费计数。
     * @param req 确定所有者的管理会话。
     * @param body id 与完整表单；status_only 模式仅允许 id/status。
     * @param statusOnly 字符串 true 选择仅改状态。
     * @returns 当前令牌掩码字段。
     */
    @Put()
    @Header("Cache-Control", "no-store")
    @ApiOperation({ summary: "Update owned key policy or status only; accounting fields are read-only" })
    @ApiResponse({ status: 200, schema: policyResultSchema })
    @ApiQuery({ name: "status_only", required: false, enum: ["true", "false"] })
    @ApiBody({
        schema: {
            oneOf: [
                {
                    ...policySchema,
                    required: ["id", "name"],
                    properties: {
                        ...policySchema.properties,
                        id: { type: "integer", minimum: 1 },
                        status: { type: "integer", enum: [1, 2], description: "Omit to preserve current status" },
                        default_model: { type: "string", maxLength: 256, description: "Omit to preserve; empty clears; changed model and narrowed permissions revalidate billable options" },
                        allow_user_quota_query: {
                            type: "boolean",
                            description: "Permit owner wallet queries; omit to preserve, false disables",
                        },
                    },
                },
                {
                    type: "object",
                    additionalProperties: false,
                    required: ["id", "status"],
                    properties: { id: { type: "integer", minimum: 1 }, status: { type: "integer", enum: [1, 2] } },
                },
            ],
        },
    })
    async update(@Req() req: Request, @Body() body: unknown, @Query("status_only") statusOnly?: string) {
        const owner = await this.auth.requireUser(req);
        if (statusOnly !== undefined && statusOnly !== "true" && statusOnly !== "false")
            throw new BadRequestException("Invalid status_only");
        const input = fields(
            body,
            statusOnly === "true" ? ["id", "status"] : Object.keys(policySchema.properties ?? {}).concat("id"),
        );
        const keyId = integer(input.id, 0, 1);
        const data =
            statusOnly === "true"
                ? await this.keys.status(owner.user.id, keyId, integer(input.status, 0, 1, 2))
                : await this.keys.update(owner.user.id, keyId, keyPolicy(input, true), owner);
        return { success: true, message: "", data };
    }

    /**
     * 整批删除本人的令牌；混入他人 ID 时整个事务回滚。
     * @param req 当前管理会话。
     * @param body 包含 ids 的批量请求。
     * @returns 删除数量信封，与前端 ApiResponse<number> 匹配。
     */
    @Post("batch")
    @HttpCode(200)
    @Header("Cache-Control", "no-store")
    @ApiOperation({ summary: "Atomically delete 1–100 owned API keys" })
    @ApiResponse({ status: 200, schema: success({ type: "integer", minimum: 1, maximum: 100 }) })
    @ApiBody({ schema: batchSchema })
    async removeBatch(@Req() req: Request, @Body() body: unknown) {
        const owner = await this.auth.requireUser(req);
        return { success: true, message: "", data: await this.keys.batch(owner.user.id, batchIDs(body), false) };
    }

    /**
     * 整批授权查看本人的裸密钥，前端负责添加 sk- 前缀。
     * @param req 当前管理会话。
     * @param body 包含 ids 的批量请求。
     * @returns id 到裸密钥的映射，不设置可缓存响应。
     */
    @Post("batch/keys")
    @HttpCode(200)
    @Header("Cache-Control", "no-store")
    @ApiOperation({ summary: "Reveal owned bare secrets; the frontend adds sk- to each value" })
    @ApiResponse({
        status: 200,
        schema: success({
            type: "object",
            properties: {
                keys: {
                    type: "object",
                    additionalProperties: { type: "string", pattern: "^(?:[A-Za-z0-9_-]{43}|[A-Za-z0-9]{48})$" },
                },
            },
        }),
    })
    @ApiBody({ schema: batchSchema })
    async revealBatch(@Req() req: Request, @Body() body: unknown) {
        const owner = await this.auth.requireUser(req);
        return { success: true, message: "", data: await this.keys.batch(owner.user.id, batchIDs(body), true) };
    }

    /**
     * POST 显式授权查看自己的单个裸密钥，GET 不提供此能力。
     * @param req 当前管理会话。
     * @param keyId URL 中的令牌正整数 ID。
     * @returns {key}，其中 key 不带 sk- 前缀。
     */
    @Post(":id/key")
    @HttpCode(200)
    @Header("Cache-Control", "no-store")
    @ApiOperation({ summary: "Reveal one owned bare secret; callers must prepend sk- for relay use" })
    @ApiResponse({
        status: 200,
        schema: success({
            type: "object",
            properties: { key: { type: "string", pattern: "^(?:[A-Za-z0-9_-]{43}|[A-Za-z0-9]{48})$" } },
        }),
    })
    async reveal(@Req() req: Request, @Param("id") keyId: string) {
        const owner = await this.auth.requireUser(req);
        const tokenId = id(keyId);
        const data = await this.keys.batch(owner.user.id, [tokenId], true);
        return { success: true, message: "", data: { key: data.keys[tokenId] } };
    }

    /**
     * 删除本人的单个令牌，后续模型认证立即失效。
     * @param req 当前管理会话。
     * @param keyId URL 中的令牌正整数 ID。
     * @returns 成功信封，不返回秘密。
     */
    @Delete(":id")
    @Header("Cache-Control", "no-store")
    @ApiOperation({ summary: "Delete an owned API key and revoke future requests" })
    async remove(@Req() req: Request, @Param("id") keyId: string) {
        const owner = await this.auth.requireUser(req);
        await this.keys.batch(owner.user.id, [id(keyId)], false);
        return { success: true, message: "" };
    }
}
