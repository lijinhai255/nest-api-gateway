import {BadRequestException,ForbiddenException,Injectable,NotFoundException}from'@nestjs/common';
import {randomBytes}from'node:crypto';
import {DatabaseService}from'../../infrastructure/database/database.service.js';
import type {SqlTransaction}from'../../infrastructure/database/database.types.js';
import {keyHash,SecretsService}from'../../common/secrets.service.js';
import {integer,object,pagination}from'../../common/input.js';
import {requirePaymentCompliance}from'../wallet/wallet.policy.js';
import {redemptionDraft,redemptionIDs}from'./redemption.input.js';

/** 代码管理只发行/修改凭证；实际加款仅由Billing兑换事务执行。 */
@Injectable()
export class RedemptionsService {
 /** @param database 唯一PG池。 @param secrets 兑换码密文，授权读时才解密。 */
 constructor(private readonly database:DatabaseService,private readonly secrets:SecretsService){}
 /** @param client 同一管理事务。 @param actorId 已认证管理员编号。 @returns 重验角色/状态，不因认证后降权继续发行。 */
 private async admin(client:SqlTransaction,actorId:number):Promise<void>{const actor=(await client.query('SELECT role,status,deleted_at FROM users WHERE id=$1 FOR SHARE',[actorId])).rows[0];if(!actor||Number(actor.role)<10||actor.status!==1||actor.deleted_at)throw new ForbiddenException('Administrator permission required');}
 /** @param row 受限查询返回的兑换码行。 @returns 前端完整原版字段，不返回hash/ciphertext/内部generation。 */
 private serialize(row:Record<string,unknown>){return{id:Number(row.id),user_id:Number(row.user_id),name:String(row.name),key:this.secrets.decrypt(String(row.key_ciphertext)),status:Number(row.status),quota:Number(row.quota),created_time:Number(row.created_time),redeemed_time:Number(row.redeemed_time),expired_time:Number(row.expired_time),used_user_id:Number(row.used_user_id)};}
 /** @param query 前端p/page_size/keyword/status。 @returns 全库管理列表，search支持Go名称前缀/编号及expired过滤。 */
 async list(query:Record<string,string>){
  const page=pagination(query),keyword=query.keyword??'',status=query.status??'',filters=['deleted_at IS NULL'],values:unknown[]=[];
  if(typeof keyword!=='string'||keyword.length>256||typeof status!=='string')throw new BadRequestException('Invalid redemption search');
  if(keyword){values.push(`${keyword}%`);const slot=values.length;if(/^[+-]?\d+$/u.test(keyword)&&Number.isSafeInteger(Number(keyword))){values.push(Number(keyword));filters.push(`(name LIKE $${slot} OR id=$${values.length})`);}else filters.push(`name LIKE $${slot}`);}
  const now=Math.floor(Date.now()/1000);
  if(status==='expired'){values.push(now);filters.push(`status=1 AND expired_time<>0 AND expired_time<$${values.length}`);}
  else if(status==='1'){values.push(now);filters.push(`status=1 AND(expired_time=0 OR expired_time>=$${values.length})`);}
  else if(status==='2'||status==='3'){values.push(Number(status));filters.push(`status=$${values.length}`);}
  // where只由固定SQL片段组成，用户keyword和状态从不插入SQL标识符。
  const where=filters.join(' AND ');
  return this.database.transaction(async client=>{
   const total=Number((await client.query(`SELECT count(*)AS count FROM redemptions WHERE ${where}`,values)).rows[0].count);
   const rows=(await client.query(`SELECT * FROM redemptions WHERE ${where} ORDER BY id DESC LIMIT $${values.length+1} OFFSET $${values.length+2}`,[...values,page.page_size,page.offset])).rows;
   return{items:rows.map(row=>this.serialize(row)),total,page:page.page,page_size:page.page_size};
  });
 }
 /** @param codeId 正代码编号。 @returns 授权管理员可导出的原版key；不存在/软删404。 */
 async get(codeId:number){const row=(await this.database.query('SELECT * FROM redemptions WHERE id=$1 AND deleted_at IS NULL',[codeId])).rows[0];if(!row)throw new NotFoundException('Redemption code not found');return this.serialize(row);}
 /** @param actorId 已认证管理员，角色至少10。 @param input 前端完整发行草稿。 @returns 原版明文新代码数组，整批发行原子完成；不记录代码到审计。 */
 async create(actorId:number,input:unknown):Promise<string[]>{
  const draft=redemptionDraft(input,true),now=Math.floor(Date.now()/1000);
  return this.database.transaction(async client=>{
   await requirePaymentCompliance(client,this.secrets);await this.admin(client,actorId);
   const codes:string[]=[];
   for(let index=0;index<draft.count;index++){
    // 16随机字节保证128位熵和原版32字符形状，数据库不保存明文。
    const code=randomBytes(16).toString('hex'),encrypted=this.secrets.encrypt(code);
    await client.query('INSERT INTO redemptions(user_id,name,key_hash,key_ciphertext,quota,created_time,expired_time)VALUES($1,$2,$3,$4,$5,$6,$7)',[actorId,draft.name,keyHash(code),encrypted,draft.quota,now,draft.expired_time]);codes.push(code);
   }
   await client.query("INSERT INTO security_audit_events(user_id,event_key,params_json)VALUES($1,'redemption.create',$2)",[actorId,JSON.stringify({name:draft.name,count:draft.count,quota:draft.quota})]);return codes;
  });
 }
 /** @param actorId 管理员编号。 @param input id和完整草稿或status。 @param statusOnly Go非空status_only旗标。 @returns 实际更新后的代码；重启used码递增generation，旧资金事件不变。 */
 async update(actorId:number,input:unknown,statusOnly:boolean){
  const body=object(input),codeId=integer(body.id,0,1),draft=statusOnly?undefined:redemptionDraft(body,false);
  const nextStatus=statusOnly?integer(body.status,0,1,3):undefined;
  await this.database.transaction(async client=>{
   // voucher→actor顺序与Billing一致，避免管理员同时兑换自己的代码时死锁。
   const row=(await client.query('SELECT * FROM redemptions WHERE id=$1 AND deleted_at IS NULL FOR UPDATE',[codeId])).rows[0];if(!row)throw new NotFoundException('Redemption code not found');await this.admin(client,actorId);
   if(statusOnly){const generation=BigInt(String(row.use_generation))+(nextStatus===1&&row.status!==1?1n:0n);if(generation>BigInt(Number.MAX_SAFE_INTEGER))throw new BadRequestException('Redemption generation limit exceeded');await client.query('UPDATE redemptions SET status=$1,use_generation=$2 WHERE id=$3',[nextStatus,generation.toString(),codeId]);}
   else await client.query('UPDATE redemptions SET name=$1,quota=$2,expired_time=$3 WHERE id=$4',[draft!.name,draft!.quota,draft!.expired_time,codeId]);
   await client.query("INSERT INTO security_audit_events(user_id,event_key,params_json)VALUES($1,'redemption.update',$2)",[actorId,JSON.stringify({redemption_id:codeId,status_only:statusOnly,...(statusOnly?{status:nextStatus}:{})})]);
  });
  return this.get(codeId);
 }
 /** @param actorId 管理员编号。 @param input 最多1000个ID。 @returns 实际软删数量；缺失ID不伪增，不删除既有资金历史。 */
 async deleteBatch(actorId:number,input:unknown):Promise<number>{
  const ids=redemptionIDs(input);
  return this.database.transaction(async client=>{
   const rows=(await client.query('SELECT id FROM redemptions WHERE id=ANY($1::bigint[])AND deleted_at IS NULL ORDER BY id FOR UPDATE',[ids])).rows;await this.admin(client,actorId);
   const result=await client.query('UPDATE redemptions SET deleted_at=now()WHERE id=ANY($1::bigint[])AND deleted_at IS NULL',[rows.map(row=>row.id)]);
   await client.query("INSERT INTO security_audit_events(user_id,event_key,params_json)VALUES($1,'redemption.delete_batch',$2)",[actorId,JSON.stringify({ids,count:result.rowCount})]);return result.rowCount;
  });
 }
 /** @param actorId 管理员编号。 @param codeId 正编号。 @returns 删除完成，不存在404。 */
 async delete(actorId:number,codeId:number):Promise<void>{if(await this.deleteBatch(actorId,[codeId])===0)throw new NotFoundException('Redemption code not found');}
 /** @param actorId 管理员编号。 @returns used/disabled/已过期enabled的实际软删数量，保留资金事件。 */
 async deleteInvalid(actorId:number):Promise<number>{
  return this.database.transaction(async client=>{
   const now=Math.floor(Date.now()/1000),rows=(await client.query('SELECT id FROM redemptions WHERE deleted_at IS NULL AND(status IN(2,3)OR(status=1 AND expired_time<>0 AND expired_time<$1))ORDER BY id FOR UPDATE',[now])).rows;await this.admin(client,actorId);
   const result=await client.query('UPDATE redemptions SET deleted_at=now()WHERE id=ANY($1::bigint[])AND deleted_at IS NULL',[rows.map(row=>row.id)]);return result.rowCount;
  });
 }
}
