import { randomUUID } from 'node:crypto';
import { HttpException } from '@nestjs/common';
import type { DatabaseService } from '../../infrastructure/database/database.service.js';
import { signedWallet } from './signed-wallet.js';
import { ManualQuotaError, type ManualQuotaInput, type ManualQuotaReceipt } from './manual-quota.types.js';

/** @param row 已持久journal。 @returns 内部可重复读取的冻结收据。 */
function receipt(row:Record<string,unknown>):ManualQuotaReceipt {
  return{id:String(row.id),userId:Number(row.user_id),actorId:Number(row.actor_id),mode:row.mode as ManualQuotaInput['mode'],requestedValue:Number(row.requested_value),before:Number(row.balance_before),after:Number(row.balance_after),username:String(row.username),actorUsername:String(row.actor_username),actorRole:Number(row.actor_role),requestId:String(row.request_id),authMethod:String(row.auth_method)};
}
/**
 * 稳定ID锁顺序串行化管理员和目标，以同事务journal证明实际余额守恒。
 * @param database 唯一网关数据源。
 * @param input 内部真实身份及新操作UUID；不按HTTP内容去重。
 * @returns 提交后的冻结收据；展示日志失败不撤回已提交资金。
 * @throws Go固定业务错误或实时凭证鉴权错误，不包含数据库细节。
 */
export async function adjustManualQuota(database:DatabaseService,input:ManualQuotaInput):Promise<ManualQuotaReceipt>{
  // primitive操作字段在首次await前复制，调用方后续修改不能改变本次金额。
  input=input?{...input,operationId:typeof input.operationId==='string'?input.operationId.toLowerCase():input.operationId,...(input.admissionActor?{admissionActor:{...input.admissionActor}}:{})}:input;
  try{return await commitManualQuota(database,input);}
  catch(error){
    if(error instanceof ManualQuotaError&&input){
      // 失败审计不读/不猜测目标余额，不将错误SQL/请求体原样保存。
      const mode=['add','subtract','override'].includes(input.mode)?input.mode:undefined;
      const action=mode?`user.quota_${mode}`:'generic';
      const params={target_user_id:Number.isSafeInteger(input.userId)?input.userId:0,mode:mode??'',requested_quota:Number.isSafeInteger(input.value)?input.value:0,failure_reason:error.reason,...(mode?{}:{action:'add_quota',method:'POST',route:'/api/user/manage'})};
      // HTTP编排提供真实admission显示事实；内部无actor事实的参数错误不冒充管理员。
      const adminInfo=input.admissionActor?{admin_id:input.actorId,admin_username:input.admissionActor.username,admin_role:input.admissionActor.role,auth_method:input.authMethod??'internal'}:undefined;
      try{await database.query('INSERT INTO security_audit_events(user_id,event_key,params_json)VALUES($1,$2,$3::jsonb)',[input.actorId,action,JSON.stringify({success:false,request_id:input.requestId??'',...(adminInfo?{admin_info:adminInfo}:{}),op:{action,params}})]);}catch{/* 与Go一致，审计写失败不改变业务错误。 */}
    }
    throw error;
  }
}
/** @param database 唯一连接池。 @param input 内部已认证人工操作。 @returns 强原子资金提交及投影；失败由外层记录固定分类。 */
async function commitManualQuota(database:DatabaseService,input:ManualQuotaInput):Promise<ManualQuotaReceipt>{
  if(!input||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu.test(input.operationId)||!Number.isSafeInteger(input.userId)||input.userId<1||!Number.isSafeInteger(input.actorId)||input.actorId<1||!['add','subtract','override'].includes(input.mode)||typeof input.value!=='number'||!Number.isInteger(input.value))throw new ManualQuotaError('invalid_parameters');
  if(input.mode!=='override'&&input.value<=0)throw new ManualQuotaError('invalid_parameters','Quota change amount cannot be zero');
  if(!Number.isSafeInteger(input.value))throw new ManualQuotaError('quota_limit_exceeded');
  if(input.admissionActor&&(typeof input.admissionActor.username!=='string'||input.admissionActor.username.length>256||input.admissionActor.username.includes('\0')||!Number.isSafeInteger(input.admissionActor.role)||input.admissionActor.role<10))throw new ManualQuotaError('invalid_parameters');
  // requestId/authMethod仅从内部编排接收，默认不冒充浏览器session。
  const requestId=input.requestId??randomUUID(),authMethod=input.authMethod??'internal';
  if(!requestId||requestId.length>256||!['session','access_token','internal'].includes(authMethod))throw new ManualQuotaError('invalid_parameters');
  let created=false;
  let result:ManualQuotaReceipt;
  try{
    result=await database.transaction(async client=>{
      // 同一内部operation先串行化；任何余额锁之前获取，精确重试不再次取款。
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`manual-quota:${input.operationId}`]);
      const previous=(await client.query('SELECT * FROM manual_quota_adjustments WHERE id=$1',[input.operationId])).rows[0];
      if(previous){
        if(Number(previous.user_id)!==input.userId||Number(previous.actor_id)!==input.actorId||previous.mode!==input.mode||Number(previous.requested_value)!==input.value)throw new ManualQuotaError('invalid_parameters');
        return receipt(previous);
      }
      // actor与target按主键升序预锁，之后assertSecurityActor只重入已持行锁。
      const locked=(await client.query('SELECT * FROM users WHERE id=ANY($1::bigint[]) ORDER BY id FOR UPDATE',[[input.userId,input.actorId]])).rows;
      await input.authorize?.(client);
      const actor=locked.find(row=>Number(row.id)===input.actorId),target=locked.find(row=>Number(row.id)===input.userId);
      if(!actor||actor.deleted_at||actor.status!==1||Number(actor.role)<10)throw new ManualQuotaError('permission_denied');
      if(!target||target.deleted_at)throw new ManualQuotaError('target_not_found');
      if(Number(actor.role)!==100&&Number(actor.role)<=Number(target.role))throw new ManualQuotaError('permission_denied');
      // before/value/after均独立有符号安全校验，减法可穿过零；不转换unsafe delta为Number。
      const before=signedWallet(target.quota),value=signedWallet(input.value),after=signedWallet((input.mode==='override'?value:input.mode==='add'?before+value:before-value).toString());
      if(after!==before){
        const updated=await client.query('UPDATE users SET quota=$1,updated_at=now() WHERE id=$2 RETURNING quota',[after.toString(),input.userId]);
        if(updated.rowCount!==1||updated.rows.length!==1||signedWallet(updated.rows[0]!.quota)!==after)throw new ManualQuotaError('database_error');
      }
      // auditIdentity只冻结Go入场显示事实；上方权限比较继续使用锁内actor，禁止旧role绕过降权。
      const auditIdentity=input.admissionActor??{username:String(actor.username),role:Number(actor.role)};
      const journal=await client.query('INSERT INTO manual_quota_adjustments(id,user_id,actor_id,mode,requested_value,balance_before,balance_after,username,actor_username,actor_role,request_id,auth_method)VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *',[input.operationId,input.userId,input.actorId,input.mode,input.value,before.toString(),after.toString(),target.username,auditIdentity.username,auditIdentity.role,requestId,authMethod]);
      // persisted与资金锁内的全部事实逐项一致；BEFORE触发器即使仍满足表CHECK也不能改写原收据。
      const expected:ManualQuotaReceipt={id:input.operationId,userId:input.userId,actorId:input.actorId,mode:input.mode,requestedValue:input.value,before:Number(before),after:Number(after),username:String(target.username),actorUsername:auditIdentity.username,actorRole:auditIdentity.role,requestId,authMethod};
      const persisted=journal.rows[0]?receipt(journal.rows[0]):undefined;
      if(journal.rowCount!==1||journal.rows.length!==1||!persisted||Object.entries(expected).some(([key,value])=>persisted[key as keyof ManualQuotaReceipt]!==value))throw new ManualQuotaError('database_error');
      created=true;return persisted;
    });
  }catch(error){
    if(error instanceof ManualQuotaError)throw error;
    if(error instanceof HttpException){if([401,403].includes(error.getStatus()))throw error;throw new ManualQuotaError('quota_limit_exceeded');}
    throw new ManualQuotaError('database_error');
  }
  if(created)await projectManualQuota(database,result);
  return result;
}

