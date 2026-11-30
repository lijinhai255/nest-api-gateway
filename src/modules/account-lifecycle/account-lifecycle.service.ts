import {ConflictException,ForbiddenException,Injectable,UnauthorizedException} from '@nestjs/common';
import {DatabaseService} from '../../infrastructure/database/database.service.js';
import type {SqlTransaction} from '../../infrastructure/database/database.types.js';
import {AuthorizationService} from '../authorization/authorization.service.js';
import type {AccountLifecycleInput,AccountLifecycleResult,DeletionTargetFacts,LifecycleActorRecheck,LifecycleCredential} from './account-lifecycle.types.js';
import {AccountLifecycleBusinessError,preflightAccountDeletion} from './account-lifecycle.policy.js';
import {lifecycleNormalizedEmail,lockLifecycleNamespaces} from './account-lifecycle.namespaces.js';
import {assertLifecycleRows,copyLifecycleRow,credentialTables,expectedLifecycleCredentials,expectedLifecycleUser,expectedShreddedKey,freezeLifecycleInput,readLifecycleCredentials,readLifecycleFinancials,readLifecycleRows,type LifecycleRow} from './account-lifecycle.integrity.js';

/** 身份/凭证销毁与金融父行留存；从不import Auth/Users、算钱、消费proof或发外部请求。 */
@Injectable()
export class AccountLifecycleService {
 /** @param database 唯一池，所有副作用共享一个QueryRunner。 @param authorization 真实policy锁与不可伪造完整规则计划。 */
 constructor(private readonly database:DatabaseService,private readonly authorization:AuthorizationService){}

