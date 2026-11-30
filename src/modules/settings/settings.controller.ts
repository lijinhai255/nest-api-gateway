import {Body,Controller,Get,Header,HttpCode,Post,Put,Req,Res} from '@nestjs/common';
import {ApiBearerAuth,ApiOperation,ApiTags} from '@nestjs/swagger';
import type {Request,Response} from 'express';
import {AuthService} from '../auth/auth.service.js';
import {object} from '../../common/input.js';
import {SettingsService} from './settings.service.js';
/** 原Go root选项接口；所有返回禁止缓存，秘密值不读回。 */
@Controller('api/option')
@ApiTags('System settings')
@ApiBearerAuth('session')
export class SettingsController {
 /** @param settings 设置服务。 @param auth 实时root鉴权。 */
 constructor(private readonly settings:SettingsService,private readonly auth:AuthService){}
 /** @param req root请求。 @param res CAS ETag出口。 @returns Go key/value数组及去敏配置。 */
 @Get() @Header('Cache-Control','no-store') @ApiOperation({summary:'读取root站点设置（隐藏凭证）'})
 async list(@Req()req:Request,@Res({passthrough:true})res:Response){await this.auth.requireRoot(req);const result=await this.settings.list();res.setHeader('ETag',`"${result.version}"`);return{success:true,message:'',data:result.data};}
 /** @param req root请求。 @param body 已验证key/value。 @returns 原Go成功信封。 */
 @Put() @Header('Cache-Control','no-store') @ApiOperation({summary:'保存站点设置并即时影响运行行为'})
 async update(@Req()req:Request,@Body()body:unknown){await this.settings.update(req,object(body));return{success:true,message:''};}
 /** @param req root浏览器请求。 @param body confirmed=true。 @returns 持久化v1支付声明，不自动启用任何支付商。 */
 @Post('payment_compliance') @HttpCode(200) @Header('Cache-Control','no-store') @ApiOperation({summary:'记录Go兼容支付声明（仅root浏览器会话）'})
 async payments(@Req()req:Request,@Body()body:unknown){await this.settings.confirmPayments(req,object(body).confirmed);return{success:true,message:''};}
}
