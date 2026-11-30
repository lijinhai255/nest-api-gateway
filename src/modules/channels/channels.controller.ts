import { Body, Controller, Delete, Get, Header, HttpCode, Param, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiHeader, ApiOperation, ApiQuery, ApiResponse, ApiTags, type SchemaObject } from '@nestjs/swagger';
import type { Request } from 'express';
import { id, integer, object } from '../../common/input.js';
import { AuthService } from '../auth/auth.service.js';
import { ChannelService } from './channel.service.js';

/** channelSchema 描述前端需要的掩码对象；不声明或返回数据库密文字段。 */
const channelSchema: SchemaObject = {
  type: 'object', required: ['id', 'type', 'name', 'key', 'status', 'models', 'group', 'created_time', 'test_time', 'response_time', 'balance_updated_time', 'channel_info', 'setting', 'settings'],
  properties: {
    id: { type: 'integer' }, type: { type: 'integer', enum: [1] }, name: { type: 'string' }, key: { type: 'string', example: '********', description: 'Always masked outside the proof-protected key endpoint' },
    status: { type: 'integer', enum: [0, 1, 2], description: '0 manually disabled, 1 enabled, 2 automatically disabled after explicit upstream 401/403' }, base_url: { type: 'string' }, models: { type: 'string', description: 'Comma-separated public model IDs' }, group: { type: 'string', enum: ['default'] },
    priority: { type: 'integer' }, weight: { type: 'integer', enum: [0] }, created_time: { type: 'integer', description: 'Unix seconds' }, test_time: { type: 'integer', description: 'Unix seconds; 0 if untested' }, response_time: { type: 'integer', description: 'Last successful test latency in milliseconds' },
    balance: { type: 'number', enum: [0], description: 'Balance lookup is unsupported' }, balance_updated_time: { type: 'integer' }, used_quota: { type: 'integer' },
    openai_organization: { type: 'string' }, test_model: { type: 'string' }, model_mapping: { type: 'string', description: 'JSON object mapping public IDs to upstream IDs' },
    status_code_mapping: { type: 'string' }, auto_ban: { type: 'integer' }, tag: { type: 'string' }, remark: { type: 'string' }, other: { type: 'string' }, other_info: { type: 'string' }, setting: { type: 'string', example: '{}' }, settings: { type: 'string', example: '{}' }, param_override: { type: 'string' }, header_override: { type: 'string' }, max_input_tokens: { type: 'integer', enum: [0] },
    channel_info: { type: 'object', properties: { is_multi_key: { type: 'boolean', enum: [false] }, multi_key_size: { type: 'integer', enum: [0] }, multi_key_polling_index: { type: 'integer', enum: [0] }, multi_key_mode: { type: 'string', enum: ['random'] } } },
  },
};
/** channelInput 只描述实际可执行的编辑字段；非空未实现选项明确返回 501。 */
const channelInput: SchemaObject = {
  type: 'object', properties: {
    type: { type: 'integer', enum: [1] }, name: { type: 'string', maxLength: 128 }, key: { type: 'string', maxLength: 16384, format: 'password', description: 'Required on creation; omitted, blank or ******** preserves key on update' },
    base_url: { type: 'string', description: 'HTTP(S) API prefix; exact host must appear in CHANNEL_ALLOWED_HOSTS' }, models: { type: 'string', maxLength: 32768, description: 'Comma-separated model IDs, at most 1000 unique entries' }, group: { type: 'string', enum: ['default'] },
    status: { type: 'integer', enum: [0, 1], default: 1 }, priority: { type: 'integer', default: 0 }, model_mapping: { type: 'string', description: 'JSON object of public-to-upstream model names' }, test_model: { type: 'string' }, tag: { type: 'string' }, remark: { type: 'string', maxLength: 4096 },
    auto_ban: { type: 'integer', enum: [0, 1], default: 1, description: 'Automatically disable on confirmed upstream 401/403 only; network/429/5xx do not disable' },
    setting: { type: 'string', description: 'JSON object; active proxy, TLS bypass, plugin or transform settings are unsupported (501)' }, settings: { type: 'string', description: 'JSON object; active provider-specific options are unsupported (501)' },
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

/** root 渠道 HTTP 入口；每次操作重新校验当前会话和用户角色。 */
@ApiTags('Channels')
@ApiBearerAuth('session')
@ApiResponse({ status: 401, description: 'Management session Bearer required; API keys do not grant management access' })
@ApiResponse({ status: 403, description: 'Root role required; secret reads also require a single-use context-bound security proof' })
@ApiResponse({ status: 501, description: 'Unsupported channel type/group/mode, active security override, proxy, plugin or transform configuration' })
@Controller('api/channel')
export class ChannelsController {
  /**
   * 注入管理授权和渠道服务，不在控制器直接访问数据库或主密钥。
   * @param auth 管理端会话、角色和 proof 校验。
   * @param channels 渠道业务与上游协议入口。
   */
  constructor(private readonly auth: AuthService, private readonly channels: ChannelService) {}

  /**
   * 分页列出掩码渠道，兼容前端状态/类型/模型筛选。
   * @param req root Bearer 请求。
   * @param query 前端分页和筛选字段。
   * @returns 前端列表信封。
   */
  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'List channels with masked keys (root only)' })
  @ApiQuery({ name: 'p', required: false, type: Number })
  @ApiQuery({ name: 'page_size', required: false, type: Number })
  @ApiQuery({ name: 'status', required: false, enum: ['enabled', 'disabled'] })
  @ApiQuery({ name: 'type', required: false, type: Number })
  @ApiQuery({ name: 'group', required: false, type: String })
  @ApiResponse({ status: 200, schema: envelope({ type: 'object', properties: { items: { type: 'array', items: channelSchema }, total: { type: 'integer' }, page: { type: 'integer' }, page_size: { type: 'integer' }, type_counts: { type: 'object', additionalProperties: { type: 'integer' } } } }) })
  async list(@Req() req: Request, @Query() query: Record<string, string>) { await this.auth.requireRoot(req); return { success: true, message: '', data: await this.channels.list(query) }; }

  /**
   * 搜索渠道名称或模型，使用与列表相同的权限和分页。
   * @param req root 会话请求。
   * @param query keyword/model 与列表参数。
   * @returns 掩码搜索结果。
   */
  @Get('search')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Search channels by keyword, model and filters (root only)' })
  @ApiQuery({ name: 'keyword', required: false, type: String })
  @ApiQuery({ name: 'model', required: false, type: String })
  @ApiResponse({ status: 200, schema: envelope({ type: 'object', properties: { items: { type: 'array', items: channelSchema }, total: { type: 'integer' }, page: { type: 'integer' }, page_size: { type: 'integer' } } }) })
  async search(@Req() req: Request, @Query() query: Record<string, string>) { return this.list(req, query); }

  /**
   * 返回当前实际支持厂商的官方默认前缀；不会放宽部署白名单。
   * @param req root 会话请求。
   * @returns type=1 的默认 URL 映射。
   */
  @Get('default_base_urls')
  @ApiOperation({ summary: 'Read supported channel default API prefixes (root only)' })
  @ApiResponse({ status: 200, schema: envelope({ type: 'object', properties: { '1': { type: 'string', example: 'https://api.openai.com/v1' } } }) })
  async defaults(@Req() req: Request) { await this.auth.requireRoot(req); return { success: true, message: '', data: { 1: 'https://api.openai.com/v1' } }; }

  /**
   * 返回启用渠道支持的模型对象列表，不依赖独立价格目录。
   * @param req root 会话请求。
   * @returns [{id}] 结构的真实可路由公开模型。
   */
  @Get('models')
  @ApiOperation({ summary: 'List configured routable public model objects (root only)' })
  @ApiResponse({ status: 200, schema: envelope({ type: 'array', items: { type: 'object', properties: { id: { type: 'string' } } } }) })
  async models(@Req() req: Request) { await this.auth.requireRoot(req); return { success: true, message: '', data: (await this.channels.listModels()).map((model) => ({ id: model })) }; }

  /**
   * 返回启用渠道的唯一公开模型 ID。
   * @param req root 会话请求。
   * @returns 字符串模型列表。
   */
  @Get('models_enabled')
  @ApiOperation({ summary: 'List enabled public model IDs (root only)' })
  @ApiResponse({ status: 200, schema: envelope({ type: 'array', items: { type: 'string' } }) })
  async enabledModels(@Req() req: Request) { await this.auth.requireRoot(req); return { success: true, message: '', data: await this.channels.listModels() }; }

  /**
   * root 显式发起实时上游模型查询。
   * @param req root 会话请求。
   * @param channelId URL 中的渠道主键文本。
   * @returns 真实上游字符串模型列表；失败返回 502。
   */
  @Get('fetch_models/:id')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Fetch live upstream model IDs for a channel (root only)' })
  @ApiResponse({ status: 200, schema: envelope({ type: 'array', items: { type: 'string' } }) })
  @ApiResponse({ status: 502, description: 'Upstream model discovery failed; secrets and upstream details are redacted' })
  async fetchModels(@Req() req: Request, @Param('id') channelId: string) { await this.auth.requireRoot(req); return { success: true, message: '', data: await this.channels.fetchModels(id(channelId)) }; }

  /**
   * root 显式运行小输出量非流式上游测试，操作会消耗渠道上游额度。
   * @param req root 会话请求。
   * @param channelId URL 渠道主键。
   * @param query 可选模型名，端点仅支持 chat_completions，stream 仅支持 false。
   * @returns 实测秒数与毫秒耗时，不伪造成功。
   */
  @Get('test/:id')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Run an actual non-stream chat test, max_tokens=8; consumes upstream usage (root only)' })
  @ApiQuery({ name: 'model', required: false, type: String })
  @ApiResponse({ status: 200, schema: { type: 'object', properties: { success: { type: 'boolean' }, message: { type: 'string' }, time: { type: 'number', description: 'Measured seconds' }, data: { type: 'object', properties: { response_time: { type: 'integer', description: 'Measured milliseconds' } } } } } })
  @ApiResponse({ status: 502, description: 'Actual upstream call or response validation failed; no success is recorded' })
  async test(@Req() req: Request, @Param('id') channelId: string, @Query() query: Record<string, string>) { await this.auth.requireRoot(req); return this.channels.test(id(channelId), query); }

  /**
   * 创建一个 OpenAI 兼容单密钥渠道。
   * @param req root 会话请求。
   * @param body 前端 single 包装与渠道配置。
   * @returns 新增渠道主键数组。
   */
  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Create one encrypted single-key OpenAI-compatible channel (root only)' })
  @ApiBody({ schema: { type: 'object', required: ['mode', 'channel'], properties: { mode: { type: 'string', enum: ['single'] }, channel: { ...channelInput, required: ['type', 'name', 'key', 'models'] } } } })
  @ApiResponse({ status: 200, schema: envelope({ type: 'object', properties: { ids: { type: 'array', items: { type: 'integer' } } } }) })
  async create(@Req() req: Request, @Body() body: unknown) { await this.auth.requireRoot(req); return { success: true, message: '', data: await this.channels.create(object(body)) }; }

  /**
   * 更新渠道可编辑字段；空 key 保留现有密文。
   * @param req root 会话请求。
   * @param body 包含 id 的部分渠道字段。
   * @returns 更新后的掩码渠道。
   */
  @Put()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Update channel; omitted or blank key preserves credential (root only)' })
  @ApiBody({ schema: { ...channelInput, required: ['id'], properties: { ...channelInput.properties, id: { type: 'integer', minimum: 1 } } } })
  @ApiResponse({ status: 200, schema: envelope(channelSchema) })
  async update(@Req() req: Request, @Body() body: unknown) { await this.auth.requireRoot(req); const input = object(body); return { success: true, message: '', data: await this.channels.update(integer(input.id, 0, 1), input) }; }

  /**
   * 改变渠道启用状态，禁用后不会再被新请求选中。
   * @param req root 会话请求。
   * @param channelId URL 主键。
   * @param body 包含 0/1 status 的请求。
   * @returns true 表示数据库已更新。
   */
  @Post(':id/status')
  @HttpCode(200)
  @ApiOperation({ summary: 'Enable or disable channel immediately (root only)' })
  @ApiBody({ schema: { type: 'object', required: ['status'], properties: { status: { type: 'integer', enum: [0, 1] } } } })
  @ApiResponse({ status: 200, schema: envelope({ type: 'boolean' }) })
  async status(@Req() req: Request, @Param('id') channelId: string, @Body() body: unknown) { await this.auth.requireRoot(req); return { success: true, message: '', data: await this.channels.setStatus(id(channelId), object(body).status) }; }

  /**
   * 消费精确绑定当前渠道的单次 proof 后返回明文密钥。
   * @param req 当前 root Bearer 与 X-Security-Proof。
   * @param channelId URL 主键，同时作为 proof context 的 channel_id。
   * @returns 仅本次授权查看的密钥，响应禁止缓存。
   */
  @Post(':id/key')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Reveal key using single-use channel.key.read proof bound to channel_id (root only)' })
  @ApiHeader({ name: 'X-Security-Proof', required: true, description: '120-second proof from POST /api/verify with scope channel.key.read and context {channel_id}' })
  @ApiResponse({ status: 200, schema: envelope({ type: 'object', properties: { key: { type: 'string' } } }) })
  async key(@Req() req: Request, @Param('id') channelId: string) { const target = id(channelId); await this.auth.consumeProof(req, 'channel.key.read', { channel_id: target }); return { success: true, message: '', data: await this.channels.revealKey(target) }; }

  /**
   * 读取单个渠道的完整掩码资料。
   * @param req root 会话请求。
   * @param channelId URL 主键。
   * @returns 前端渠道对象，不含明文或密文。
   */
  @Get(':id')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Read a channel with masked key (root only)' })
  @ApiResponse({ status: 200, schema: envelope(channelSchema) })
  async get(@Req() req: Request, @Param('id') channelId: string) { await this.auth.requireRoot(req); return { success: true, message: '', data: await this.channels.get(id(channelId)) }; }

  /**
   * 删除 root 指定的渠道。
   * @param req root 会话请求。
   * @param channelId URL 主键。
   * @returns 数据库删除完成的成功信封。
   */
  @Delete(':id')
  @ApiOperation({ summary: 'Delete one channel (root only)' })
  @ApiResponse({ status: 200, schema: { type: 'object', properties: { success: { type: 'boolean' }, message: { type: 'string' } } } })
  async delete(@Req() req: Request, @Param('id') channelId: string) { await this.auth.requireRoot(req); await this.channels.delete(id(channelId)); return { success: true, message: '' }; }
}
