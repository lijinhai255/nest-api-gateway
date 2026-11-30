import { UseFilters, ForbiddenException, Body, Controller, Delete, Get, Header, HttpCode, Param, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiHeader, ApiOperation, ApiQuery, ApiResponse, ApiTags, type SchemaObject } from '@nestjs/swagger';
import type { Request } from 'express';
import { id, integer, object, string } from '../../common/input.js';
import { AuthService } from '../auth/auth.service.js';
import {ChannelManagementAuditService} from './channel-management-audit.service.js';
import {ChannelConditionalPermissionFilter} from './channel-business-error.js';
import {ChannelAuthorizationService} from './channel-authorization.service.js';
import type {SqlTransaction} from '../../infrastructure/database/database.types.js';
import { ChannelService } from './channel.service.js';
import { ChannelOperationsService } from './channel-operations.service.js';
import { channelBaseUrls } from './channel.input.js';

/** channelSchema 描述前端需要的掩码对象；不声明或返回数据库密文字段。 */
const channelSchema: SchemaObject = {
  type: 'object', required: ['id', 'type', 'name', 'key', 'status', 'models', 'group', 'created_time', 'test_time', 'response_time', 'balance_updated_time', 'channel_info', 'setting', 'settings'],
  properties: {
    id: { type: 'integer' }, type: { type: 'integer', enum: [1, 24, 26, 45] }, name: { type: 'string' }, key: { type: 'string', example: '********', description: 'Always masked outside the proof-protected key endpoint' },
    status: { type: 'integer', enum: [0, 1, 2, 3], description: 'Go statuses: 1 enabled, 2 manually disabled, 3 automatically disabled; legacy 0 maps to 2 on writes' }, base_url: { type: 'string' }, models: { type: 'string', description: 'Comma-separated public model IDs' }, group: { type: 'string', description: 'Comma-separated configured groups' },
    priority: { type: 'integer', nullable: true, minimum: -9007199254740991, maximum: 9007199254740991 }, weight: { type: 'integer', minimum: 0, maximum: 1000000000 }, created_time: { type: 'integer', description: 'Unix seconds' }, test_time: { type: 'integer', description: 'Unix seconds; 0 if untested' }, response_time: { type: 'integer', description: 'Last successful test latency in milliseconds' },
    balance: { type: 'number', enum: [0], description: 'Balance lookup is unsupported' }, balance_updated_time: { type: 'integer' }, used_quota: { type: 'integer' },
    openai_organization: { type: 'string' }, test_model: { type: 'string' }, model_mapping: { type: 'string', description: 'JSON object mapping public IDs to upstream IDs' },
    status_code_mapping: { type: 'string' }, auto_ban: { type: 'integer' }, tag: { type: 'string' }, remark: { type: 'string' }, other: { type: 'string' }, other_info: { type: 'string' }, setting: { type: 'string', example: '{}' }, settings: { type: 'string', example: '{}' }, param_override: { type: 'string' }, header_override: { type: 'string' }, max_input_tokens: { type: 'integer', enum: [0] },
    channel_info: { type: 'object', properties: { is_multi_key: { type: 'boolean', enum: [false] }, multi_key_size: { type: 'integer', enum: [0] }, multi_key_polling_index: { type: 'integer', enum: [0] }, multi_key_mode: { type: 'string', enum: ['random'] } } },
  },
};
/** channelInput 只描述实际可执行的编辑字段；非空未实现选项明确返回 501。 */
const channelInput: SchemaObject = {
  type: 'object', properties: {
    type: { type: 'integer', enum: [1, 24, 26, 45] }, name: { type: 'string', maxLength: 128 }, key: { type: 'string', maxLength: 16384, format: 'password', description: 'Required on creation; omitted or empty string preserves key; explicit ******** is a literal replacement' },
    base_url: { type: 'string', description: 'HTTP(S) API prefix; exact host must appear in CHANNEL_ALLOWED_HOSTS' }, models: { type: 'string', maxLength: 32768, description: 'Comma-separated model IDs, at most 1000 unique entries' }, group: { type: 'string', description: 'Comma-separated configured groups' },
    status: { type: 'integer', enum: [0, 1, 2], default: 1 }, priority: { type: 'integer', nullable: true, minimum: -9007199254740991, maximum: 9007199254740991, default: 0 }, model_mapping: { type: 'string', description: 'JSON object of public-to-upstream model names' }, test_model: { type: 'string' }, tag: { type: 'string' }, remark: { type: 'string', maxLength: 4096 },
    param_override: { type: 'string', description: 'JSON generation overrides, including thinking and top-level operations.delete; model/messages/budget changes are rejected' },
    auto_ban: { type: 'integer', enum: [0, 1], default: 1, description: 'Automatically disable on confirmed upstream 401/403 only; network/429/5xx do not disable' },
    setting: { type: 'string', description: 'JSON object; supported system prompt and request_plugins bindings execute. Proxy, TLS bypass and task/provider plugin hosts remain unsupported (501)' }, settings: { type: 'string', description: 'JSON object; active provider-specific options are unsupported (501)' },
  },
};

