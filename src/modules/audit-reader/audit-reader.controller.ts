import {Controller,Get,Header,Query,Req} from '@nestjs/common';
import {ApiBearerAuth,ApiOperation,ApiQuery,ApiResponse,ApiTags} from '@nestjs/swagger';
import type {Request} from 'express';
import {AuditReaderService} from './audit-reader.service.js';

/** Go固定19公开字段描述，不包含导入fingerprint/ordinal等存储私有列。 */
const eventSchema={type:'object' as const,additionalProperties:false,properties:{id:{type:'integer' as const,format:'int64'},event_id:{type:'string' as const},user_id:{type:'integer' as const,format:'int64'},username:{type:'string' as const},actor_role:{type:'integer' as const},created_at:{type:'integer' as const,format:'int64'},category:{type:'string' as const},action:{type:'string' as const},token_ref:{type:'string' as const},auth_method:{type:'string' as const},ip:{type:'string' as const},user_agent:{type:'string' as const},method:{type:'string' as const},route:{type:'string' as const},status:{type:'integer' as const},success:{type:'boolean' as const},request_id:{type:'string' as const},content:{type:'string' as const},other:{type:'object' as const,additionalProperties:true,description:'Go audit metadata projected for root/admin/self; self always strips privileged metadata'}}};
/** 固定Go审计分页描述；空页保留total，其他字段沿事件schema白名单。 */
const pageSchema={type:'object' as const,properties:{success:{type:'boolean' as const},message:{type:'string' as const},data:{type:'object' as const,properties:{items:{type:'array' as const,items:eventSchema},total:{type:'integer' as const,format:'int64'},page:{type:'integer' as const},page_size:{type:'integer' as const}}}}};

/** 只有Root后续根装配才上线；本模块的测试host不扩大其他管理路由。 */
@Controller('api/audit')
@ApiTags('Audit')
@ApiBearerAuth('session')
@ApiQuery({name:'p',required:false,type:Number})
@ApiQuery({name:'page_size',required:false,type:Number})
@ApiQuery({name:'ps',required:false,type:Number})
@ApiQuery({name:'size',required:false,type:Number})
@ApiQuery({name:'category',required:false,enum:['login','security','operation','access_token']})
@ApiQuery({name:'token_ref',required:false})
@ApiQuery({name:'exclude_token_ref',required:false})
@ApiQuery({name:'request_id',required:false})
@ApiQuery({name:'start_timestamp',required:false,type:String})
@ApiQuery({name:'end_timestamp',required:false,type:String})
@ApiQuery({name:'success',required:false,enum:['true','false']})
export class AuditReaderController {
  /** @param reader 认证交易与固定SQL投影，不接收客户端指定的权限范围。 */
  constructor(private readonly reader:AuditReaderService){}
  /** @param req 当前真实管理请求。 @param query 原Go过滤参数。 @returns Admin audit.read或Root的分页审计，不按owner现角色过滤。 */
  @Get()
  @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Read audit events with current audit.read permission'})
  @ApiQuery({name:'username',required:false})
  @ApiResponse({status:200,schema:pageSchema})
  async all(@Req() req:Request,@Query() query:Record<string,unknown>){return this.reader.read(req,query,false);}
  /** @param req 当前UserAuth/PAT usage.read请求。 @param query owner/username不会从中读取。 @returns 仅本人事件；Root也使用self元数据投影。 */
  @Get('self')
  @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Read own audit events; query cannot select another owner'})
  @ApiResponse({status:200,schema:pageSchema})
  async own(@Req() req:Request,@Query() query:Record<string,unknown>){return this.reader.read(req,query,true);}
}
