import { All, Controller, Get, Module, Req, Res } from '@nestjs/common';
import { ApiExcludeController, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { unsupported } from '../../common/input.js';
import { SettingsService } from '../settings/settings.service.js';
import { matchesTag, publicContentTag } from '../settings/public-content.js';
/** 公开能力发现及Go内容缓存协议，统一读取持久化白名单配置。 */
@Controller('api')
@ApiTags('status')
export class StatusController {
 /** @param settings 当前独立库配置。 */
 constructor(private readonly settings:SettingsService){}
 /** @returns 当前实现能力与公开站点信息，不返回凭证。 */
 @Get('status') @ApiOperation({summary:'读取站点能力与前端导航配置'})
 async status(){return{success:true,message:'',data:await this.settings.status()};}
 /** @param key 固定公开键。 @param req HTTP缓存条件。 @param res ETag/304出口。 @returns 原Go成功信封或空304。 */
 private async content(key:string,req:Request,res:Response){const value=await this.settings.content(key),tag=publicContentTag(value);res.setHeader('ETag',tag);res.setHeader('Cache-Control','no-cache');res.vary('Accept-Encoding');if(matchesTag(req.get('If-None-Match'),tag)){res.status(304);return;}return{success:true,message:'',data:value};}
 /** @param req 缓存请求。 @param res 响应。 @returns 站点公告。 */
 @Get('notice') async notice(@Req()req:Request,@Res({passthrough:true})res:Response){return this.content('Notice',req,res);}
 /** @param req 缓存请求。 @param res 响应。 @returns 自定义首页。 */
 @Get('home_page_content') async home(@Req()req:Request,@Res({passthrough:true})res:Response){return this.content('HomePageContent',req,res);}
 /** @param req 缓存请求。 @param res 响应。 @returns 关于内容。 */
 @Get('about') async about(@Req()req:Request,@Res({passthrough:true})res:Response){return this.content('About',req,res);}
 /** @param req 缓存请求。 @param res 响应。 @returns 用户协议。 */
 @Get('user_agreement') async agreement(@Req()req:Request,@Res({passthrough:true})res:Response){return this.content('legal.user_agreement',req,res);}
 /** @param req 缓存请求。 @param res 响应。 @returns 隐私政策。 */
 @Get('privacy_policy') async privacy(@Req()req:Request,@Res({passthrough:true})res:Response){return this.content('legal.privacy_policy',req,res);}
}

/** 兼容路由范围的最终降级；不把未实现能力伪装为成功或列入 Swagger。 */
@Controller()
@ApiExcludeController()
export class UnsupportedController {
  /** 未实现的 New API/模型/图片任务路由返回明确501，不读取或修改业务数据。 */
  @All(['api/*path', 'v1/*path', 'pg/*path', 'mj/*path'])
  fallback(): never { return unsupported('This endpoint is not implemented in the NestJS compatibility preview'); }
}

/** 最后注册未实现路由降级，公开状态由SettingsModule装配。 */
@Module({ controllers: [UnsupportedController] })
export class StatusModule {}
