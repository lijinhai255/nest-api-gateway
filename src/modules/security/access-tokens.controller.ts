import { Body, Controller, Delete, Get, Header, HttpCode, Param, Patch, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { id } from '../../common/input.js';
import { AccessTokensService } from './access-tokens.service.js';

/** 只有浏览器会话可管理nap_凭证，返回真实Go兼容数据结构。 */
@Controller('api/user/access_tokens')
@ApiTags('Scoped access tokens')
@ApiBearerAuth('session')
export class AccessTokensController {
  /** @param tokens 长期凭证服务，所有操作均服务端检查owner和scope。 */
  constructor(private readonly tokens: AccessTokensService) {}
  /** @param req 浏览器会话；返回{items,legacy}，不回显原始token。 */
  @Get() @Header('Cache-Control', 'no-store') @ApiOperation({ summary: 'List owned scoped access tokens without secrets' })
  async list(@Req() req: Request) { return { success: true, message: '', data: await this.tokens.list(req) }; }
  /** @param req 浏览器会话；返回分组后的角色可授予scope目录。 */
  @Get('catalog') @Header('Cache-Control', 'no-store') @ApiOperation({ summary: 'Read grantable resource/action catalog and limits' })
  async catalog(@Req() req: Request) { return { success: true, message: '', data: await this.tokens.catalog(req) }; }
  /** @param req 浏览器会话；返回完整标签字典，不代表当前已获授权。 */
  @Get('scopes') @Header('Cache-Control', 'no-store') @ApiOperation({ summary: 'Read scope label dictionary' })
  async scopes(@Req() req: Request) { return { success: true, message: '', data: await this.tokens.scopes(req) }; }
  /** @param req 浏览器会话和绑定grant的proof；@param body 名称/scopes/期限。 */
  @Post() @HttpCode(200) @Header('Cache-Control', 'no-store') @ApiOperation({ summary: 'Create nap_ token once with access_token.generate proof' })
  @ApiBody({ schema: { type: 'object', required: ['name', 'scopes', 'expires_at'], additionalProperties: false, properties: { name: { type: 'string', minLength: 1, maxLength: 64 }, scopes: { type: 'array', minItems: 1, maxItems: 128, items: { type: 'string', maxLength: 64 } }, expires_at: { type: 'integer', minimum: 0, description: '0 never expires; otherwise Unix seconds at least one hour from now' } } } })
  async create(@Req() req: Request, @Body() body: unknown) { return { success: true, message: '', data: await this.tokens.create(req, body) }; }
  /** @param req 浏览器会话；@param tokenId 本人令牌ID；@param body 名称及可选grant。 */
  @Patch(':id') @Header('Cache-Control', 'no-store') @ApiOperation({ summary: 'Rename token or update its scopes with a token-bound proof' })
  @ApiBody({ schema: { type: 'object', required: ['name'], additionalProperties: false, properties: { name: { type: 'string', minLength: 1, maxLength: 64 }, scopes: { type: 'array', minItems: 1, maxItems: 128, items: { type: 'string' } } } } })
  async update(@Req() req: Request, @Param('id') tokenId: string, @Body() body: unknown) { return { success: true, message: '', data: await this.tokens.update(req, id(tokenId), body) }; }
  /** @param req 浏览器会话；旧非scope凭证未导入时返回404，非假成功。 */
  @Delete('legacy') @Header('Cache-Control', 'no-store') @ApiOperation({ summary: 'Revoke an imported legacy credential; absent legacy record returns 404' })
  async legacy(@Req() req: Request) { return this.tokens.revokeLegacy(req); }
  /** @param req 浏览器会话及revoke proof；@param tokenId 本人令牌ID。 */
  @Delete(':id') @Header('Cache-Control', 'no-store') @ApiOperation({ summary: 'Revoke owned nap_ token with access_token.revoke proof' })
  async revoke(@Req() req: Request, @Param('id') tokenId: string) { await this.tokens.revoke(req, id(tokenId)); return { success: true, message: '', data: null }; }
}
