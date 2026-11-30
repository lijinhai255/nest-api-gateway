import { signedWallet } from './signed-wallet.js';
import {BadRequestException}from'@nestjs/common';
import {randomUUID}from'node:crypto';
import {integer}from'../../common/input.js';
import type {SecretsService}from'../../common/secrets.service.js';
import type {DatabaseService}from'../../infrastructure/database/database.service.js';
import {requirePaymentCompliance}from'../wallet/wallet.policy.js';

/** 最大钱包额度采用项目JS安全整数范围，运算先用BigInt。 */
const MAX_BALANCE=BigInt(Number.MAX_SAFE_INTEGER);
/** @param before 锁定后的PG BIGINT余额。 @param amount 正安全整数增量。 @returns 精确的新余额；超界返回业务400且由调用方回滚。 */
function creditedBalance(before:unknown,amount:number):number {
 const balance=signedWallet(before),after=balance+BigInt(amount);
 if(after>MAX_BALANCE)throw new BadRequestException('Wallet quota limit exceeded');
 return Number(after);
}
/**
 * 原子兑换唯一轮次：gate→voucher锁→user锁→CAS→真实钱包事件及Go充值日志。
 * @param database Billing唯一数据源，不接收Go库或第二池。
 * @param userId 管理会话确认的本人，不从请求体取owner。
 * @param codeHash 高熵兑换码SHA256，方法不持有或记录明文码。
 * @param secrets 仅解码既有gate的服务端密钥。
 * @returns 已入账正额度；任何错误回滚voucher/余额/事件/日志，错误不泄露码状态。
 */
export async function redeemWalletCredit(database:DatabaseService,userId:number,codeHash:string,secrets:SecretsService):Promise<number>{
 integer(userId,0,1);
 if(!/^[a-f0-9]{64}$/u.test(codeHash))throw new BadRequestException('Redemption failed, please try again later');
 return database.transaction(async client=>{
  await requirePaymentCompliance(client,secrets);
  // code在整个领取期间持有行锁，同一enabled轮次只允许一次CAS成功。
  const code=(await client.query('SELECT * FROM redemptions WHERE key_hash=$1 AND deleted_at IS NULL FOR UPDATE',[codeHash])).rows[0];
  if(!code||code.status!==1||Number(code.expired_time)!==0&&Number(code.expired_time)<Math.floor(Date.now()/1000))throw new BadRequestException('Redemption failed, please try again later');
  try{
   // user串行化同账号不同兑换码/推广/模型预留，容量失败不消耗兑换码。
   const user=(await client.query('SELECT id,username,quota,status,group_name,deleted_at FROM users WHERE id=$1 FOR UPDATE',[userId])).rows[0];
   if(!user||user.status!==1||user.deleted_at)throw new Error('Wallet owner unavailable');
   const amount=integer(Number(code.quota),0,1),after=creditedBalance(user.quota,amount),transactionId=randomUUID(),now=Math.floor(Date.now()/1000);
   const consumed=await client.query('UPDATE redemptions SET status=3,redeemed_time=$1,used_user_id=$2 WHERE id=$3 AND status=1 AND use_generation=$4 AND deleted_at IS NULL',[now,userId,code.id,code.use_generation]);
   if(consumed.rowCount!==1)throw new Error('Voucher state changed');
   // 必须验证实际写入，不让触发器抑制/改写余额后仍消耗兑换码并创建信用事件。
   const persisted=await client.query('UPDATE users SET quota=$1,updated_at=now()WHERE id=$2 RETURNING quota',[after,userId]);
   if(persisted.rowCount!==1||persisted.rows.length!==1||signedWallet(persisted.rows[0]!.quota)!==BigInt(after))throw new Error('Wallet credit was not applied');
   await client.query("INSERT INTO wallet_transactions(id,user_id,actor_id,kind,amount,balance_before,balance_after,redemption_id,redemption_generation)VALUES($1,$2,$2,'redemption',$3,$4,$5,$6,$7)",[transactionId,userId,amount,user.quota,after,code.id,code.use_generation]);
   // Go RecordLog(typeTopup)的quota字段本来为0，实际信用额由钱包事件和说明保留。
   const other=JSON.stringify({wallet_transaction_id:transactionId,credit_quota:amount,redemption_id:Number(code.id)});
   await client.query("INSERT INTO usage_logs(user_id,token_id,channel,model_name,type,quota,prompt_tokens,completion_tokens,use_time,is_stream,content,group_name,source_username,other,wallet_transaction_id)VALUES($1,NULL,0,'',1,0,0,0,0,false,$2,$3,$4,$5,$6)",[userId,`Topped up ${amount} quota units with a redemption code, code ID ${code.id}`,user.group_name,user.username,other,transactionId]);
   return amount;
  }catch{
   // 不返回overflow/disabled/duplicate等细分码状态，也不把keyHash写入错误信息。
   throw new BadRequestException('Redemption failed, please try again later');
  }
 });
}
/**
 * 同一用户推广额度转为钱包额度，守恒转移，不增加used/request_count/历史推广收入。
 * @param database Billing唯一事务入口。
 * @param userId 当前会话owner。
 * @param amount 至少500000的正安全整数。
 * @param secrets 事务内验证原版compliance gate。
 * @returns 原子扣减aff_quota/增加quota并写审计；不足/溢出400，无部分变更。
 */
export async function transferAffiliateCredit(database:DatabaseService,userId:number,amount:number,secrets:SecretsService):Promise<void>{
 integer(userId,0,1);integer(amount,0,500000);
 await database.transaction(async client=>{
  await requirePaymentCompliance(client,secrets);
  const user=(await client.query('SELECT quota,aff_quota,status,deleted_at FROM users WHERE id=$1 FOR UPDATE',[userId])).rows[0];
  if(!user||user.status!==1||user.deleted_at)throw new BadRequestException('Wallet owner unavailable');
  const affiliate=BigInt(String(user.aff_quota)),afterAffiliate=affiliate-BigInt(amount),after=creditedBalance(user.quota,amount),transactionId=randomUUID();
  if(afterAffiliate<0n)throw new BadRequestException('Invitation quota is insufficient');
  // 两种资产的实际RETURNING必须同时守恒，失败交同一事务撤销全部转入。
  const persisted=await client.query('UPDATE users SET quota=$1,aff_quota=$2,updated_at=now()WHERE id=$3 RETURNING quota,aff_quota',[after,afterAffiliate.toString(),userId]);
  if(persisted.rowCount!==1||persisted.rows.length!==1||signedWallet(persisted.rows[0]!.quota)!==BigInt(after)||String(persisted.rows[0]!.aff_quota)!==afterAffiliate.toString())throw new BadRequestException('Wallet transfer was not applied');
  await client.query("INSERT INTO wallet_transactions(id,user_id,actor_id,kind,amount,balance_before,balance_after,affiliate_before,affiliate_after)VALUES($1,$2,$2,'affiliate_transfer',$3,$4,$5,$6,$7)",[transactionId,userId,amount,user.quota,after,user.aff_quota,afterAffiliate.toString()]);
 });
}
