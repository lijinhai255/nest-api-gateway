import { Body, Controller, Get, HttpCode, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { object, string } from '../../common/input.js';
import { AuthService } from '../auth/auth.service.js';
import { PricingService } from './pricing.service.js';

/** 预览/转换请求字段，草稿采用原版Price键名且完整替换。 */
const draftSchema={type:'object' as const,required:['model_name','pricing'],properties:{model_name:{type:'string' as const,maxLength:256},pricing:{type:'object' as const,description:'完整模型价格草稿；ModelPrice/ModelRatio等为非负数，billing_setting.billing_mode为ratio或tiered_expr，billing_setting.billing_expr为安全公式',additionalProperties:true}}};
/** 管理员价格配置真实接口；管理session与业务API Key完全分开认证。 */
@ApiTags('模型计价配置')
@ApiBearerAuth('session')
@Controller('api/option/model_pricing')
export class PricingController {
  /** @param auth 管理员认证服务。 @param pricing 同一计价/配置服务。 */
  constructor(private readonly auth:AuthService,private readonly pricing:PricingService){}
  /** @param req 当前会话。 @param model 重复model查询，省略列全部。 @returns 前端价格编辑器配置、有效值和CAS版本。 */
  @Get()
  @ApiOperation({summary:'读取模型计价配置与CAS版本（root会话）'})
  @ApiQuery({name:'model',required:false,isArray:true,type:String})
  @ApiResponse({status:200,description:'success/data: entries[{model_name,configured,effective,version,cache_write_mode,billing_details,plugin_variants?}], options, empty_version'})
  async config(@Req()req:Request,@Query('model')model?:string|string[]){await this.auth.requireRoot(req);return{success:true,message:'',data:await this.pricing.config(model===undefined?[]:Array.isArray(model)?model:[model])};}
  /** @param req 当前会话。 @returns 真实插件计费缺口；没有真实插件也不伪造兼容项。 */
  @Get('issues')
  @ApiOperation({summary:'读取插件模型计价问题（root会话）'})
  @ApiResponse({status:200,description:'success/data: [{model_name,plugin_key,plugin_name,reason:unconfigured|incompatible|stale}]'})
  async issues(@Req()req:Request){await this.auth.requireRoot(req);return{success:true,message:'',data:await this.pricing.issues()};}
  /** @param req 当前会话。 @param body changes完整草稿和expected_version。 @returns 原子CAS保存结果；陈旧版本409。 */
  @Patch()
  @ApiOperation({summary:'原子保存模型价格（root会话，版本冲突409）'})
  @ApiBody({schema:{type:'object',required:['changes'],properties:{changes:{type:'array',minItems:1,maxItems:1000,items:{type:'object',required:['model_name','expected_version','pricing'],properties:{model_name:{type:'string'},expected_version:{type:'string',description:'上次GET/empty_version的SHA256'},pricing:{type:'object',additionalProperties:true},reset:{type:'boolean',description:'true恢复原版内置配置'}}}}}}})
  @ApiResponse({status:200,description:'success/data: {updated_models:string[]}'})
  @ApiResponse({status:409,description:'CAS冲突，整个批次未写入'})
  async update(@Req()req:Request,@Body()body:unknown){await this.auth.requireRoot(req);return{success:true,message:'',data:await this.pricing.update(object(body).changes)};}
  /** @param req 当前会话。 @param body 未保存草稿。 @returns 有效规则预览，无写库/付费请求。 */
  @Post('preview')@HttpCode(200)
  @ApiOperation({summary:'预览模型价格规则，不保存、不调用厂商'})@ApiBody({schema:draftSchema})
  @ApiResponse({status:200,description:'success/data: {effective,cache_write_mode,billing_details}'})
  async preview(@Req()req:Request,@Body()body:unknown){await this.auth.requireRoot(req);const input=object(body);return{success:true,message:'',data:await this.pricing.preview(string(input,'model_name'),input.pricing)};}
  /** @param req 当前会话。 @param body 旧价格草稿。 @returns 可审阅公式或unsupported_reason，不隐式保存。 */
  @Post('convert')@HttpCode(200)
  @ApiOperation({summary:'将文本/缓存旧计价草稿转换为安全公式'})@ApiBody({schema:draftSchema})
  @ApiResponse({status:200,description:'success/data: {effective,expression?,unsupported_reason?,cache_write_mode,billing_details}'})
  async convert(@Req()req:Request,@Body()body:unknown){await this.auth.requireRoot(req);const input=object(body);return{success:true,message:'',data:await this.pricing.convert(string(input,'model_name'),input.pricing)};}
}
