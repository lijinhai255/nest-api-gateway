import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, Param, Post, Put, Query, Req, Res, UseFilters } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import {ChannelManagementAuditService} from '../channels/channel-management-audit.service.js';
import {ChannelAuthorizationService} from '../channels/channel-authorization.service.js';
import { AuthService } from '../auth/auth.service.js';
import { ApiErrorFilter } from '../../common/api-error.filter.js';
import { object, string } from '../../common/input.js';
import { PluginsService } from './plugins.service.js';
import { PluginResponse } from './plugins.schemas.js';
import { TaskHistoryService } from '../task-runtime/task-history.service.js';

/** 插件管理与任务列表严格对齐Go角色边界；root操作包含源码，普通admin仅绑定选项。 */
@ApiTags('Plugins and task history') @ApiBearerAuth('session') @UseFilters(ApiErrorFilter) @Controller('api')
export class PluginsController {
 /** @param auth 每次请求认证。 @param plugins 真实插件管理。 @param history 历史列表。 */
 constructor(private readonly auth: AuthService, private readonly plugins: PluginsService, private readonly history: TaskHistoryService,private readonly management:ChannelAuthorizationService,private readonly audit:ChannelManagementAuditService) {}
 /** @param req 原Root管理请求。 @returns 源RootAuth角色检查后的身份，交易提交前仍会重验。 */
 private async root(req:Request){const identity=await this.auth.requireUser(req,100);if(identity.user.role<100)throw new ForbiddenException({code:'AUTH_INSUFFICIENT_PRIVILEGE',message:'Unauthorized, insufficient privileges'});return identity;}
 /** @param req 管理员会话。 @returns 经过验证的身份。 */
 private async admin(req: Request) { const context = await this.auth.requireUser(req,10); if (context.user.role < 10) throw new ForbiddenException({code:'AUTH_INSUFFICIENT_PRIVILEGE',message:'Unauthorized, insufficient privileges'}); return context; }
 /** @param data 实际数据。 @returns Go成功信封。 */ private ok(data: unknown) { return { success: true, message: '', data }; }
 /** @param req root会话。 @returns 所有工厂/override和真实能力状态。 */
 @Get('plugin/task') @ApiOperation({ summary: 'List actual factory and installed plugin versions and runtime availability' })
 @PluginResponse('list')
 async list(@Req() req: Request) { await this.root(req); return this.ok(await this.plugins.registry.list()); }
 /** @param req root会话。 @param body 原始源码、可选摘要/图标/启用。 @returns 已保存版本。 */
 @Post('plugin/task') @HttpCode(200) @ApiOperation({ summary: 'Compile and install versioned JavaScript in an isolated QuickJS process' })
 @ApiBody({ schema: { type: 'object', required: ['source'], properties: { source: { type: 'string' }, remark: { type: 'string' }, enabled: { type: 'boolean' }, sourceSha256: { type: 'string' }, marketplaceIndexUrl: { type: 'string' }, icon: { type: 'string' } } } })
 @PluginResponse('detail')
 async upload(@Req() req: Request, @Body() body: unknown) { const identity=await this.root(req); return this.ok(await this.audit.run(req,'/api/plugin/task',identity,()=>this.plugins.upload(body,identity))); }
 /** @param req root会话。 @param body 与POST相同的源码版本。 @returns 真实保存结果。 */
 @Put('plugin/task') @ApiOperation({ summary: 'Install or update a plugin version without replacing different bytes under the same version' })
 @PluginResponse('detail')
 async update(@Req() req: Request, @Body() body: unknown) { const identity=await this.root(req); return this.ok(await this.audit.run(req,'/api/plugin/task',identity,()=>this.plugins.upload(body,identity))); }
 /** @param req root会话。 @returns 本进程实际编译/来源revision，不伪造多节点同步。 */
 @Get('plugin/task/runtime/status') @ApiOperation({ summary: 'Read actual local plugin runtime and database revision' })
 @PluginResponse('runtime')
 async runtime(@Req() req: Request) { await this.root(req); return this.ok(await this.plugins.registry.runtime()); }
 /** @param req root会话。 @returns 真实市场目录配置。 */
 @Get('plugin/task/marketplace/sources') @ApiOperation({ summary: 'Read configured marketplace sources' })
 @PluginResponse('sources')
 async sources(@Req() req: Request) { await this.root(req); return this.ok(await this.plugins.sources()); }
 /** @param req root会话。 @param body 明确允许主机的来源列表。 @returns 已持久列表。 */
 @Put('plugin/task/marketplace/sources') @ApiOperation({ summary: 'Save marketplace source URLs constrained by deployment host allowlist' })
 @PluginResponse('sources')
 async saveSources(@Req() req: Request, @Body() body: unknown) { const identity=await this.root(req); return this.ok(await this.audit.run(req,'/api/plugin/task/marketplace/sources',identity,()=>this.plugins.saveSources(body,identity))); }
 /** @param req root会话。 @param key 插件键。 @returns 数据库override版本；无则空数组。 */
 @Get('plugin/task/:key/versions') @ApiOperation({ summary: 'List persisted override versions' })
 @PluginResponse('versions')
 async versions(@Req() req: Request, @Param('key') key: string) { await this.root(req); return this.ok(await this.plugins.versions(key)); }
 /** @param req root会话。 @param key 插件键。 @param version 版本。 @param res 图片响应，CSP禁止SVG脚本与外部加载。 @returns 实际图标字节，无图404。 */
 @Get('plugin/task/:key/icon') @ApiResponse({ status: 200, description: 'Actual PNG/SVG sidecar bytes; sandboxed CSP' })
 async icon(@Req() req: Request, @Param('key') key: string, @Query('version') version: string | undefined, @Res() res: Response) { await this.root(req); const plugin = await this.plugins.registry.get(key, version); if (!plugin.icon) { res.sendStatus(404); return; } const match = /^data:([^;]+);base64,(.*)$/u.exec(plugin.icon)!; res.setHeader('Content-Type', match[1]!); res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox"); res.send(Buffer.from(match[2]!, 'base64')); }
 /** @param req root会话。 @param key 插件键。 @param body 目标版本。 @returns 已切换记录。 */
 @Post('plugin/task/:key/activate') @HttpCode(200) @ApiOperation({ summary: 'Atomically activate one persisted version' })
 @PluginResponse('nil')
 async activate(@Req() req: Request, @Param('key') key: string, @Body() body: unknown) { const identity=await this.root(req); return this.ok(await this.audit.run(req,'/api/plugin/task/:key/activate',identity,()=>this.plugins.activate(key,string(object(body),'version',undefined,64),identity))); }
 /** @param req root会话。 @param key 插件键。 @param body enabled布尔。 @param cascade 解除/停用引用渠道。 @param force 允许已有任务持有旧快照。 @returns Go成功或引用冲突业务信封。 */
 @Post('plugin/task/:key/status') @HttpCode(200) @ApiOperation({ summary: 'Enable or disable a plugin with actual reference protection and optional cascade' })
 @PluginResponse('status', true)
 async status(@Req() req: Request, @Param('key') key: string, @Body() body: unknown, @Query('cascade') cascade?: string, @Query('force') force?: string) { const identity=await this.root(req); return this.audit.run(req,'/api/plugin/task/:key/status',identity,()=>this.plugins.status(key,object(body).enabled,cascade==='true',force==='true',identity)); }
 /** @param req root会话。 @param key 插件键。 @param body hook/member/args。 @returns 真实QuickJS执行JSON值。 */
 @Post('plugin/task/:key/dryrun') @HttpCode(200) @ApiOperation({ summary: 'Execute an actual exported hook with bounded CPU, heap and process lifetime; no network' })
 @PluginResponse('dryrun')
 async dryrun(@Req() req: Request, @Param('key') key: string, @Body() body: unknown) { const identity=await this.root(req); return this.ok(await this.audit.run(req,'/api/plugin/task/:key/dryrun',identity,()=>this.plugins.dryrun(key,body))); }
 /** @param req root会话。 @param key 插件键。 @param version override版本。 @param force 明确引用覆盖。 @returns Go业务信封，工厂不可删除。 */
 @Delete('plugin/task/:key/versions/:version') @ApiOperation({ summary: 'Remove an installed version and promote the newest remaining override' })
 @PluginResponse('nil', true)
 async remove(@Req() req: Request, @Param('key') key: string, @Param('version') version: string, @Query('force') force?: string) { const identity=await this.root(req); return this.audit.run(req,'/api/plugin/task/:key/versions/:version',identity,()=>this.plugins.remove(key,version,force==='true',identity)); }
 /** @param req root会话。 @param key 插件键。 @param version 可选历史版本。 @returns 源码及实际清单。 */
 @Get('plugin/task/:key') @ApiOperation({ summary: 'Read original source and compiled manifest for a factory or installed version' })
 @PluginResponse('detail')
 async detail(@Req() req: Request, @Param('key') key: string, @Query('version') version?: string) { await this.root(req); return this.ok(await this.plugins.detail(key, version)); }
 /** @param req 管理员会话。 @returns 真正可执行插件的绑定选项，不列空壳运行时。 */
 @Get('task_plugin_options') @ApiOperation({ summary: 'Read only plugin parts that the current host can execute' })
 @PluginResponse('options')
 async options(@Req() req: Request) { const identity=await this.auth.requireUser(req,10);return this.ok(await this.management.run(identity,[{resource:'task_plugin',action:'bind'}],async({client})=>this.plugins.registry.bindOptions(await this.plugins.registry.options(client),client),{go:'shared'})); }
 /** @param req 用户会话。 @param query Go任务筛选。 @returns 仅本人任务，忽略客户端user_id/channel提权。 */
 @Get('task/self') @ApiOperation({ summary: 'Read the signed-in user task history with private state and raw data omitted' })
 @PluginResponse('tasks')
 async selfTasks(@Req() req: Request, @Query() query: Record<string, string>) { const context = await this.auth.requireUser(req); return this.ok(await this.history.list(query, context.user, true)); }
 /** @param req 管理员会话。 @param query Go任务筛选。 @returns 全站任务分页，root/admin信息按角色投影。 */
 @Get('task') @ApiOperation({ summary: 'Read administrator task history with role-limited provenance' })
 @PluginResponse('tasks')
 async tasks(@Req() req: Request, @Query() query: Record<string, string>) { const context = await this.admin(req); return this.ok(await this.history.list(query, context.user, false)); }
}
