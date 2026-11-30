import { Controller, Get, Post, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiProduces, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { RelayService } from './relay.service.js';
import { ModelsService } from '../models/models.service.js';
import { ApiKeysService } from '../api-keys/api-keys.service.js';
import { projectModelAllowed } from '../api-keys/key-project-policy.js';
import type { RawBodyRequest } from '@nestjs/common';
import { validateRawSchemaNumbers } from '../providers/adapters/openai/schema-numbers.js';

import { chatSchema } from './chat.schema.js';

/** SDK 与前端 Playground 入口分别使用专用鉴权，不接受凭证混用。 */
@Controller()
@ApiTags('Chat relay')
export class RelayController {
  /**
   * 注入编排、目录与 SDK 鉴权。
   * @param relay 聊天请求生命周期服务。
   * @param models 可用模型目录。
   * @param keys API Key 认证。
   */
  constructor(private readonly relay: RelayService, private readonly models: ModelsService, private readonly keys: ApiKeysService) {}

  /**
   * 提供 OpenAI SDK 模型目录，按当前令牌模型限制过滤。
   * @param req 携带 sk- 凭证的请求。
   * @returns OpenAI list 对象，没有管理端 success 包装。
   */
  @Get('v1/models')
  @ApiBearerAuth('api-key')
  @ApiOperation({ summary: 'OpenAI SDK 模型目录' })
  async list(@Req() req: Request) {
    // identity 允许空模型仅用于目录鉴权，chat 入口始终传入已校验的非空模型。
    const identity = await this.keys.authenticate(req, '');
    const names = await this.models.list(identity.group);
    // SDK目录沿用Go项目列表的exact/routing匹配；推理额外的价格别名fallback不扩大列表。
    return { object: 'list', data: names.filter((name) => projectModelAllowed(name, identity.allowedModels !== undefined, identity.allowedModels?.join(',') ?? '', identity.modelMatchOptions ?? {})).map((name) => ({ id: name, object: 'model', created: 0, owned_by: 'gateway' })) };
  }

  /**
   * 处理 SDK 聊天请求，先预算预留，再调用上游和结算。
   * @param req sk- API Key 请求。
   * @param response 直接承载 OpenAI JSON/SSE。
   * @returns 流或普通响应结束后完成。
   */
  @Post('v1/chat/completions')
  @ApiBearerAuth('api-key')
  @ApiOperation({ summary: 'OpenAI 兼容文本与函数工具聊天', description: '支持普通JSON及SSE；OpenAI渠道支持工具协议转发和json_object/json_schema，不执行用户工具。其他厂商本片新协议返回501。默认输出上限1024 token，输入含声明/schema/工具结果按UTF-8字节数预留。图像/音频暂不支持。缺失usage或断流保留预算等待对账。' })
  @ApiBody({ schema: chatSchema })
  @ApiProduces('application/json', 'text/event-stream')
  @ApiResponse({ status: 200, description: 'OpenAI completion 或 SSE data 帧，最后在账务提交后发送 [DONE]' })
  @ApiResponse({ status: 402, description: '用户或令牌不足以预留本次最大预算；不会调用上游' })
  async chat(@Req() req: RawBodyRequest<Request>, @Res() response: Response): Promise<void> { validateRawSchemaNumbers(req.rawBody); return this.relay.handle(req, response, false); }

  /**
   * 为提取的 New API 前端提供同协议 Playground，费用记在登录用户下。
   * @param req 管理会话 Bearer 请求。
   * @param response OpenAI JSON/SSE 响应。
   * @returns 完整请求生命周期结束后完成。
   */
  @Post('pg/chat/completions')
  @ApiBearerAuth('session')
  @ApiOperation({ summary: '前端 Playground 聊天（登录用户额度）' })
  @ApiBody({ schema: { ...chatSchema, properties: { ...chatSchema.properties, group: { type: 'string', description: '当前用户被授权的具体组；省略继承用户所属组' } } } })
  @ApiProduces('application/json', 'text/event-stream')
  async playground(@Req() req: RawBodyRequest<Request>, @Res() response: Response): Promise<void> { validateRawSchemaNumbers(req.rawBody); return this.relay.handle(req, response, true); }
}
