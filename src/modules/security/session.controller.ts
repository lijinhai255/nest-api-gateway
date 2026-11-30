import { Controller, Delete, Get, Header, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import {AccountLifecycleBusinessError} from '../account-lifecycle/account-lifecycle.policy.js';
import { AuthService } from '../auth/auth.service.js';

/** Go 兼容的本人登录会话管理，任何 sid 都必须同时属于当前用户。 */
@Controller('api/user')
@ApiTags('Account security')
@ApiBearerAuth('session')
export class SessionController {
  /** @param auth 服务器管理会话与安全变更入口，不使用客户端用户 ID。 */
  constructor(private readonly auth: AuthService) {}

  /** @param req 当前浏览器会话；返回真实活跃会话列表与 current 标志。 */
  @Get('sessions')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'List own active login sessions with frontend LoginSession fields' })
  @ApiResponse({ status: 200, schema: { type: 'object', properties: { success: { type: 'boolean' }, data: { type: 'array', items: { type: 'object', properties: { sid: { type: 'string' }, current: { type: 'boolean' }, login_method: { type: 'string' }, ip: { type: 'string' }, user_agent: { type: 'string' }, created_at: { type: 'integer' }, last_active_at: { type: 'integer' }, expires_at: { type: 'integer' } } } } } } })
  async list(@Req() req: Request) { return { success: true, message: '', data: await this.auth.listSessions(req) }; }

  /** @param req 当前本人会话；@param sid 待撤销会话标识；@param res 匹配当前刷新凭证时清 Cookie。 */
  @Delete('sessions/:sid')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Revoke an owned session; unknown or foreign sid returns 404' })
  async revoke(@Req() req: Request, @Param('sid') sid: string, @Res({ passthrough: true }) res: Response) { return { success: true, message: '', data: await this.auth.revokeSession(req, res, sid) }; }

  /** @param req 保留的当前浏览器会话，返回实际撤销的其它会话数。 */
  @Post('sessions/revoke-others')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Revoke other owned sessions while preserving the current one' })
  async others(@Req() req: Request) { return { success: true, message: '', data: await this.auth.revokeOtherSessions(req) }; }

  /** @param req 需 account.delete 单次 proof；@param res 成功后清理本人 Cookie。 */
  @Delete('self')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Soft-delete own non-root account with account.delete proof; revoke sessions/PAT, retain model Keys and expire refresh Cookie' })
  async deleteSelf(@Req() req: Request, @Res({ passthrough: true }) res: Response) { try{await this.auth.deleteOwnAccount(req, res);return{success:true,message:'',data:{}};}catch(error){if(error instanceof AccountLifecycleBusinessError)return{success:false,message:error.message,...(error.messageKey?{message_key:error.messageKey}:{})};throw error;} }
}
