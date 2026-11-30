import { Body, Controller, Get, Header, HttpCode, Post, Query, Req } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { RecoveryService } from './recovery.service.js';

/** 匿名恢复路由，返回Go信封；不签发登录凭证、不暴露邮件配置或token。 */
@ApiTags('Account recovery') @Controller('api')
export class RecoveryController {
 /** @param recovery 实际持久化验证码/恢复服务，邮件失败不能假成功。 */
 constructor(private readonly recovery: RecoveryService) {}
 /** @param req 匿名EV限流来源；@param email 目标邮箱；@returns 邮件实际受理后成功。 */
 @Get('verification') @Header('Cache-Control', 'no-store') @ApiOperation({ summary: 'Deliver a ten-minute registration verification code' }) @ApiQuery({ name: 'email', required: true, type: String })
 async verification(@Req() req: Request, @Query('email') email: string) { await this.recovery.sendVerification(req, email); return { success: true, message: '' }; }
 /** @param req 匿名CT来源；@param body 用户名/口令及可选邮箱/code；@returns 创建普通用户成功，不含会话。 */
 @Post('user/register') @HttpCode(200) @Header('Cache-Control', 'no-store') @ApiOperation({ summary: 'Register a regular user under current Go registration and email policy' })
 @ApiBody({ schema: { type: 'object', required: ['username', 'password'], properties: { username: { type: 'string', maxLength: 20 }, password: { type: 'string', minLength: 8, maxLength: 128, format: 'password' }, email: { type: 'string', format: 'email', maxLength: 50 }, verification_code: { type: 'string', maxLength: 128 }, aff_code: { type: 'string', maxLength: 32 } } } })
 async register(@Req() req: Request, @Body() body: unknown) { await this.recovery.register(req, body); return { success: true, message: '' }; }
 /** @param req 匿名CT来源；@param email 找回邮箱；@returns 不枚举邮箱存在性或投递失败。 */
 @Get('reset_password') @Header('Cache-Control', 'no-store') @ApiOperation({ summary: 'Request a reset link without disclosing mailbox ownership' }) @ApiQuery({ name: 'email', required: true, type: String })
 async requestReset(@Req() req: Request, @Query('email') email: string) { await this.recovery.requestReset(req, email); return { success: true, message: '' }; }
 /** @param req 匿名CT来源；@param body email/token；@returns Go生成的新12字符口令，只在成功时返回。 */
 @Post('user/reset') @HttpCode(200) @Header('Cache-Control', 'no-store') @ApiOperation({ summary: 'Consume one reset link and return a server-generated password' })
 @ApiBody({ schema: { type: 'object', required: ['email', 'token'], properties: { email: { type: 'string', format: 'email' }, token: { type: 'string', maxLength: 128 } } } })
 async reset(@Req() req: Request, @Body() body: unknown) { return { success: true, message: '', data: await this.recovery.reset(req, body) }; }
}