/**
 * 创建管理端统一信封的 OpenAPI schema。
 * @param data 本路由实际返回的业务结构。
 * @returns 含 success、message、data 的响应描述。
 */
function envelope(data: SchemaObject): SchemaObject {
  return { type: 'object', required: ['success', 'message', 'data'], properties: { success: { type: 'boolean', enum: [true] }, message: { type: 'string' }, data } };
}

/** Admin资源授权渠道HTTP入口；每次操作重新校验当前会话和用户角色。 */
@ApiTags('Channels')
@ApiBearerAuth('session')
@ApiResponse({ status: 401, description: 'Management session Bearer required; API keys do not grant management access' })
@ApiResponse({ status: 403, description: 'Current Admin role and declared channel resource permission; key reads additionally require Root and a single-use context-bound proof' })
@ApiResponse({ status: 501, description: 'Unsupported provider/mode, proxy, TLS bypass, custom headers, task/provider plugin or other unimplemented capability' })
@UseFilters(new ChannelConditionalPermissionFilter())
@Controller('api/channel')
export class ChannelsController {
  /**
   * 注入管理授权和渠道服务，不在控制器直接访问数据库或主密钥。
   * @param auth 管理端会话、角色和 proof 校验。
   * @param channels 渠道业务与上游协议入口。
   * @param operations 优先级和批量管理事务。
   */
  constructor(private readonly auth: AuthService, private readonly channels: ChannelService, private readonly operations: ChannelOperationsService, private readonly management:ChannelAuthorizationService,private readonly audit:ChannelManagementAuditService) {}

  /** @param req 真实凭证请求。 @param minimum 宿主固定Admin/Root最低角色。 @returns 入场身份；锁内还要重验。 */
  private async identity(req:Request,minimum=10){const identity=await this.auth.requireUser(req,minimum);if(identity.user.role<minimum)throw new ForbiddenException({code:'AUTH_INSUFFICIENT_PRIVILEGE',message:'Unauthorized, insufficient privileges'});return identity;}

  /** @param req 原credential请求。 @param work 同client只读回调。 @returns 当前read权限交易结果。 */
  private async read<T>(req:Request,work:(client:SqlTransaction)=>Promise<T>):Promise<T>{const identity=await this.identity(req);return this.management.run(identity,[{resource:'channel',action:'read'}],({client})=>work(client),{go:'shared'});}

  /** @param req 实际HTTP请求。 @param work 锁外有界网络。 @returns 客户端取消可中断的结果。 */
  private async cancelled<T>(req:Request,work:(signal:AbortSignal)=>Promise<T>):Promise<T>{const controller=new AbortController();const abort=()=>controller.abort();const close=()=>{if(!req.res?.writableEnded)abort();};req.once('aborted',abort);req.res?.once('close',close);if(req.aborted)abort();try{return await work(controller.signal);}finally{req.off('aborted',abort);req.res?.off('close',close);}}

