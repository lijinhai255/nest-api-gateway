import {
    Body,
    Controller,
    Delete,
    ForbiddenException,
    Get,
    HttpCode,
    Param,
    Post,
    Put,
    Query,
    Req,
    UseFilters,
} from "@nestjs/common";
import { ApiBearerAuth, ApiBody, ApiOperation, ApiQuery, ApiTags } from "@nestjs/swagger";
import type { Request } from "express";
import { PluginRegistryService } from "../plugins/plugin-registry.service.js";
import { builtinModelReference } from "./builtin-model-reference.js";
import { AuthService } from "../auth/auth.service.js";
import { id, object } from "../../common/input.js";
import { CatalogService } from "./catalog.service.js";
import { VendorService } from "./vendor.service.js";
import { MetadataSyncService } from "./metadata-sync.service.js";
import { bodyBoolean, queryBoolean } from "./catalog.helpers.js";
import { CatalogErrorFilter } from "./catalog-error.filter.js";
import {
    CatalogResponse,
    modelSchema,
    vendorSchema,
    prefillSchema,
    syncPreviewSchema,
    vendorOperationSchema,
    vendorPreviewSchema,
    modelDeleteSchema,
    stringsSchema,
    syncResultSchema,
    operationResultSchema,
    usageSchema,
    pageSchema,
    modelWriteSchema,
    vendorWriteSchema,
    prefillWriteSchema,
} from "./catalog.schemas.js";

