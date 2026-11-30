import {Body,Controller,Delete,ForbiddenException,Get,Header,HttpCode,Param,Post,Put,Query,Req}from'@nestjs/common';
import {ApiBearerAuth,ApiBody,ApiOperation,ApiQuery,ApiResponse,ApiTags,type SchemaObject}from'@nestjs/swagger';
import type {Request}from'express';
import {id,object}from'../../common/input.js';
import {AuthService}from'../auth/auth.service.js';
import {RedemptionsService}from'./redemptions.service.js';

/** 管理员可见原版完整代码行；明文key是持有者资金凭证，所有响应no-store。 */
const codeSchema:SchemaObject={type:'object',required:['id','user_id','name','key','status','quota','created_time','redeemed_time','expired_time','used_user_id'],properties:{id:{type:'integer'},user_id:{type:'integer'},name:{type:'string'},key:{type:'string',description:'授权管理员查看的原版32字符兑换码；数据库仅密文'},status:{type:'integer',enum:[1,2,3]},quota:{type:'integer',minimum:1,maximum:Number.MAX_SAFE_INTEGER,description:'额度单位，500000=1 USD'},created_time:{type:'integer'},redeemed_time:{type:'integer'},expired_time:{type:'integer',description:'Unix秒，0永不过期'},used_user_id:{type:'integer'}}};
/** 创建/完整更新的原版字段，不接受自定义key/owner/已用时间。 */
const draftSchema:SchemaObject={type:'object',required:['name','quota'],properties:{id:{type:'integer'},name:{type:'string',minLength:1,maxLength:20},quota:{type:'integer',minimum:1,maximum:Number.MAX_SAFE_INTEGER},expired_time:{type:'integer',minimum:0},count:{type:'integer',minimum:1,maximum:100,description:'仅创建使用'}}};
/** @param data 本接口真实data契约。 @returns 管理端成功信封。 */
function response(data:SchemaObject):SchemaObject{return{type:'object',required:['success','data'],properties:{success:{type:'boolean'},message:{type:'string'},data}};}

/** 原Go管理员兑换码8路由；PAT由requireUser按已有redemption:read/write路由策略授权。 */
@ApiTags('Redemption codes')@ApiBearerAuth('session')
@ApiResponse({status:401,description:'Dashboard session or matching scoped personal token required'})
@ApiResponse({status:403,description:'Administrator role>=10; create requires existing current payment compliance confirmation'})
@Controller('api/redemption')
export class RedemptionsController {
 /** @param auth 真实会话/PAT认证。 @param codes 原子管理代码存储。 */
 constructor(private readonly auth:AuthService,private readonly codes:RedemptionsService){}
 /** @param req 当前凭证。 @returns 先当前Admin10角色门再PAT静态scope，普通用户403且不更新访问元数据；返回真实管理员id。 */
 private async admin(req:Request):Promise<number>{const actor=await this.auth.requireUser(req,10);if(actor.user.role<10)throw new ForbiddenException('Administrator permission required');return actor.user.id;}
 /** @param req 管理凭证。 @param query 原版分页。 @returns 完整授权码列表及准确总数。 */
 @Get()@Header('Cache-Control','no-store')@ApiOperation({summary:'List redemption codes as administrator'})
 @ApiQuery({name:'p',required:false,type:Number})@ApiQuery({name:'page_size',required:false,type:Number})
 @ApiResponse({status:200,schema:response({type:'object',properties:{items:{type:'array',items:codeSchema},total:{type:'integer'},page:{type:'integer'},page_size:{type:'integer'}}})})
 async list(@Req()req:Request,@Query()query:Record<string,string>){await this.admin(req);return{success:true,message:'',data:await this.codes.list(query)};}
 /** @param req 管理凭证。 @param query keyword名称前缀/ID及status=1/2/3/expired。 @returns 原版分页过滤结果。 */
 @Get('search')@Header('Cache-Control','no-store')@ApiOperation({summary:'Search code names/IDs and actual expired status'})
 @ApiQuery({name:'keyword',required:false,type:String})@ApiQuery({name:'status',required:false,enum:['1','2','3','expired']})
 async search(@Req()req:Request,@Query()query:Record<string,string>){return this.list(req,query);}
 /** @param req 管理凭证。 @returns 实际软删的used/disabled/expired数量。 */
 @Delete('invalid')@Header('Cache-Control','no-store')@ApiOperation({summary:'Soft-delete invalid codes, preserving wallet history'})@ApiResponse({status:200,schema:response({type:'integer'})})
 async invalid(@Req()req:Request){return{success:true,message:'',data:await this.codes.deleteInvalid(await this.admin(req))};}
 /** @param req 管理凭证。 @param value 正代码ID。 @returns 原版单行及授权明文key。 */
 @Get(':id')@Header('Cache-Control','no-store')@ApiOperation({summary:'Read one authorized redemption code'})@ApiResponse({status:200,schema:response(codeSchema)})
 async get(@Req()req:Request,@Param('id')value:string){await this.admin(req);return{success:true,message:'',data:await this.codes.get(id(value))};}
 /** @param req 管理凭证。 @param body 完整发行草稿。 @returns 整批实际创建的新代码数组。 */
 @Post()@HttpCode(200)@Header('Cache-Control','no-store')@ApiOperation({summary:'Issue 1–100 encrypted codes with current compliance gate'})@ApiBody({schema:draftSchema})@ApiResponse({status:200,schema:response({type:'array',items:{type:'string'}})})
 async create(@Req()req:Request,@Body()body:unknown){return{success:true,message:'',data:await this.codes.create(await this.admin(req),body)};}
 /** @param req 管理凭证。 @param body 最多1000个ids。 @returns 实际软删行数，缺失编号不伪计数。 */
 @Post('batch')@HttpCode(200)@Header('Cache-Control','no-store')@ApiOperation({summary:'Soft-delete selected code IDs atomically'})@ApiBody({schema:{type:'object',required:['ids'],properties:{ids:{type:'array',minItems:1,maxItems:1000,items:{type:'integer',minimum:1}}}}})@ApiResponse({status:200,schema:response({type:'integer'})})
 async batch(@Req()req:Request,@Body()body:unknown){return{success:true,message:'',data:await this.codes.deleteBatch(await this.admin(req),object(body).ids)};}
 /** @param req 管理凭证。 @param body id及原版草稿或status。 @param statusOnly Go非空旗标只改状态。 @returns 实际更新行，显式重新启用产生新兑换轮次。 */
 @Put()@Header('Cache-Control','no-store')@ApiOperation({summary:'Update draft, or status with nonempty status_only; re-enable creates a new redemption generation'})@ApiQuery({name:'status_only',required:false,type:String})@ApiBody({schema:{...draftSchema,required:['id'],properties:{...draftSchema.properties,status:{type:'integer',enum:[1,2,3]}}}})@ApiResponse({status:200,schema:response(codeSchema)})
 async update(@Req()req:Request,@Body()body:unknown,@Query('status_only')statusOnly?:string){return{success:true,message:'',data:await this.codes.update(await this.admin(req),body,statusOnly!==undefined&&statusOnly!=='')};}
 /** @param req 管理凭证。 @param value 正ID。 @returns 实际软删完成，历史钱包记录保留。 */
 @Delete(':id')@Header('Cache-Control','no-store')@ApiOperation({summary:'Soft-delete a code without deleting credited wallet transactions'})
 async remove(@Req()req:Request,@Param('id')value:string){await this.codes.delete(await this.admin(req),id(value));return{success:true,message:''};}
}
