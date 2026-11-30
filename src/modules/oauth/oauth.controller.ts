import { Body, Controller, Get, Header, HttpCode, Post, Query, Req, Res } from '@nestjs/common';
import { ApiBody, ApiHeader, ApiOperation, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { object } from '../../common/input.js';
import { GithubOAuthService } from './github-oauth.service.js';
import { oauthCallbackEnvelope, oauthStateEnvelope } from './oauth.swagger.js';
/** 原前端三种GitHub仪式，不注册其他provider假实现。 */
@ApiTags('GitHub OAuth')
@Controller('api/oauth')
export class OAuthController {
    /** @param github 唯一GitHub业务编排。 */ constructor(private readonly github: GithubOAuthService) { }
    /** @param req 浏览器发起请求。 @param res 提交后nonceCookie。 @param body 原state字段。 @returns Go信封与10分钟state。 */
    @Post('state')
    @HttpCode(200)
    @Header('Cache-Control', 'no-store')
    @ApiOperation({ summary: 'Start a single-use GitHub login, bind, or verification flow',description:'Login is anonymous with a per-state HttpOnly nonce Cookie. Bind requires original browser Bearer plus account.binding.bind proof; verify requires original browser Bearer. This slice keeps the original frontend protocol and does not enforce PKCE.',security:[{},{session:[]}] })
    @ApiHeader({name:'X-Security-Proof',required:false,description:'Required only for intent=bind; scope account.binding.bind, context {provider:"github"}'})
    @ApiBody({ schema: { type: 'object', required: ['provider', 'intent'], properties: { provider: { type: 'string', enum: ['github'] }, intent: { type: 'string', enum: ['login', 'bind', 'verify'] }, aff: { type: 'string', maxLength: 32 }, scope: { type: 'string' }, context: { type: 'object', additionalProperties: true } } } })
    @ApiResponse({ status: 200, schema: oauthStateEnvelope })
    @ApiResponse({status:429,description:'Shared critical limit, 64 starts per IP per 10 minutes, or 16 pending login cookies'})
    async state(
    @Req()
    req: Request,
    @Res({ passthrough: true })
    res: Response,
    @Body()
    body: unknown) { return { success: true, message: '', data: await this.github.start(req, res, object(body)) }; }
    /** @param req SPA同源交换，actor仪式携原Bearer。 @param res 真实sessionCookie或单flow清理。 @param query GitHub回调字段。 @returns 实际intent对应bundle/challenge/bind/proof或失败信封。 */
    @Get('github')
    @Header('Cache-Control', 'no-store')
    @ApiOperation({ summary: 'Exchange a GitHub callback for its original server-bound ceremony',security:[{},{session:[]}],description:'Login requires its browser nonce Cookie; bind/verify require the exact original browser session. OAuth callback in the App is /oauth/github, then that SPA calls this API.' })
    @ApiQuery({name:'state',required:true,type:String})
    @ApiQuery({name:'code',required:false,type:String,description:'Required unless GitHub returned error; max 2048 characters'})
    @ApiQuery({name:'error',required:false,type:String})
    @ApiQuery({name:'error_description',required:false,type:String})
    @ApiResponse({ status: 403, description: 'Missing, expired, consumed, moved-browser, or mismatched-session state' })
    @ApiResponse({ status: 200, schema: oauthCallbackEnvelope })
    async callback(
    @Req()
    req: Request,
    @Res({ passthrough: true })
    res: Response,
    @Query()
    query: Record<string, unknown>) { return { success: true, message: '', data: await this.github.callback(req, res, query) }; }
}