/**
 * Go在资金提交后写充值展示和操作者审计；两者各自失败均不回滚或报告虚假资金失败。
 * @param database 同一网关数据源；每份展示投影独立事务。
 * @param entry 已提交journal，不重新计算金额或角色。
 * @returns 完成best effort，不宣称完整Go审计宿主。
 */
async function projectManualQuota(database:DatabaseService,entry:ManualQuotaReceipt):Promise<void>{
  // op/adminInfo是Go已定义安全元数据，不能包含Cookie/原请求或管理凭证明文。
  const action=`user.quota_${entry.mode==='add'?'add':entry.mode==='subtract'?'subtract':'override'}`;
  const op={action,params:{target_user_id:entry.userId,target_username:entry.username,mode:entry.mode,requested_quota:entry.requestedValue,from:entry.before,to:entry.after,...(entry.mode==='override'?{}:{quota:entry.requestedValue})}};
  const adminInfo={admin_id:entry.actorId,admin_username:entry.actorUsername,admin_role:entry.actorRole,auth_method:entry.authMethod};
  const content=entry.mode==='override'?`Overrode user quota from ${entry.before} to ${entry.after}`:`${entry.mode==='add'?'Increased':'Decreased'} user quota by ${entry.requestedValue}`;
  try{await database.transaction(async client=>{
    // Go RecordLog在此刻读取显示名，target_username仍保留资金锁内原名。
    const user=(await client.query('SELECT username,group_name FROM users WHERE id=$1',[entry.userId])).rows[0];
    await client.query("INSERT INTO usage_logs(user_id,token_id,channel,model_name,type,quota,prompt_tokens,completion_tokens,use_time,is_stream,content,group_name,source_username,source_token_name,source_request_id,ip,other,manual_adjustment_id)VALUES($1,NULL,0,'',1,0,0,0,0,false,$2,$3,$4,'',$5,'',$6,$7)",[entry.userId,content,user?.group_name??'',user?.username??'',entry.requestId,JSON.stringify({op,admin_info:adminInfo}),entry.id]);
  });}catch{/* Go展示日志失败不重放或撤回资金。 */}
  try{await database.query('INSERT INTO security_audit_events(user_id,event_key,params_json)VALUES($1,$2,$3::jsonb)',[entry.actorId,action,JSON.stringify({success:true,request_id:entry.requestId,admin_info:adminInfo,op})]);}catch{/* 独立审计故障不将已提交资金报告为失败。 */}
}