  /**
   * 分页列出掩码渠道，兼容前端状态/类型/模型筛选。
   * @param req 当前管理端 Bearer 请求。
   * @param query 前端分页和筛选字段。
   * @returns 前端列表信封。
   */
  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'List channels with masked keys (current resource permission)' })
  @ApiQuery({ name: 'p', required: false, type: Number })
  @ApiQuery({ name: 'page_size', required: false, type: Number })
  @ApiQuery({ name: 'status', required: false, enum: ['enabled', 'disabled'] })
  @ApiQuery({ name: 'type', required: false, type: Number })
  @ApiQuery({ name: 'group', required: false, type: String })
  @ApiResponse({ status: 200, schema: envelope({ type: 'object', properties: { items: { type: 'array', items: channelSchema }, total: { type: 'integer' }, page: { type: 'integer' }, page_size: { type: 'integer' }, type_counts: { type: 'object', additionalProperties: { type: 'integer' } } } }) })
  async list(@Req() req: Request, @Query() query: Record<string, string>) { return { success: true, message: '', data: await this.read(req,client=>this.channels.list(query,client)) }; }

  /**
   * 搜索渠道名称或模型，使用与列表相同的权限和分页。
   * @param req 当前管理端 会话请求。
   * @param query keyword/model 与列表参数。
   * @returns 掩码搜索结果。
   */
  @Get('search')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Search channels by keyword, model and filters (current resource permission)' })
  @ApiQuery({ name: 'keyword', required: false, type: String })
  @ApiQuery({ name: 'model', required: false, type: String })
  @ApiResponse({ status: 200, schema: envelope({ type: 'object', properties: { items: { type: 'array', items: channelSchema }, total: { type: 'integer' }, page: { type: 'integer' }, page_size: { type: 'integer' } } }) })
  async search(@Req() req: Request, @Query() query: Record<string, string>) { return this.list(req, query); }

  /**
   * 返回当前实际支持厂商的官方默认前缀；不会放宽部署白名单。
   * @param req 当前管理端 会话请求。
   * @returns type=1 的默认 URL 映射。
   */
  @Get('default_base_urls')
  @ApiOperation({ summary: 'Read supported channel default API prefixes (current resource permission)' })
  @ApiResponse({ status: 200, schema: envelope({ type: 'object', properties: { '1': { type: 'string', example: 'https://api.openai.com/v1' } } }) })
  async defaults(@Req() req: Request) { return { success: true, message: '', data: await this.read(req,async()=>channelBaseUrls) }; }

  /**
   * 返回启用渠道支持的模型对象列表，不依赖独立价格目录。
   * @param req 当前管理端 会话请求。
   * @returns [{id}] 结构的真实可路由公开模型。
   */
  @Get('models')
  @ApiOperation({ summary: 'List configured routable public model objects (current resource permission)' })
  @ApiResponse({ status: 200, schema: envelope({ type: 'array', items: { type: 'object', properties: { id: { type: 'string' } } } }) })
  async models(@Req() req: Request) { return { success: true, message: '', data: (await this.read(req,client=>this.channels.listModels('default',client))).map(model=>({id:model})) }; }

  /**
   * 返回启用渠道的唯一公开模型 ID。
   * @param req 当前管理端 会话请求。
   * @returns 字符串模型列表。
   */
  @Get('models_enabled')
  @ApiOperation({ summary: 'List enabled public model IDs (current resource permission)' })
  @ApiResponse({ status: 200, schema: envelope({ type: 'array', items: { type: 'string' } }) })
  async enabledModels(@Req() req: Request) { return { success: true, message: '', data: await this.read(req,client=>this.channels.listModels('default',client)) }; }

  /**
   * 已授权操作者显式发起实时上游模型查询。
   * @param req 当前管理端 会话请求。
   * @param channelId URL 中的渠道主键文本。
   * @returns 真实上游字符串模型列表；失败返回 502。
   */
  @Get('fetch_models/:id')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Fetch live upstream model IDs for a channel (current resource permission)' })
  @ApiResponse({ status: 200, schema: envelope({ type: 'array', items: { type: 'string' } }) })
  @ApiResponse({ status: 502, description: 'Upstream model discovery failed; secrets and upstream details are redacted' })
  async fetchModels(@Req() req: Request, @Param('id') channelId: string) { const identity=await this.identity(req);return {success:true,message:'',data:await this.cancelled(req,signal=>this.channels.fetchModels(id(channelId),identity,signal))}; }

  /**
   * 已授权操作者显式运行小输出量非流式上游测试，操作会消耗渠道上游额度。
   * @param req 当前管理端 会话请求。
   * @param channelId URL 渠道主键。
   * @param query 可选模型名，端点仅支持 chat_completions，stream 仅支持 false。
   * @returns 实测秒数与毫秒耗时，不伪造成功。
   */
  @Get('test/:id')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Run an actual non-stream chat test, max_tokens=8; consumes upstream usage (current resource permission)' })
  @ApiQuery({ name: 'model', required: false, type: String })
  @ApiResponse({ status: 200, schema: { type: 'object', properties: { success: { type: 'boolean' }, message: { type: 'string' }, time: { type: 'number', description: 'Measured seconds' }, data: { type: 'object', properties: { response_time: { type: 'integer', description: 'Measured milliseconds' } } } } } })
  @ApiResponse({ status: 502, description: 'Actual upstream call or response validation failed; no success is recorded' })
  async test(@Req() req: Request, @Param('id') channelId: string, @Query() query: Record<string, string>) { const identity=await this.identity(req);return this.cancelled(req,signal=>this.channels.test(id(channelId),query,identity,signal)); }

  /**
   * 创建一个 OpenAI 兼容单密钥渠道。
   * @param req 当前管理端 会话请求。
   * @param body 前端 single 包装与渠道配置。
   * @returns 新增渠道主键数组。
   */
  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Create one encrypted single-key OpenAI, Gemini, Zhipu v4 or VolcEngine channel (current resource permission)' })
  @ApiBody({ schema: { type: 'object', required: ['mode', 'channel'], properties: { mode: { type: 'string', enum: ['single'] }, channel: { ...channelInput, required: ['type', 'name', 'key', 'models'] } } } })
  @ApiResponse({ status: 200, schema: envelope({ type: 'object', properties: { ids: { type: 'array', items: { type: 'integer' } } } }) })
  async create(@Req() req: Request, @Body() body: unknown) { const identity=await this.identity(req);return {success:true,message:'',data:await this.audit.run(req,'/api/channel/',identity,()=>this.channels.create(object(body),identity))}; }

  /**
   * 更新渠道可编辑字段；空 key 保留现有密文。
   * @param req 当前管理端 会话请求。
   * @param body 包含 id 的部分渠道字段。
   * @returns 更新后的掩码渠道。
   */
  @Put()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Update channel; omitted or blank key preserves credential (current resource permission)' })
  @ApiBody({ schema: { ...channelInput, required: ['id'], properties: { ...Object.fromEntries(Object.entries(channelInput.properties??{}).filter(([field])=>field!=='status')), id: { type: 'integer', minimum: 1 } } } })
  @ApiResponse({ status: 200, schema: envelope(channelSchema) })
  async update(@Req() req: Request, @Body() body: unknown) { const identity=await this.identity(req),input=object(body);return{success:true,message:'',data:await this.audit.run(req,'/api/channel/',identity,()=>this.channels.update(integer(input.id,0,1),input,identity))}; }

  /**
   * 改变渠道启用状态，禁用后不会再被新请求选中。
   * @param req 当前管理端 会话请求。
   * @param channelId URL 主键。
   * @param body 包含 0/1 status 的请求。
   * @returns true 表示数据库已更新。
   */
  @Post(':id/status')
  @HttpCode(200)
  @ApiOperation({ summary: 'Enable or disable channel immediately (current resource permission)' })
  @ApiBody({ schema: { type: 'object', required: ['status'], properties: { status: { type: 'integer', enum: [0, 1, 2] } } } })
  @ApiResponse({ status: 200, schema: envelope({ type: 'boolean' }) })
  async status(@Req() req: Request, @Param('id') channelId: string, @Body() body: unknown) { const identity=await this.identity(req);return{success:true,message:'',data:await this.audit.run(req,'/api/channel/:id/status',identity,()=>this.channels.setStatus(id(channelId),object(body).status,identity),changed=>({action:'channel.status_update',params:{id:id(channelId),status:object(body).status,changed}}))}; }

  /**
   * 消费精确绑定当前渠道的单次 proof 后返回明文密钥。
   * @param req 当前 root Bearer 与 X-Security-Proof。
   * @param channelId URL 主键，同时作为 proof context 的 channel_id。
   * @returns 仅本次授权查看的密钥，响应禁止缓存。
   */
  @Post(':id/key')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Reveal key using single-use channel.key.read proof bound to channel_id (Root only)' })
  @ApiHeader({ name: 'X-Security-Proof', required: true, description: '60-second proof from POST /api/verify with scope channel.key.read and context {channel_id}' })
  @ApiResponse({ status: 200, schema: envelope({ type: 'object', properties: { key: { type: 'string' } } }) })
  async key(@Req() req: Request, @Param('id') channelId: string) { const identity=await this.identity(req,100);return{success:true,message:'',data:await this.audit.run(req,'/api/channel/:id/key',identity,async()=>{const target=id(channelId),verified=await this.auth.consumeProof(req,'channel.key.read',{channel_id:target});return this.channels.revealKey(target,verified);})}; }

  /**
   * 查询当前实际执行的重试和自动禁用策略。
   * @param req 当前管理端会话。
   * @param query 可选auto_ban布尔文本。
   * @returns 当前策略信封。
   */
  @Get('ops')
  @ApiOperation({ summary: 'Read actual channel operations policy (current resource permission)' })
  @ApiQuery({ name: 'auto_ban', required: false, type: Boolean })
  @ApiResponse({ status: 200, schema: envelope({ type: 'object', properties: { retry_times: { type: 'integer' }, request_policy: { type: 'object', properties: { automatic_disable: { type: 'boolean' }, source: { type: 'string' } } } } }) })
  async ops(@Req() req: Request, @Query() query: Record<string, string>) { return{success:true,message:'',data:await this.read(req,client=>this.operations.ops(query,client))}; }

  /**
   * 查询全局优先级快照和revision。
   * @param req 当前管理端会话。
   * @returns 无凭证快照。
   */
  @Get('priority/order')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Read complete Go-compatible channel priority snapshot (current resource permission)' })
  @ApiResponse({ status: 200, schema: envelope({ type: 'object', properties: { revision: { type: 'string' }, items: { type: 'array', items: { type: 'object', properties: { id: { type: 'integer' }, priority: { type: 'integer', nullable: true } } } }, changes: { type: 'array', items: { type: 'object' } } } }) })
  async priority(@Req() req: Request) { return{success:true,message:'',data:await this.read(req,client=>this.operations.priorityOrder(client))}; }

  /**
   * 优先级预览、提交或撤销；前端必须提交完整revision。
   * @param req 当前管理端会话。
   * @param body Go PriorityMove请求。
   * @returns 新快照与changes，过时版本返回409。
   */
  @Post('priority/reorder')
  @HttpCode(200)
  @ApiOperation({ summary: 'Preview, commit or undo priorities with optimistic revision (current resource permission)' })
  @ApiBody({ schema: { type: 'object', required: ['revision'], properties: { revision: { type: 'string' }, id: { type: 'integer' }, target_id: { type: 'integer' }, position: { type: 'string', enum: ['before', 'after', 'same'] }, preview: { type: 'boolean' }, restore: { type: 'array', items: { type: 'object', required: ['id', 'previous', 'priority'], properties: { id: { type: 'integer' }, previous: { type: 'integer', nullable: true }, priority: { type: 'integer', nullable: true } } } } } } })
  @ApiResponse({ status: 200, schema: envelope({ type: 'object', additionalProperties: true }) })
  @ApiResponse({ status: 409, description: 'Snapshot revision or undo previous priority is stale; no writes committed' })
  async reorder(@Req() req: Request, @Body() body: unknown) { const identity=await this.identity(req);return{success:true,message:'',data:await this.audit.run(req,'/api/channel/priority/reorder',identity,()=>this.operations.reorder(object(body),identity))}; }

  /**
   * 从未保存草稿发现真实上游模型。
   * @param req 当前管理端会话。
   * @param body 类型、地址、密钥或可复用凭证的channel_id。
   * @returns 有界上游模型列表。
   */
  @Post('fetch_models')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Discover upstream models from an unsaved channel draft (current resource permission)' })
  @ApiBody({ schema: { type: 'object', properties: { type: { type: 'integer', enum: [1, 24, 26, 45] }, base_url: { type: 'string' }, key: { type: 'string', format: 'password' }, channel_id: { type: 'integer' } } } })
  @ApiResponse({ status: 200, schema: envelope({ type: 'array', items: { type: 'string' } }) })
  async draftModels(@Req() req: Request, @Body() body: unknown) { const identity=await this.identity(req);return{success:true,message:'',data:await this.audit.run(req,'/api/channel/fetch_models',identity,()=>this.cancelled(req,signal=>this.channels.fetchDraftModels(object(body),identity,signal)))}; }

  /**
   * 原子批量启停；未找到任一ID则回滚。
   * @param req 当前管理端会话。
   * @param body ids及status。
   * @returns 实际修改数量。
   */
  @Post('status/batch')
  @HttpCode(200)
  @ApiOperation({ summary: 'Atomically change status for all selected channels (current resource permission)' })
  @ApiBody({ schema: { type: 'object', required: ['ids', 'status'], properties: { ids: { type: 'array', minItems: 1, maxItems: 1000, items: { type: 'integer' } }, status: { type: 'integer', enum: [0, 1, 2] } } } })
  @ApiResponse({ status: 200, schema: envelope({ type: 'integer' }) })
  async batchStatus(@Req() req: Request, @Body() body: unknown) { const identity=await this.identity(req);return{success:true,message:'',data:await this.audit.run(req,'/api/channel/status/batch',identity,()=>this.operations.batch(object(body),'status',identity),count=>({action:'channel.status_update_batch',params:{count,total:(object(body).ids as unknown[]).length,status:object(body).status}}))}; }

  /**
   * 批量删除精确ID，保留历史账务。
   * @param req 当前管理端会话。
   * @param body ids列表。
   * @returns 实际删除数量。
   */
  @Post('batch')
  @HttpCode(200)
  @ApiOperation({ summary: 'Atomically delete selected channels (current resource permission)' })
  @ApiBody({ schema: { type: 'object', required: ['ids'], properties: { ids: { type: 'array', minItems: 1, maxItems: 1000, items: { type: 'integer' } } } } })
  @ApiResponse({ status: 200, schema: envelope({ type: 'integer' }) })
  async batchDelete(@Req() req: Request, @Body() body: unknown) { const identity=await this.identity(req);return{success:true,message:'',data:await this.audit.run(req,'/api/channel/batch',identity,()=>this.operations.batch(object(body),'delete',identity),count=>({action:'channel.delete_batch',params:{count}}))}; }

  /**
   * 批量设置或清空标签。
   * @param req 当前管理端会话。
   * @param body ids和tag。
   * @returns 实际修改数量。
   */
  @Post('batch/tag')
  @HttpCode(200)
  @ApiOperation({ summary: 'Atomically assign tag to selected channels (current resource permission)' })
  @ApiBody({ schema: { type: 'object', required: ['ids', 'tag'], properties: { ids: { type: 'array', minItems: 1, maxItems: 1000, items: { type: 'integer' } }, tag: { type: 'string', maxLength: 128 } } } })
  @ApiResponse({ status: 200, schema: envelope({ type: 'integer' }) })
  async batchTag(@Req() req: Request, @Body() body: unknown) { const identity=await this.identity(req);return{success:true,message:'',data:await this.audit.run(req,'/api/channel/batch/tag',identity,()=>this.operations.batch(object(body),'tag',identity),()=>({action:'channel.tag_batch_set',params:{count:(object(body).ids as unknown[]).length}}))}; }

  /**
   * 删除所有禁用渠道。
   * @param req 当前管理端会话。
   * @returns 实际删除数量。
   */
  @Delete('disabled')
  @ApiOperation({ summary: 'Delete all disabled channels without deleting historical billing (current resource permission)' })
  @ApiResponse({ status: 200, schema: envelope({ type: 'integer' }) })
  async deleteDisabled(@Req() req: Request) { const identity=await this.identity(req);return{success:true,message:'',data:await this.audit.run(req,'/api/channel/disabled',identity,()=>this.operations.deleteDisabled(identity),count=>({action:'channel.delete_disabled',params:{count}}))}; }

  /**
   * 复制渠道及加密凭证。
   * @param req 当前管理端会话。
   * @param channelId 源渠道主键。
   * @param query suffix/reset_balance。
   * @returns 新ID，不含凭证。
   */
  @Post('copy/:id')
  @HttpCode(200)
  @ApiOperation({ summary: 'Copy channel including encrypted credential; reset balance by default (current resource permission)' })
  @ApiResponse({ status: 200, schema: envelope({ type: 'object', properties: { id: { type: 'integer' } } }) })
  async copy(@Req() req: Request, @Param('id') channelId: string, @Query() query: Record<string, string>) { const identity=await this.identity(req);return{success:true,message:'',data:await this.audit.run(req,'/api/channel/copy/:id',identity,()=>this.operations.copy(id(channelId),query,identity))}; }

  /**
   * 返回标签的最长模型列表，与Go原接口保持一致。
   * @param req 当前管理端会话。
   * @param tag 标签名。
   * @returns CSV模型字符串。
   */
  @Get('tag/models')
  @ApiOperation({ summary: 'Read the largest model list among channels with this tag (current resource permission)' })
  @ApiQuery({ name: 'tag', required: true, type: String })
  @ApiResponse({ status: 200, schema: envelope({ type: 'string' }) })
  async tagModels(@Req() req: Request, @Query('tag') tag: string) { return{success:true,message:'',data:await this.read(req,client=>this.operations.tagModels(tag,client))}; }

  /**
   * 手动禁用同标签渠道，使用Go状态2。
   * @param req 当前管理端会话。
   * @param body tag标签。
   * @returns 实际更新数量。
   */
  @Post('tag/disabled')
  @HttpCode(200)
  @ApiOperation({ summary: 'Manually disable all channels with a tag (current resource permission)' })
  @ApiBody({ schema: { type: 'object', required: ['tag'], properties: { tag: { type: 'string' } } } })
  @ApiResponse({ status: 200, schema: envelope({ type: 'integer' }) })
  async disableTag(@Req() req: Request, @Body() body: unknown) { const identity=await this.identity(req);return{success:true,message:'',data:await this.audit.run(req,'/api/channel/tag/disabled',identity,()=>this.operations.tagStatus(string(object(body),'tag'),2,identity),()=>({action:'channel.tag_disable',params:{tag:object(body).tag}}))}; }

  /**
   * 启用同标签渠道。
   * @param req 当前管理端会话。
   * @param body tag标签。
   * @returns 实际更新数量。
   */
  @Post('tag/enabled')
  @HttpCode(200)
  @ApiOperation({ summary: 'Enable all channels with a tag (current resource permission)' })
  @ApiBody({ schema: { type: 'object', required: ['tag'], properties: { tag: { type: 'string' } } } })
  @ApiResponse({ status: 200, schema: envelope({ type: 'integer' }) })
  async enableTag(@Req() req: Request, @Body() body: unknown) { const identity=await this.identity(req);return{success:true,message:'',data:await this.audit.run(req,'/api/channel/tag/enabled',identity,()=>this.operations.tagStatus(string(object(body),'tag'),1,identity),()=>({action:'channel.tag_enable',params:{tag:object(body).tag}}))}; }

  /**
   * 原子编辑同标签渠道的基础路由字段。
   * @param req 当前管理端会话。
   * @param body 前端TagOperationParams。
   * @returns 实际更新数量。
   */
  @Put('tag')
  @ApiOperation({ summary: 'Atomically edit tag, model mapping, groups, priority or weight (current resource permission)' })
  @ApiBody({ schema: { type: 'object', required: ['tag'], properties: { tag: { type: 'string' }, new_tag: { type: 'string' }, priority: { type: 'integer', nullable: true }, weight: { type: 'integer', minimum: 0 }, models: { type: 'string' }, groups: { type: 'string' }, model_mapping: { type: 'string' } } } })
  @ApiResponse({ status: 200, schema: envelope({ type: 'integer' }) })
  async editTag(@Req() req: Request, @Body() body: unknown) { const identity=await this.identity(req);return{success:true,message:'',data:await this.audit.run(req,'/api/channel/tag',identity,()=>this.operations.editTag(object(body),identity),()=>({action:'channel.tag_edit',params:{tag:object(body).tag}}))}; }

  /**
   * 检查直接派生路由配置，不声称重建不存在的缓存表。
   * @param req 当前管理端会话。
   * @returns 实际有效/异常渠道数。
   */
  @Post('fix')
  @HttpCode(200)
  @ApiOperation({ summary: 'Verify source-derived routing consistency; this gateway has no abilities cache (current resource permission)' })
  @ApiResponse({ status: 200, schema: envelope({ type: 'object', properties: { success: { type: 'integer' }, fails: { type: 'integer' } } }) })
  async fix(@Req() req: Request) { const identity=await this.identity(req);return{success:true,message:'',data:await this.audit.run(req,'/api/channel/fix',identity,()=>this.operations.verifyRouting(identity))}; }

  /**
   * 读取单个渠道的完整掩码资料。
   * @param req 当前管理端 会话请求。
   * @param channelId URL 主键。
   * @returns 前端渠道对象，不含明文或密文。
   */
  @Get(':id')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Read a channel with masked key (current resource permission)' })
  @ApiResponse({ status: 200, schema: envelope(channelSchema) })
  async get(@Req() req: Request, @Param('id') channelId: string) { return{success:true,message:'',data:await this.read(req,client=>this.channels.get(id(channelId),client))}; }

  /**
   * 删除已授权操作者指定的渠道。
   * @param req 当前管理端 会话请求。
   * @param channelId URL 主键。
   * @returns 数据库删除完成的成功信封。
   */
  @Delete(':id')
  @ApiOperation({ summary: 'Delete one channel (current resource permission)' })
  @ApiResponse({ status: 200, schema: { type: 'object', properties: { success: { type: 'boolean' }, message: { type: 'string' } } } })
  async delete(@Req() req: Request, @Param('id') channelId: string) { const identity=await this.identity(req);await this.audit.run(req,'/api/channel/:id',identity,()=>this.channels.delete(id(channelId),identity));return{success:true,message:''}; }
}
