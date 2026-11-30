import {BadRequestException,Injectable,UnauthorizedException}from'@nestjs/common';
import {randomBytes}from'node:crypto';
import {DatabaseService}from'../../infrastructure/database/database.service.js';
import {SecretsService}from'../../common/secrets.service.js';
import {pagination}from'../../common/input.js';
import {readGoOptions}from'../../infrastructure/settings/go-options.js';
import {PAYMENT_TERMS_VERSION,paymentComplianceConfirmed,topupSearchPattern}from'./wallet.policy.js';

/** 钱包只读配置/历史与非资金推广码；加款及推广转入交给Billing。 */
@Injectable()
export class WalletService {
 /** @param database 唯一PG池。 @param secrets 仅用于读取安全公开设置白名单。 */
 constructor(private readonly database:DatabaseService,private readonly secrets:SecretsService){}
 /** @returns 原版TopupInfo契约；没有实现真实支付的provider全部false，不把商户凭证带到前端。 */
 async info(){
  const options=await readGoOptions(this.database,this.secrets),confirmed=paymentComplianceConfirmed(options);
  // preset/discount是原版安全公开配置，不用于当前切片创建支付订单。
  const preset:unknown=JSON.parse(options['payment_setting.amount_options']??'[10,20,50,100,200,500]'),discount:unknown=JSON.parse(options['payment_setting.amount_discount']??'{}');
  if(!Array.isArray(preset)||preset.length>100||preset.some(value=>typeof value!=='number'||!Number.isSafeInteger(value)||value<0)||!discount||typeof discount!=='object'||Array.isArray(discount)||Object.values(discount).some(value=>typeof value!=='number'||!Number.isFinite(value)||value<0))throw new Error('Invalid public top-up configuration');
  /** @param key 原Go公开最小金额键。 @returns 合法非负安全整数，否则拒绝输出损坏配置。 */
  const minimum=(key:string):number=>{const raw=options[key]??'1';if(!/^\d+$/u.test(raw)||!Number.isSafeInteger(Number(raw)))throw new Error('Invalid top-up minimum');return Number(raw);};
  return{enable_online_topup:false,enable_stripe_topup:false,enable_creem_topup:false,enable_waffo_topup:false,enable_waffo_pancake_topup:false,enable_redemption:confirmed,payment_compliance_confirmed:confirmed,payment_compliance_terms_version:PAYMENT_TERMS_VERSION,pay_methods:[],creem_products:[],waffo_pay_methods:[],min_topup:minimum('MinTopUp'),stripe_min_topup:minimum('StripeMinTopUp'),waffo_min_topup:minimum('WaffoMinTopUp'),waffo_pancake_min_topup:minimum('WaffoPancakeMinTopUp'),amount_options:preset,discount,topup_link:options.TopUpLink??''};
 }
 /** @param userId 已认证当前用户。 @returns 原版4字符推广码，首次并发生成只保存一个，不修改任何额度。 */
 async affiliateCode(userId:number):Promise<string>{
  return this.database.transaction(async client=>{
   const user=(await client.query('SELECT aff_code,status,deleted_at FROM users WHERE id=$1 FOR UPDATE',[userId])).rows[0];if(!user||user.status!==1||user.deleted_at)throw new UnauthorizedException('Authentication required');if(user.aff_code)return String(user.aff_code);
   // 只为新码串行化碰撞检查，不给历史来源重复码加破坏性UNIQUE约束。
   await client.query('SELECT pg_advisory_xact_lock(739201021)');
   for(let attempt=0;attempt<20;attempt++){
    const code=randomBytes(3).toString('base64url').replaceAll('-','a').replaceAll('_','b');
    if(!(await client.query('SELECT 1 FROM users WHERE aff_code=$1 LIMIT 1',[code])).rowCount){await client.query('UPDATE users SET aff_code=$1,updated_at=now()WHERE id=$2',[code,userId]);return code;}
   }
   throw new Error('Affiliate code allocation failed');
  });
 }
 /** @param query 前端分页和订单号搜索。 @param owner 普通用户传本人，仅近30天；管理员省略表示全平台全部时间。 @returns 原版完整订单字段和分页统计，不重放历史充值。 */
 async history(query:Record<string,string>,owner?:number){
  const page=pagination(query),keyword=query.keyword??'',where:string[]=[],values:unknown[]=[];
  if(typeof keyword!=='string')throw new BadRequestException('Invalid top-up search');
  if(owner!==undefined){values.push(owner,Math.floor(Date.now()/1000)-30*86400);where.push(`user_id=$1 AND create_time>=$2`);}
  if(keyword){values.push(topupSearchPattern(keyword));where.push(`trade_no LIKE $${values.length} ESCAPE '!'`);}
  const filter=where.length?`WHERE ${where.join(' AND ')}`:'';
  return this.database.transaction(async client=>{
   // 搜索count最多10000，与源安全上限一致；不在未搜索的普通列表伪造total。
   const countSql=keyword?`SELECT count(*)AS count FROM(SELECT 1 FROM top_ups ${filter} LIMIT 10000)bounded`:`SELECT count(*)AS count FROM top_ups ${filter}`;
   const total=Number((await client.query(countSql,values)).rows[0].count),rows=(await client.query(`SELECT * FROM top_ups ${filter} ORDER BY id DESC LIMIT $${values.length+1} OFFSET $${values.length+2}`,[...values,page.page_size,page.offset])).rows;
   return{items:rows.map(row=>({id:Number(row.id),user_id:Number(row.user_id),amount:Number(row.amount),money:Number(row.money),trade_no:String(row.trade_no),payment_method:String(row.payment_method),payment_provider:String(row.payment_provider),create_time:Number(row.create_time),complete_time:Number(row.complete_time),status:String(row.status)})),total,page:page.page,page_size:page.page_size};
  });
 }
}
