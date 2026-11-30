import {Module,RequestMethod,type NestModule,type MiddlewareConsumer}from'@nestjs/common';
import type{Request,Response,NextFunction}from'express';
import {DatabaseModule}from'../../infrastructure/database/database.module.js';
import {ApiKeysModule}from'../api-keys/api-keys.module.js';
import {CriticalRateLimitService}from'../security/critical-rate-limit.service.js';
import {KeyUsageService}from'./key-usage.service.js';
import {KeyUsageController}from'./key-usage.controller.js';

/** 专用Key只读宿主；Root最终显式装配，不改变签名artifact或管理会话。 */
@Module({imports:[DatabaseModule,ApiKeysModule],providers:[KeyUsageService,CriticalRateLimitService],controllers:[KeyUsageController]})
export class KeyUsageModule implements NestModule{
 /** @param consumer 仅两个专用路径的CORS；预检在CT/IP认证前204，与Go路由中间件时序相同。 @returns 注册局部中间件，不启用站点全局CORS。 */
 configure(consumer:MiddlewareConsumer):void{
  consumer.apply((req:Request,res:Response,next:NextFunction)=>{
   res.setHeader('Access-Control-Allow-Origin','*');res.setHeader('Access-Control-Allow-Credentials','true');
   if(req.method==='OPTIONS'){res.setHeader('Access-Control-Allow-Methods','GET,POST,PUT,DELETE,OPTIONS');res.setHeader('Access-Control-Allow-Headers','*');res.status(204).end();return;}next();
  }).forRoutes({path:'api/usage/token',method:RequestMethod.ALL},{path:'api/log/token',method:RequestMethod.ALL});
 }
}
