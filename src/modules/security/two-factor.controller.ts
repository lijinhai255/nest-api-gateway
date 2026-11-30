import { Body, Controller, Delete, Get, Header, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiHeader, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { object } from '../../common/input.js';
import { AuthService } from '../auth/auth.service.js';
import {adminSecurityFailure,adminTwoFAResetSuccess} from './admin-user-security.protocol.js';
import { TwoFactorService } from './two-factor.service.js';

/** Go前端TOTP与恢复码真实仪式；秘密只在授权setup和重建时返回。 */
@Controller('api/user')
@ApiTags('Two-factor security')
@ApiBearerAuth('session')
export class TwoFactorController {
  /** @param auth actor/proof与安全事务；@param factors TOTP/flow真实持久化服务。 */
  constructor(private readonly auth: AuthService, private readonly factors: TwoFactorService) {}
  /** @param req 当前本人身份；返回启用、锁定及实际剩余备用码数量。 */
  @Get('2fa/status') @Header('Cache-Control', 'no-store') @ApiOperation({ summary: 'Read own TOTP enabled/locked state and unused recovery count' })
  @ApiResponse({ status: 200, schema: { type: 'object', properties: { success: { type: 'boolean' }, data: { type: 'object', required: ['enabled', 'locked'], properties: { enabled: { type: 'boolean' }, locked: { type: 'boolean' }, backup_codes_remaining: { type: 'integer', minimum: 0 } } } } } })
  async status(@Req() req: Request) { return { success: true, message: '', data: await this.factors.status((await this.auth.requireUser(req)).user.id) }; }
  /** @param req 2fa.setup空context proof；@param res pending setup不轮换Cookie。 */
  @Post('2fa/setup') @HttpCode(200) @Header('Cache-Control', 'no-store') @ApiOperation({ summary: 'Start owned five-minute TOTP enrollment using 2fa.setup proof' })
  @ApiResponse({ status: 200, schema: { type: 'object', properties: { success: { type: 'boolean' }, data: { type: 'object', required: ['secret', 'qr_code_data', 'backup_codes', 'flow_token', 'expires_at'], properties: { secret: { type: 'string', pattern: '^[A-Z2-7]{32}$' }, qr_code_data: { type: 'string' }, backup_codes: { type: 'array', minItems: 4, maxItems: 4, items: { type: 'string' } }, flow_token: { type: 'string' }, expires_at: { type: 'integer', description: 'Unix seconds; five-minute actor-bound enrollment' } } } } } })
  async setup(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const actor = await this.auth.requireUser(req);
    await this.auth.limitFactorEnrollment(req, actor.user.id);
    const identity = await this.auth.consumeProof(req, '2fa.setup', {});
    return { success: true, message: '', data: await this.auth.mutateSecurity(req, res, identity, 'user.2fa_setup', (client, user) => this.factors.setup(client, identity, user), false) };
  }
  /** @param req 当前actor；@param res 成功轮换Cookie；@param input flow_token和真实六位TOTP。 */
  @Post('2fa/enable') @HttpCode(200) @Header('Cache-Control', 'no-store') @ApiOperation({ summary: 'Activate TOTP with an actor-bound enrollment flow and numeric code' })
  @ApiBody({ schema: { type: 'object', required: ['flow_token', 'code'], additionalProperties: false, properties: { flow_token: { type: 'string' }, code: { type: 'string', description: 'Six-digit authenticator code, preserving leading zeros' } } } })
  async enable(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Body() input: unknown) {
    const identity = await this.auth.requireUser(req);
    await this.auth.limitFactorEnrollment(req, identity.user.id);
    const body = object(input);
    return { success: true, message: '', data: await this.auth.mutateSecurity(req, res, identity, 'user.2fa_enable', (client) => this.factors.enable(client, identity, body.flow_token, body.code)) };
  }
  /** @param req 本人2fa.disable proof；@param res 仅浏览器actor返回新Cookie。 */
  @Post('2fa/disable') @HttpCode(200) @Header('Cache-Control', 'no-store') @ApiOperation({ summary: 'Disable TOTP using factor proof and rotate native sessions' })
  async disable(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const identity = await this.auth.consumeProof(req, '2fa.disable', {});
    return { success: true, message: '', data: await this.auth.mutateSecurity(req, res, identity, 'user.2fa_disable_self', (client) => this.factors.disable(client, identity.user.id)) };
  }
  /** @param req 仅数字TOTP签发的2fa.backup_codes.regenerate proof；@param res 浏览器轮换出口。 */
  @Post('2fa/backup_codes') @HttpCode(200) @Header('Cache-Control', 'no-store') @ApiOperation({ summary: 'Replace four recovery codes using authenticator-only proof' })
  async regenerate(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const identity = await this.auth.consumeProof(req, '2fa.backup_codes.regenerate', {});
    return { success: true, message: '', data: await this.auth.mutateSecurity(req, res, identity, 'user.2fa_backup_codes', (client) => this.factors.regenerate(client, identity.user.id)) };
  }
  /** @param req Admin10及静态user:read；返回Go两个独立Scoped计数与精确一位小数比例。 */
  @Get('2fa/stats') @Header('Cache-Control', 'no-store') @ApiOperation({ summary: 'Read actual TOTP enrollment statistics as Admin' })
  async stats(@Req() req: Request) { await this.auth.requireUser(req,10); return { success: true, message: '', data: await this.factors.stats() }; }
  /** @param req Admin10及目标bound proof。 @param target 原始目标ID，认证/层级先于proof。 @returns 来源重置成功或业务200；Root可自身/同级，Admin仅低级。 */
  @Delete(':id/2fa') @Header('Cache-Control', 'no-store') @ApiOperation({ summary: 'Reset target TOTP as Admin with source hierarchy and target proof' })
  @ApiHeader({name:'X-Security-Proof',required:true,description:'admin.user.2fa.disable with exact {user_id}'})
  async reset(@Req() req: Request, @Param('id') target: string) { try{await this.auth.adminDisableFactor(req,target);return adminTwoFAResetSuccess();}catch(error){const failure=adminSecurityFailure(error);if(failure)return failure;throw error;} }
}
