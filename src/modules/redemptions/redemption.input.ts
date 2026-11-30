import {BadRequestException}from'@nestjs/common';
import {integer,object,string}from'../../common/input.js';

/** 管理员完整草稿，count仅创建使用，更新不会产生新代码。 */
export interface RedemptionDraft{/** 原版1–20Unicode字符。 */name:string;/** 正安全整数额度。 */quota:number;/** Unix秒，0永久。 */expired_time:number;/** 创建数量1–100，更新恒为1且不发行。 */count:number;}
/** @param value HTTP草稿对象。 @param creating true创建，false更新。 @param now 服务器Unix秒，测试可固定。 @returns 已校验原字段。 */
export function redemptionDraft(value:unknown,creating:boolean,now=Math.floor(Date.now()/1000)):RedemptionDraft {
 const body=object(value),name=string(body,'name','',256);
 // protectedFields由服务器分配，拒绝HTTP伪造密钥、发行人或兑换审计元数据。
 const protectedFields=['key','user_id','key_hash','key_ciphertext','created_time','redeemed_time','used_user_id','use_generation','deleted_at'];
 if(protectedFields.some(field=>Object.hasOwn(body,field)))throw new BadRequestException('Server-managed redemption fields cannot be supplied');
 if(!name.length||name.includes('\0')||Array.from(name).length>20)throw new BadRequestException('Redemption code name length must be between 1-20');
 const quota=integer(body.quota,0,1),expired_time=integer(body.expired_time,0,0),count=creating?integer(body.count,0,1,100):1;
 if(expired_time!==0&&expired_time<now)throw new BadRequestException('Expiration time cannot be earlier than current time');
 return{name,quota,expired_time,count};
}
/** @param value HTTP批量ids。 @returns 原版最多1000个去重正ID，不因缺失ID伪造删除数量。 */
export function redemptionIDs(value:unknown):number[]{if(!Array.isArray(value)||!value.length||value.length>1000)throw new BadRequestException('Select between 1 and 1000 redemption codes');return[...new Set(value.map(item=>integer(item,0,1)))];}
