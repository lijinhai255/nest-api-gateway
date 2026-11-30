import {Body,Controller,ForbiddenException,Get,Header,HttpCode,Post,Query,Req}from'@nestjs/common';
import {ApiBearerAuth,ApiBody,ApiOperation,ApiResponse,ApiTags,type SchemaObject}from'@nestjs/swagger';
import type {Request}from'express';
import {integer,object,string}from'../../common/input.js';
import {keyHash,SecretsService}from'../../common/secrets.service.js';
import {AuthService}from'../auth/auth.service.js';
import {BillingService}from'../billing/billing.service.js';
import {CriticalRateLimitService}from'../security/critical-rate-limit.service.js';
import {WalletService}from'./wallet.service.js';

/** 原版充值订单Money为实付金额、amount为原订单数量，均不从历史重放加款。 */
const orderSchema:SchemaObject={type:'object',properties:{id:{type:'integer'},user_id:{type:'integer'},amount:{type:'integer'},money:{type:'number'},trade_no:{type:'string'},payment_method:{type:'string'},payment_provider:{type:'string'},create_time:{type:'integer'},complete_time:{type:'integer'},status:{type:'string',enum:['pending','success','failed','expired']}}};
/** 充值历史分页；前端只需items/total，附带标准分页元数据。 */
const historySchema:SchemaObject={type:'object',properties:{success:{type:'boolean'},data:{type:'object',properties:{items:{type:'array',items:orderSchema},total:{type:'integer'},page:{type:'integer'},page_size:{type:'integer'}}}}};
/** 当前用户钱包6路由，服务端本人绑定；不接真实支付、短信、邮件或商户回调。 */
@ApiTags('Wallet')@ApiBearerAuth('session')@Controller('api/user')
export class WalletController {
 /** @param auth 会话及钱包PAT策略。 @param wallet 只读历史/配置。 @param billing 唯一资金入口。 @param secrets 仅gate解码。 @param critical 与Go相同的CT/UC持久节流。 */
 constructor(private readonly auth:AuthService,private readonly wallet:WalletService,private readonly billing:BillingService,private readonly secrets:SecretsService,private readonly critical:CriticalRateLimitService){}
 /** @param req 当前本人凭证。 @returns 原版topup信息，仅真实兑换能力可开启，在线支付false。 */
 @Get('topup/info')@Header('Cache-Control','no-store')@ApiOperation({summary:'Read wallet capabilities and existing payment compliance gate; online providers are disabled'})
 @ApiResponse({status:200,description:'success/data: enable_redemption, payment_compliance_confirmed, payment_compliance_terms_version, disabled online providers, pay_methods[], min_topup, amount_options, discount'})
 async info(@Req()req:Request){await this.auth.requireUser(req);return{success:true,message:'',data:await this.wallet.info()};}
 /** @param req 本人会话/PAT。 @param query 原版分页和trade_no受限LIKE搜索。 @returns 本人最近30天，不使用请求中的user_id。 */
 @Get('topup/self')@Header('Cache-Control','no-store')@ApiOperation({summary:'Read only the current user’s top-up records within the original 30-day window'})@ApiResponse({status:200,schema:historySchema})
 async selfHistory(@Req()req:Request,@Query()query:Record<string,string>){const actor=await this.auth.requireUser(req);return{success:true,message:'',data:await this.wallet.history(query,actor.user.id)};}
 /** @param req 先当前role10角色门再PAT billing:read；本人历史另保留User1。 @param query 分页/订单搜索。 @returns 全平台全部时间的真实充值历史。 */
 @Get('topup')@Header('Cache-Control','no-store')@ApiOperation({summary:'Read full historical top-up records as administrator (no credit replay)'})@ApiResponse({status:200,schema:historySchema})
 async allHistory(@Req()req:Request,@Query()query:Record<string,string>){const actor=await this.auth.requireUser(req,10);if(actor.user.role<10)throw new ForbiddenException('Administrator permission required');return{success:true,message:'',data:await this.wallet.history(query)};}
 /** @param req 当前本人，Go CT/IP限流。 @param input 兑换key，任何owner/余额字段均不参与记账。 @returns 原子实际增加的额度，500000=1USD。 */
 @Post('topup')@HttpCode(200)@Header('Cache-Control','no-store')@ApiOperation({summary:'Redeem a code exactly once per explicit generation with atomic wallet credit'})@ApiBody({schema:{type:'object',required:['key'],properties:{key:{type:'string',maxLength:256}}}})@ApiResponse({status:200,description:'success/data is credited integer quota; no model reservation or used quota is fabricated'})
 async redeem(@Req()req:Request,@Body()input:unknown){const actor=await this.auth.requireUser(req);await this.critical.check(req);const key=string(object(input),'key',undefined,256);return{success:true,message:'',data:await this.billing.redeemWalletCode(actor.user.id,keyHash(key),this.secrets)};}
 /** @param req 当前本人。 @returns 原版稳定4字符推广码，不修改资金。 */
 @Get('aff')@Header('Cache-Control','no-store')@ApiOperation({summary:'Read or allocate the current user’s stable affiliate code'})@ApiResponse({status:200,description:'success/data is the 4-character affiliate code'})
 async affiliate(@Req()req:Request){const actor=await this.auth.requireUser(req);return{success:true,message:'',data:await this.wallet.affiliateCode(actor.user.id)};}
 /** @param req 当前本人，Go UC/aff-transfer用户桶。 @param input 至少500000额度单位。 @returns aff_quota转入余额，历史推广收入/used/request_count不变。 */
 @Post('aff_transfer')@HttpCode(200)@Header('Cache-Control','no-store')@ApiOperation({summary:'Transfer own affiliate quota to wallet atomically, minimum 500000 quota'})@ApiBody({schema:{type:'object',required:['quota'],properties:{quota:{type:'integer',minimum:500000,maximum:Number.MAX_SAFE_INTEGER}}}})@ApiResponse({status:200,description:'Transfer completed; no payment request or chat reservation is created'})
 async transfer(@Req()req:Request,@Body()input:unknown){const actor=await this.auth.requireUser(req);await this.critical.check(req,{ip:false,userId:actor.user.id,scope:'aff-transfer'});await this.billing.transferAffiliateQuota(actor.user.id,integer(object(input).quota,0,500000),this.secrets);return{success:true,message:'Transfer successful',data:null};}
}