 /** @param row 行锁内原用户。 @returns pure删除判断需要的最小事实，undefined为不存在。 */
 private targetFacts(row:LifecycleRow|undefined):DeletionTargetFacts|undefined{return row?{id:Number(row.id),role:Number(row.role),deletedAt:row.deleted_at as string|null,purgedAt:row.purged_at as string|null}:undefined;}
 /** @param client 当前池事务。 @param identity 原冻结credential。 @returns 原credential完整私有快照，用来发现side-effect暗改hash/expiry/grant。 */
 private async actorCredential(client:SqlTransaction,identity:LifecycleCredential):Promise<LifecycleRow[]>{return readLifecycleRows(client,identity.credentialKind==='access_token'?'user_access_tokens':'auth_sessions','user_id=$1 AND id=$2',[identity.user.id,identity.credentialKind==='access_token'?identity.accessTokenId:identity.sessionId],true);}
 /** @param before 初始preview。 @param current 用户锁后原行。 @returns preview身份稳定则继续；不追补namespace锁。 */
 private assertPreview(before:LifecycleRow|undefined,current:LifecycleRow):void{
  if(!before||['email','github_id','aff_code','purged_at'].some(field=>before[field]!==current[field]))throw new ConflictException({code:'ACCOUNT_LIFECYCLE_IDENTITY_CHANGED',message:'Account identity changed. Please try again.'});
 }
 /**
  * 在单一事务执行真实soft或credential-shredded hard lifecycle。
  * @param input 宿主认证/proof后固定来源、目标和原credential；首次await前clone/freeze。
  * @param recheck 宿主统一Auth当前身份校验，仅允许同client读锁，不接受HTTP callback/trusted参数。
  * @returns 提交后冻结的非秘密原目标/动作/PAT删除数，不能直接作用户DTO。
  * @throws Go业务错误由host映射200；Auth401/403和固定identity409保留，其它失败去敏500并整笔rollback。
  */
 async execute(input:AccountLifecycleInput,recheck:LifecycleActorRecheck):Promise<AccountLifecycleResult>{
  try{
   // facts只含最低credential；不得在锁等待后再次读调用方可变input/user/scopes。
   const facts=freezeLifecycleInput(input);
   if(typeof recheck!=='function')throw new Error('Account lifecycle requires the original actor recheck');
   const preview=(await this.database.query<{row:LifecycleRow}>('SELECT to_jsonb(u) AS row FROM users u WHERE id=$1',[facts.targetId])).rows[0]?.row;
   return await this.database.transaction(async client=>{
    await lockLifecycleNamespaces(client,this.authorization,String(preview?.email??''),String(preview?.github_id??''));
    // ids稳定升序；完整原行先于callback和首DML固定，不持user后倒取ledger/job行锁。
    const ids=[...new Set([facts.identity.user.id,facts.targetId])].sort((a,b)=>a-b),locked=(await client.query<{row:LifecycleRow}>('SELECT to_jsonb(u) AS row FROM users u WHERE id=ANY($1::bigint[]) ORDER BY id FOR UPDATE',[ids])).rows.map(item=>copyLifecycleRow(item.row));
    const before=locked.find(row=>Number(row.id)===facts.targetId),actorBefore=locked.find(row=>Number(row.id)===facts.identity.user.id),credentialBefore=await this.actorCredential(client,facts.identity);
    const actor=await recheck(client,facts.identity);
    if(!actorBefore||!actor||Number(actor.id)!==facts.identity.user.id||Number(actor.auth_version)!==facts.identity.authVersion||Number(actor.status)!==1||actor.deleted_at||actor.purged_at)throw new UnauthorizedException('Authentication required');
    if(facts.entry!=='self'&&Number(actor.role)<10)throw new ForbiddenException({code:'AUTH_INSUFFICIENT_PRIVILEGE',message:'Unauthorized, insufficient privileges'});
    // 确认RC真锁、当前actor；空permission不额外要求动态user.*资源scope。
    await this.authorization.assertPermissions(client,{id:Number(actor.id),role:Number(actor.role)},[]);
    if(!before||before.purged_at)throw new AccountLifecycleBusinessError('record not found',false);
    preflightAccountDeletion(facts.entry,{id:Number(actor.id),role:Number(actor.role)},facts.targetId,this.targetFacts(before));
    if(facts.entry==='self'&&(facts.targetId!==Number(actor.id)||before.deleted_at))throw new AccountLifecycleBusinessError('record not found',false);
    if(facts.entry==='self'&&Number(before.role)===100)throw new AccountLifecycleBusinessError('Cannot delete super administrator account');
    this.assertPreview(preview,before);
    // emptyMatrix登记目标及actor原完整subject计划，防目标副作用偷偷给actor授权；不清原规则。
    const permissionWrite=await this.authorization.replaceUserPermissions(client,facts.targetId,{}),actorPermissionWrite=facts.identity.user.id===facts.targetId?permissionWrite:await this.authorization.replaceUserPermissions(client,facts.identity.user.id,{}),email=lifecycleNormalizedEmail(before.email),credentials=await readLifecycleCredentials(client,facts.targetId,email),keys=await readLifecycleRows(client,'api_keys','user_id=$1',[facts.targetId],true),financials=await readLifecycleFinancials(client,ids);
    // 不能只核原当前credential：后表trigger可能给actor另插PAT/session/Key，完整actor集合也须冻结。
    const actorEmail=lifecycleNormalizedEmail(actorBefore.email),actorCredentials=facts.identity.user.id===facts.targetId?credentials:await readLifecycleCredentials(client,facts.identity.user.id,actorEmail),actorKeys=facts.identity.user.id===facts.targetId?keys:await readLifecycleRows(client,'api_keys','user_id=$1',[facts.identity.user.id],true);
    const stamp=(await client.query<{stamp:string}>('SELECT to_jsonb(clock_timestamp()) AS stamp')).rows[0]?.stamp;
    if(typeof stamp!=='string')throw new Error('Account lifecycle clock unavailable');
    // expected在DML前固定；版本超界先失败，不能clamp或提交半个注销。
    const hard=facts.entry==='admin_delete',expectedUser=expectedLifecycleUser(before,stamp,hard),expectedCredentials=expectedLifecycleCredentials(credentials,hard),expectedKeys=hard?keys.map(row=>expectedShreddedKey(row,stamp)):keys;
    let revokedAccessTokens:number;
    if(hard){
     // oauth_flows的session FK为NO ACTION，须先清；包括旧softdeleted factor/credential，不走ORM默认过滤。
     await client.query('DELETE FROM oauth_flows WHERE user_id=$1',[facts.targetId]);
     await client.query('DELETE FROM auth_flows WHERE user_id=$1',[facts.targetId]);
     await client.query('DELETE FROM auth_proofs WHERE user_id=$1',[facts.targetId]);
     await client.query("DELETE FROM account_verifications WHERE user_id=$1 OR(purpose='email_verification' AND lower(btrim(email))=$2 AND $2<>'')",[facts.targetId,email]);
     await client.query('DELETE FROM two_fa_backup_codes WHERE user_id=$1',[facts.targetId]);
     await client.query('DELETE FROM two_fas WHERE user_id=$1',[facts.targetId]);
     revokedAccessTokens=(await client.query('DELETE FROM user_access_tokens WHERE user_id=$1 RETURNING id',[facts.targetId])).rowCount;
     await client.query('DELETE FROM auth_sessions WHERE user_id=$1',[facts.targetId]);
     await client.query('DELETE FROM oauth_identity_claims WHERE user_id=$1',[facts.targetId]);
     // financial id/计数与023 receipt FK保留；NULL不是可恢复的密文或旧hash。
     const shredded=await client.query("UPDATE api_keys SET purged_at=COALESCE(purged_at,$2::timestamptz),deleted_at=COALESCE(deleted_at,$2::timestamptz),status=2,key_hash=NULL,key_ciphertext=NULL,name='[deleted]',expired_time=-1,model_limits_enabled=false,model_limits='',group_name='',allow_ips='',default_model='',auto_groups='',cross_group_retry=false,allow_user_quota_query=false WHERE user_id=$1 RETURNING id",[facts.targetId,stamp]);
     if(shredded.rowCount!==keys.length||shredded.rows.length!==keys.length)throw new Error('Account key credentials were not shredded');
     const updated=await client.query("UPDATE users SET purged_at=$2::timestamptz,deleted_at=COALESCE(deleted_at,$2::timestamptz),auth_version=$3,status=2,username='',password_hash='',display_name='',email='',remark='',setting='',group_name='',github_id='',discord_id='',oidc_id='',wechat_id='',telegram_id='',linux_do_id='',stripe_customer='',aff_code='',last_login_at=0 WHERE id=$1 AND deleted_at IS NULL AND purged_at IS NULL RETURNING id",[facts.targetId,stamp,expectedUser.auth_version]);
     if(updated.rowCount!==1||updated.rows.length!==1)throw new Error('Account identity was not purged');
    }else{
     // 重复soft保留首DeletedAt并再推进版本；status/Key/身份/金融字段全部不写。
     const updated=await client.query('UPDATE users SET deleted_at=COALESCE(deleted_at,$2::timestamptz),auth_version=$3 WHERE id=$1 AND purged_at IS NULL RETURNING id',[facts.targetId,stamp,expectedUser.auth_version]);
     if(updated.rowCount!==1||updated.rows.length!==1)throw new Error('Account soft deletion was not applied');
     await client.query('UPDATE auth_sessions SET revoked=true WHERE user_id=$1',[facts.targetId]);
     revokedAccessTokens=(await client.query('DELETE FROM user_access_tokens WHERE user_id=$1 RETURNING id',[facts.targetId])).rowCount;
    }
    if(revokedAccessTokens!==credentials.user_access_tokens.length)throw new Error('Account access tokens were not removed');
    // admin还须末尾重验原credential；self故意删除自身身份，不能重新要求其仍可登录。
    if(facts.entry!=='self')await recheck(client,facts.identity);
    const finalUsers=await readLifecycleRows(client,'users','id=ANY($1::bigint[])',[ids]),expectedUsers=locked.map(row=>Number(row.id)===facts.targetId?expectedUser:row);
    assertLifecycleRows(finalUsers,expectedUsers);
    if(facts.entry!=='self'){
     assertLifecycleRows(await this.actorCredential(client,facts.identity),credentialBefore);
     const finalActorCredentials=await readLifecycleCredentials(client,facts.identity.user.id,actorEmail);
     for(const table of credentialTables)assertLifecycleRows(finalActorCredentials[table],actorCredentials[table]);
     assertLifecycleRows(await readLifecycleRows(client,'api_keys','user_id=$1',[facts.identity.user.id]),actorKeys);
    }
    assertLifecycleRows(await readLifecycleRows(client,'api_keys','user_id=$1',[facts.targetId]),expectedKeys);
    const finalCredentials=await readLifecycleCredentials(client,facts.targetId,email);
    for(const table of credentialTables)assertLifecycleRows(finalCredentials[table],expectedCredentials[table]);
    await this.authorization.assertUserPermissionsWritten(client,permissionWrite);
    if(actorPermissionWrite!==permissionWrite)await this.authorization.assertUserPermissionsWritten(client,actorPermissionWrite);
    const finalFinancials=await readLifecycleFinancials(client,ids);
    for(const table of Object.keys(financials))assertLifecycleRows(finalFinancials[table]??[],financials[table]!);
    return Object.freeze({targetId:facts.targetId,originalUsername:String(before.username),revokedAccessTokens,action:hard?'hard_delete':'soft_delete'});
   });
  }catch(error){
   // DB/trigger原文可能含secret；不带cause/query/params，只有明确安全的Auth/业务/identity错误原样交宿主。
   if(error instanceof AccountLifecycleBusinessError||error instanceof UnauthorizedException||error instanceof ForbiddenException||error instanceof ConflictException)throw error;
   throw new Error('Account lifecycle could not be completed');
  }
 }
}