/** Go管理端元数据接口；所有路由在服务端验证AdminAuth，价格删除另要求root。 */
@ApiTags("Model metadata, vendors and prefill groups")
@ApiBearerAuth("session")
@UseFilters(CatalogErrorFilter)
@Controller("api")
export class CatalogController {
    /** @param auth 管理会话。 @param catalog 模型/预填业务。 @param vendors 供应商引用业务。 @param sync 实际上游元数据同步。 @param registry 已编译的插件参考模型和当前启停配置。 */
    constructor(
        private readonly auth: AuthService,
        private readonly catalog: CatalogService,
        private readonly vendors: VendorService,
        private readonly sync: MetadataSyncService,
        private readonly registry: PluginRegistryService,
    ) {}
    /** @param req 当前请求。 @returns 已验证管理员角色，普通用户403。 */
    private async admin(req: Request): Promise<number> {
        // Admin入口先由Auth执行Go角色门，再执行PAT静态scope；无slash参考目录不走此helper。
        const auth = await this.auth.requireUser(req, 10);
        if (auth.user.role < 10) throw new ForbiddenException("Administrator permission required");
        return auth.user.role;
    }
    /** @param data 真实服务结果。 @returns Go成功信封，不伪造结果。 */
    private ok(data: unknown) {
        return { success: true, message: "", data };
    }
    /** @param req 无尾斜杠为已登录用户，带尾斜杠为管理员。 @param query 仅元数据分支使用的分页筛选。 @returns Go参考目录映射或管理员元数据分页。 */
    @Get(["models", "models/"])
    @ApiOperation({ summary: "Go provider reference at /api/models; administrator metadata at /api/models/" })
    @CatalogResponse({
        oneOf: [
            pageSchema(modelSchema, true),
            { type: "object", additionalProperties: { type: "array", items: { type: "string" } } },
        ],
    })
    async models(@Req() req: Request, @Query() query: Record<string, string>) {
        if (req.path.endsWith("/")) {
            await this.admin(req);
            return this.ok(await this.catalog.models(query));
        }
        await this.auth.requireUser(req);
        // models是参考建议，既不披露渠道配置也不宣称模型已经可路由；尾斜杠保留Go独立权限契约。
        const models = Object.fromEntries(Object.entries(builtinModelReference).map(([type, names]) => [type, [...names]]));
        // options决定启停与工厂回退；pluginModels按原Go插件key顺序合并各渠道类型的参考名。
        const options = await this.registry.options();
        const pluginModels = new Map<string, string[]>();
        for (const key of [...this.registry.factories.keys()].sort()) {
            // key/plugin固定同一配置视图中的有效版本；type/names/name聚合其声明，不代表可执行宿主。
            const plugin = await this.registry.effective(key, options);
            if (!plugin) continue;
            for (const type of (plugin.meta.channelTypes as number[]) ?? []) {
                const names = pluginModels.get(String(type)) ?? [];
                for (const name of (plugin.meta.models as string[]) ?? []) if (!names.includes(name)) names.push(name);
                if (names.length) pluginModels.set(String(type), names);
            }
        }
        for (const [type, names] of pluginModels) models[type] = names;
        return this.ok(models);
    }
    /** @param req 管理员。 @param query keyword/vendor/status/capabilities等。 @returns Go分页data。 */
    @Get("models/search")
    @ApiOperation({ summary: "Search model metadata by name, description, tags, vendor, capabilities and catalog state" })
    @CatalogResponse(pageSchema(modelSchema, true))
    async search(@Req() req: Request, @Query() query: Record<string, string>) {
        await this.admin(req);
        return this.ok(await this.catalog.models(query));
    }
    /** @param req 管理员。 @returns 缺少精确元数据的实际渠道模型。 */
    @Get("models/missing")
    @ApiOperation({ summary: "Read configured channel models with missing metadata" })
    @CatalogResponse(stringsSchema)
    async missing(@Req() req: Request) {
        await this.admin(req);
        return this.ok(await this.catalog.missing());
    }
    /** @param req 管理员。 @param days 用量窗口天数。 @returns 模型广场实际请求和token数量。 */
    @Get("models/square_usage")
    @ApiOperation({ summary: "Read actual model-square usage ordering data" })
    @ApiQuery({ name: "days", required: false, enum: ["1", "7", "30"] })
    @CatalogResponse(usageSchema)
    async usage(@Req() req: Request, @Query("days") days?: string) {
        await this.admin(req);
        return this.ok(await this.catalog.squareUsage(days));
    }
    /** @param req 管理员。 @param locale zh/en/ja。 @returns 实际官方元数据预览。 */
    @Get("models/sync_upstream/preview")
    @ApiOperation({ summary: "Fetch and preview actual upstream metadata; never fabricates provider synchronization" })
    @ApiQuery({ name: "locale", required: false, enum: ["zh", "en", "ja"] })
    @CatalogResponse(syncPreviewSchema)
    async previewSync(@Req() req: Request, @Query("locale") locale?: string) {
        await this.admin(req);
        return this.ok(await this.sync.preview(locale));
    }
    /** @param req 管理员。 @param body 来源和记录版本及明确字段选择。 @returns 原子同步结果。 */
    @Post("models/sync_upstream")
    @HttpCode(200)
    @ApiOperation({ summary: "Apply explicitly selected upstream metadata fields with source/local optimistic versions" })
    @ApiBody({
        schema: {
            type: "object",
            required: ["locale", "source_version", "selections"],
            properties: {
                locale: { type: "string", enum: ["zh", "en", "ja"] },
                source_version: { type: "string" },
                selections: {
                    type: "array",
                    items: {
                        type: "object",
                        required: ["model_name", "record_version", "create", "fields"],
                        properties: {
                            model_name: { type: "string" },
                            record_version: { type: "string" },
                            create: { type: "boolean" },
                            fields: { type: "array", items: { type: "string" } },
                        },
                    },
                },
            },
        },
    })
    @CatalogResponse(syncResultSchema)
    async applySync(@Req() req: Request, @Body() body: unknown) {
        await this.admin(req);
        return this.ok(await this.sync.apply(body));
    }
    /** @param req 管理员。 @param modelId 路径主键。 @returns 富化模型记录。 */
    @Get("models/:id")
    @ApiOperation({ summary: "Read persisted model metadata by ID" })
    @CatalogResponse(modelSchema)
    async model(@Req() req: Request, @Param("id") modelId: string) {
        await this.admin(req);
        return this.ok(await this.catalog.model(id(modelId)));
    }
    /** @param req 管理员。 @param body Go模型字段。 @returns 创建记录。 */
    @Post("models")
    @HttpCode(200)
    @ApiOperation({ summary: "Create model metadata with validated vendor reference and endpoints" })
    @ApiBody({ schema: { ...modelWriteSchema, required: ["model_name"] } })
    @CatalogResponse(modelSchema)
    async createModel(@Req() req: Request, @Body() body: unknown) {
        await this.admin(req);
        return this.ok(await this.catalog.saveModel(body, false));
    }
    /** @param req 管理员。 @param body 模型id及元数据。 @param statusOnly 仅改status。 @returns 保存记录。 */
    @Put("models")
    @ApiOperation({ summary: "Update model metadata or only its catalog visibility" })
    @ApiBody({ schema: { ...modelWriteSchema, required: ["id"] } })
    @CatalogResponse(modelSchema)
    async updateModel(@Req() req: Request, @Body() body: unknown, @Query("status_only") statusOnly?: string) {
        await this.admin(req);
        return this.ok(await this.catalog.saveModel(body, true, statusOnly === "true"));
    }
    /** @param req 管理员，删价格时root。 @param modelId 主键。 @param channels 是否改渠道。 @param prices 是否删价格。 @returns Go删除计数。 */
    @Delete("models/:id")
    @ApiOperation({ summary: "Soft-delete one model; optional exact-name channel removal and root-only pricing removal" })
    @CatalogResponse(modelDeleteSchema)
    async deleteModel(
        @Req() req: Request,
        @Param("id") modelId: string,
        @Query("remove_from_channels") channels?: string,
        @Query("remove_pricing") prices?: string,
    ) {
        const role = await this.admin(req);
        if (queryBoolean(prices) && role !== 100)
            throw new ForbiddenException("Model pricing is managed by a super administrator.");
        return this.ok(await this.catalog.deleteModels([id(modelId)], queryBoolean(channels), queryBoolean(prices)));
    }
    /** @param req 管理员。 @param input model_ids和明确的路由/价格删除选项。 @returns 原子删除计数。 */
    @Post("models/delete")
    @HttpCode(200)
    @ApiOperation({ summary: "Atomically soft-delete selected model metadata" })
    @ApiBody({
        schema: {
            type: "object",
            required: ["model_ids"],
            properties: {
                model_ids: { type: "array", items: { type: "integer" } },
                remove_from_channels: { type: "boolean" },
                remove_pricing: { type: "boolean" },
            },
        },
    })
    @CatalogResponse(modelDeleteSchema)
    async deleteModels(@Req() req: Request, @Body() input: unknown) {
        const role = await this.admin(req);
        const body = object(input);
        if (bodyBoolean(body.remove_pricing) && role !== 100)
            throw new ForbiddenException("Model pricing is managed by a super administrator.");
        return this.ok(
            await this.catalog.deleteModels(
                body.model_ids,
                bodyBoolean(body.remove_from_channels),
                bodyBoolean(body.remove_pricing),
            ),
        );
    }
    /** @param req 管理员。 @param query keyword/association/分页。 @returns Go供应商分页data。 */
    @Get("vendors")
    @ApiOperation({ summary: "List vendors with real model reference counts and optimistic versions" })
    @CatalogResponse(pageSchema(vendorSchema))
    async vendorList(@Req() req: Request, @Query() query: Record<string, string>) {
        await this.admin(req);
        return this.ok(await this.vendors.list(query));
    }
    /** @param req 管理员。 @param query 供应商筛选。 @returns 同列表分页。 */
    @Get("vendors/search")
    @ApiOperation({ summary: "Search vendors and linked/unlinked associations" })
    @CatalogResponse(pageSchema(vendorSchema))
    async vendorSearch(@Req() req: Request, @Query() query: Record<string, string>) {
        await this.admin(req);
        return this.ok(await this.vendors.list(query));
    }
    /** @param req 管理员。 @param body assign/merge/delete显式选择。 @returns Go操作预览。 */
    @Post("vendors/operations/preview")
    @HttpCode(200)
    @ApiOperation({ summary: "Preview vendor assignment, merge or unreferenced deletion without mutations" })
    @ApiBody({ schema: vendorOperationSchema })
    @CatalogResponse(vendorPreviewSchema)
    async vendorPreview(@Req() req: Request, @Body() body: unknown) {
        await this.admin(req);
        return this.ok(await this.vendors.preview(body));
    }
    /** @param req 管理员。 @param body 原选择及expected_version。 @returns 更新/删除ID集合。 */
    @Post("vendors/operations")
    @HttpCode(200)
    @ApiOperation({ summary: "Atomically apply a version-checked vendor operation" })
    @ApiBody({ schema: { ...vendorOperationSchema, required: ["action", "expected_version"] } })
    @CatalogResponse(operationResultSchema)
    async vendorApply(@Req() req: Request, @Body() body: unknown) {
        await this.admin(req);
        return this.ok(await this.vendors.apply(body));
    }
    /** @param req 管理员。 @param vendorId 路径主键。 @returns 供应商。 */
    @Get("vendors/:id")
    @ApiOperation({ summary: "Read a vendor with its current reference count and version" })
    @CatalogResponse(vendorSchema)
    async vendor(@Req() req: Request, @Param("id") vendorId: string) {
        await this.admin(req);
        return this.ok(await this.vendors.get(id(vendorId)));
    }
    /** @param req 管理员。 @param body name/icon/description。 @returns 实际创建记录。 */
    @Post("vendors")
    @HttpCode(200)
    @ApiOperation({ summary: "Create case-insensitively unique vendor metadata" })
    @ApiBody({ schema: { ...vendorWriteSchema, required: ["name"] } })
    @CatalogResponse(vendorSchema)
    async createVendor(@Req() req: Request, @Body() body: unknown) {
        await this.admin(req);
        return this.ok(await this.vendors.save(body, false));
    }
    /** @param req 管理员。 @param body id及可选version。 @returns 保存记录，版本过期409。 */
    @Put("vendors")
    @ApiOperation({ summary: "Update vendor metadata with optional optimistic version validation" })
    @ApiBody({ schema: { ...vendorWriteSchema, required: ["id", "name"] } })
    @CatalogResponse(vendorSchema)
    async updateVendor(@Req() req: Request, @Body() body: unknown) {
        await this.admin(req);
        return this.ok(await this.vendors.save(body, true));
    }
    /** @param req 管理员。 @param vendorId 路径主键。 @returns null；被引用时409和reference_counts。 */
    @Delete("vendors/:id")
    @ApiOperation({ summary: "Delete an unreferenced vendor; linked vendors return VENDOR_REFERENCED" })
    @CatalogResponse({ nullable: true, enum: [null] })
    async deleteVendor(@Req() req: Request, @Param("id") vendorId: string) {
        await this.admin(req);
        await this.vendors.apply({ action: "delete", vendor_ids: [id(vendorId)] }, true);
        return this.ok(null);
    }
    /** @param req 管理员。 @param type 可选类型。 @returns 持久化JSON预填组。 */
    @Get("prefill_group")
    @ApiOperation({ summary: "Read real persisted prefill groups" })
    @ApiQuery({ name: "type", required: false, type: String })
    @CatalogResponse({ type: "array", items: prefillSchema })
    async prefill(@Req() req: Request, @Query("type") type?: string) {
        await this.admin(req);
        return this.ok(await this.catalog.prefill(type));
    }
    /** @param req 管理员。 @param body name/type/items。 @returns 创建组。 */
    @Post("prefill_group")
    @HttpCode(200)
    @ApiOperation({ summary: "Create a prefill group preserving JSON items" })
    @ApiBody({ schema: { ...prefillWriteSchema, required: ["name", "type"] } })
    @CatalogResponse(prefillSchema)
    async createPrefill(@Req() req: Request, @Body() body: unknown) {
        await this.admin(req);
        return this.ok(await this.catalog.savePrefill(body, false));
    }
    /** @param req 管理员。 @param body id及更新值。 @returns 保存组。 */
    @Put("prefill_group")
    @ApiOperation({ summary: "Update a prefill group without encoding items twice" })
    @ApiBody({ schema: { ...prefillWriteSchema, required: ["id"] } })
    @CatalogResponse(prefillSchema)
    async updatePrefill(@Req() req: Request, @Body() body: unknown) {
        await this.admin(req);
        return this.ok(await this.catalog.savePrefill(body, true));
    }
    /** @param req 管理员。 @param groupId 主键。 @returns null，无历史账务删除。 */
    @Delete("prefill_group/:id")
    @ApiOperation({ summary: "Soft-delete a prefill group" })
    @CatalogResponse({ nullable: true, enum: [null] })
    async deletePrefill(@Req() req: Request, @Param("id") groupId: string) {
        await this.admin(req);
        return this.ok(await this.catalog.deletePrefill(id(groupId)));
    }
}
