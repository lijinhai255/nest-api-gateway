import {Injectable,UnauthorizedException} from '@nestjs/common';
import type {Request} from 'express';
import {DatabaseService} from '../../infrastructure/database/database.service.js';
import {ApiKeysService} from '../api-keys/api-keys.service.js';
import {tokenLog} from './key-usage.projection.js';

/** Go专用只读Key接口；不复用管理端分页或Root日志投影。 */
@Injectable()
export class KeyUsageService{
 /** @param database 唯一网关数据源。 @param keys ReadOnly身份与白名单预算视图。 */
 constructor(private readonly database:DatabaseService,private readonly keys:ApiKeysService){}
 /** @param req 原始Key请求；二次Bearer检查跟随Go controller。 @returns Go code:true信封，只有允许的Key附本人wallet，无财务副作用。 */
 async usage(req:Request){
  const key=await this.keys.readOnlyView(req);
  if(!key.authorization.bearer)throw new UnauthorizedException('Invalid Bearer token');
  if(!key.authorization.exact)return{success:false,message:'Failed to get token info, please try again later'};
  // 两个各自安全额度相加仍可能超MAX_SAFE；保留Go int64 JSON number词法。
  const total=(BigInt(key.remainQuota)+BigInt(key.usedQuota)).toString();
  const raw=(JSON as unknown as{rawJSON(value:string):unknown}).rawJSON;
  const models=key.modelLimits===''?{}:Object.fromEntries(key.modelLimits.split(',').map(model=>[model,true]));
  return{code:true,message:'ok',data:{object:'token_usage',name:key.name,total_granted:raw(total),total_used:key.usedQuota,total_available:key.remainQuota,unlimited_quota:key.unlimitedQuota,model_limits:models,model_limits_enabled:key.modelLimitsEnabled,expires_at:key.expiredTime===-1?0:key.expiredTime,...(key.userQuota?{user_quota:key.userQuota}:{})}};
 }
 /** @param req 仅当前Key决定token_id，忽略查询参数伪造的owner/分页/Key。 @returns 最近1000条Go普通日志与1..n展示ID，Root owner也不提升投影。 */
 async logs(req:Request){
  const key=await this.keys.readOnlyView(req);
  // 名字快照沿用live/historical语义；金融空壳不能提供名字，manual_ref空名不回退身份。
  const frozen="l.is_historical OR l.source_username<>'' OR l.manual_adjustment_id IS NOT NULL";
  const rows=(await this.database.query(`SELECT l.user_id,l.created_at,l.type,l.content,l.model_name,l.quota,l.prompt_tokens,l.completion_tokens,l.use_time,l.is_stream,l.channel,l.token_id,l.group_name,l.ip,l.upstream_request_id,l.other,
   CASE WHEN ${frozen} THEN l.source_username ELSE COALESCE(u.username,'') END AS username,
   CASE WHEN ${frozen} THEN l.source_token_name ELSE COALESCE(k.name,'') END AS token_name,
   CASE WHEN l.is_historical OR l.manual_adjustment_id IS NOT NULL THEN l.source_request_id ELSE COALESCE(l.request_id::text,'') END AS request_id
   FROM usage_logs l LEFT JOIN users u ON u.id=l.user_id AND u.purged_at IS NULL LEFT JOIN api_keys k ON k.id=l.token_id AND k.purged_at IS NULL WHERE l.token_id=$1 ORDER BY l.id DESC LIMIT 1000`,[key.keyId])).rows;
  return{success:true,message:'',data:rows.map((row,index)=>tokenLog(row,index+1))};
 }
}
