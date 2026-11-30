import { Body, Controller, Header, HttpCode, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { EmailBindingService } from './email-binding.service.js';

/** 真实Go邮箱绑定入口，身份/证明由服务端验证，不接受客户端owner或邮箱确认标记。 */
@ApiTags('Account email binding') @ApiBearerAuth('session') @Controller('api/oauth/email')
export class EmailBindingController {
 /** @param binding 持久邮箱绑定业务与真实投递。 */ constructor(private readonly binding: EmailBindingService) {}
 /** @param req actor及X-Security-Proof；@param body 规范目标邮箱；@returns 已实际发码的专用流程。 */
 @Post('bind/start') @HttpCode(200) @Header('Cache-Control', 'no-store') @ApiOperation({ summary: 'Start a proof-bound email change and deliver required mailbox codes' }) @ApiBody({ schema: { type: 'object', required: ['email'], properties: { email: { type: 'string', format: 'email', maxLength: 50 } } } })
 async start(@Req() req: Request, @Body() body: unknown) { return { success: true, message: '', data: await this.binding.start(req, body) }; }
 /** @param req 当前actor；@param body 原flow token；@returns 同一截止时间的新一代验证码。 */
 @Post('bind/resend') @HttpCode(200) @Header('Cache-Control', 'no-store') @ApiOperation({ summary: 'Resend email codes after sixty seconds without extending the flow' }) @ApiBody({ schema: { type: 'object', required: ['flow_token'], properties: { flow_token: { type: 'string', maxLength: 128 } } } })
 async resend(@Req() req: Request, @Body() body: unknown) { return { success: true, message: '', data: await this.binding.resend(req, body) }; }
 /** @param req 当前actor；@param body flow及新旧邮箱数字码；@returns 变更结果和实际通知warning，不返回认证bundle。 */
 @Post('bind') @HttpCode(200) @Header('Cache-Control', 'no-store') @ApiOperation({ summary: 'Atomically confirm required mailbox codes and consume the email change flow' }) @ApiBody({ schema: { type: 'object', required: ['flow_token', 'new_code'], properties: { flow_token: { type: 'string', maxLength: 128 }, new_code: { type: 'string', maxLength: 128 }, old_code: { type: 'string', maxLength: 128 } } } })
 async finish(@Req() req: Request, @Body() body: unknown) { return { success: true, message: '', data: await this.binding.finish(req, body) }; }
}
