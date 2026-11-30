import {Controller,Get,Header,Req,UseFilters} from '@nestjs/common';
import {ApiBearerAuth,ApiOperation,ApiResponse,ApiTags} from '@nestjs/swagger';
import type{Request}from'express';
import {ApiErrorFilter}from'../../common/api-error.filter.js';
import {CriticalRateLimitService}from'../security/critical-rate-limit.service.js';
import {KeyUsageService}from'./key-usage.service.js';
import {keyUsageResponse,keyLogResponse}from'./key-usage.swagger.js';

/** 只读Key入口，与管理端会话和普通TokenAuth推理分开。 */
@ApiTags('Key usage') @ApiBearerAuth('api-key') @UseFilters(ApiErrorFilter) @Controller('api')
export class KeyUsageController{
 /** @param usage 专用公开投影。 @param critical 与Go相同先IP桶再认证，两个路由共享CT桶。 */
 constructor(private readonly usage:KeyUsageService,private readonly critical:CriticalRateLimitService){}
 /** @param req 外部只读Key请求。 @returns Go token_usage信封，过期/耗尽可读，显式禁用仍拒绝。 */
 @Get('usage/token') @Header('Cache-Control','no-store') @ApiOperation({summary:'Read own key budget, including expired or exhausted keys; owner wallet requires explicit key permission'})
 @ApiResponse({status:200,schema:keyUsageResponse})
 async current(@Req()req:Request){await this.critical.check(req);return this.usage.usage(req);}
 /** @param req 外部只读Key请求，查询参数不能切换token/用户。 @returns 最近1000条且始终ordinary隐私投影的Go日志。 */
 @Get('log/token') @Header('Cache-Control','no-store') @ApiOperation({summary:'Read latest 1000 logs of this API key with ordinary visibility, including root-owned keys'})
 @ApiResponse({status:200,schema:keyLogResponse})
 async logs(@Req()req:Request){await this.critical.check(req);return this.usage.logs(req);}
}
