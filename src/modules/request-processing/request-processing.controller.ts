import { Body, Controller, ForbiddenException, Get, HttpCode, Post, Put, Req, UseFilters } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import {ChannelManagementAuditService} from '../channels/channel-management-audit.service.js';
import {ChannelAuthorizationService} from '../channels/channel-authorization.service.js';
import { AuthService } from '../auth/auth.service.js';
import { ApiErrorFilter } from '../../common/api-error.filter.js';
import { ProcessingResponse } from './request-processing.schemas.js';
import { RequestProcessingService } from './request-processing.service.js';

/** 读取绑定范围为管理员，配置和实际dryrun只允许root，与Go边界一致。 */
@ApiTags('Request processing') @ApiBearerAuth('session') @UseFilters(ApiErrorFilter) @Controller('api/request_plugin')
export class RequestProcessingController {
 /** @param auth 每次请求会话。 @param processing 原子配置和真实执行。 */ constructor(private readonly auth: AuthService, private readonly processing: RequestProcessingService,private readonly management:ChannelAuthorizationService,private readonly audit:ChannelManagementAuditService) {}
 /** @param req 原Root配置/调试请求。 @returns 源RootAuth角色门槛，mutation在交易内再复核。 */
 private async root(req:Request){const identity=await this.auth.requireUser(req,100);if(identity.user.role<100)throw new ForbiddenException({code:'AUTH_INSUFFICIENT_PRIVILEGE',message:'Unauthorized, insufficient privileges'});return identity;}
 /** @param req 管理员会话。 @returns 实际实例；普通admin的config为null。 */
 @Get('instances') @ApiOperation({ summary: 'Read ordered instances; non-root administrators receive no private config' })
 @ProcessingResponse()
 async list(@Req() req: Request) { const identity=await this.auth.requireUser(req,10);return{success:true,message:'',data:await this.management.run(identity,[{resource:'task_plugin',action:'bind'}],({client,actor})=>this.processing.list(Number(actor.role),client),{go:'shared'})}; }
 /** @param req root会话。 @param body 完整有序实例列表。 @returns 真实校验/默认值及加密持久化结果。 */
 @Put('instances') @ApiOperation({ summary: 'Replace ordered instance configs with schema defaults, plugin validation and scope confirmation' })
 @ApiBody({ schema: { type: 'object', required: ['instances'], properties: { instances: { type: 'array', maxItems: 1000, items: { type: 'object', required: ['name', 'plugin'], properties: { id: { type: 'string' }, name: { type: 'string' }, plugin: { type: 'string' }, enabled: { type: 'boolean' }, global: { type: 'boolean' }, groups: { type: 'array', items: { type: 'string' } }, models: { type: 'array', items: { type: 'string' } }, config: { type: 'object', additionalProperties: true }, plugin_scope: { type: 'object', properties: { models: { type: 'array', items: { type: 'string' } }, channel_types: { type: 'array', items: { type: 'integer' } } } } } } } } } })
 @ProcessingResponse()
 async save(@Req() req: Request, @Body() body: unknown) { const identity=await this.root(req);return{success:true,message:'',data:await this.audit.run(req,'/api/request_plugin/instances',identity,()=>this.processing.save(body,identity))}; }
 /** @param req root会话。 @param body 协议/模型/JSON/可选临时实例和回复。 @returns 真实有界stage、效果和完整回复检查，无网络或账务副作用。 */
 @Post('dry_run') @HttpCode(200) @ApiOperation({ summary: 'Run actual ordered plugin hooks and checked effects without submitting or charging' })
 @ApiBody({ schema: { type: 'object', required: ['format', 'model', 'body'], properties: { format: { type: 'string', enum: ['openai', 'openai_responses', 'claude', 'gemini'] }, model: { type: 'string' }, path: { type: 'string' }, group: { type: 'string' }, channel_id: { type: 'integer' }, body: { type: 'object', additionalProperties: true }, instance: { type: 'object', additionalProperties: true }, reply: { type: 'string' } } } })
 @ProcessingResponse(true)
 async dryrun(@Req() req: Request, @Body() body: unknown) { const context = await this.root(req); return { success: true, message: '', data: await this.audit.run(req,'/api/request_plugin/dry_run',context,()=>this.processing.dryrun(body,context.user)) }; }
}
