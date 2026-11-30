import {Logger} from '@nestjs/common';
import type {SqlTransaction} from '../../infrastructure/database/database.types.js';
import type {DatabaseService} from '../../infrastructure/database/database.service.js';
import type {AuthorizationService} from '../authorization/authorization.service.js';
import type {UserPermissionWritePlan} from '../authorization/authorization.types.js';
import {assertLifecycleRows,readLifecycleRows,readLifecycleCredentials,readLifecycleFinancials,credentialTables,type LifecycleRow,type CredentialSnapshot} from '../account-lifecycle/account-lifecycle.integrity.js';

/** 三种已实现操作；不是客户端指定任意列的通用清理器。 */
export type AdminSecurityWriteKind='twofa'|'github'|'email';
/** 宿主仅取得固定操作/目标/下一版本，不接触可伪造的私有预期集合。 */
export interface AdminSecurityWritePlan {
 /** 服务器已锁定目标与支持的操作。 */readonly targetId:number;readonly kind:AdminSecurityWriteKind;
 /** TOTP实际预期的新版本；绑定清除不推进版本。 */readonly nextVersion:number;
}
/** 全部秘密原行仅留当前函数模块，不进入HTTP/审计或错误。 */
interface PrivateSecurityPlan {
 /** 创建计划的同池QueryRunner；不能跨交易复用。 */client:SqlTransaction;
 /** 当前actor/target稳定集合及允许变化后的用户行。 */ids:number[];users:LifecycleRow[];
 /** 每个owner的原邮箱、认证集合及全部模型Key。 */owners:{id:number;email:string;credentials:CredentialSnapshot;keys:LifecycleRow[]}[];
 /** 完整不可变规则plan及文本金融快照。 */policies:UserPermissionWritePlan[];financials:Record<string,LifecycleRow[]>;
}
/** token只由本模块创建，外部不能捏造或改写expected后跳过读回。 */
const privatePlans=new WeakMap<AdminSecurityWritePlan,PrivateSecurityPlan>();
/** postcommit兼容审计只记录固定去敏故障文本。 */
const logger=new Logger('AdminUserSecurity');

/**
 * 所有namespace、稳定user及原credential已锁定后，在首DML前冻结完整允许终态。
 * @param client 唯一池活动事务，仍持policy exclusive。
 * @param authorization 项目稳定完整规则plan API；空matrix不清写任何override。
 * @param actorId 当前真实操作者ID。
 * @param targetId 已重验目标ID。
 * @param kind 服务器固定的TOTP/GitHub/email分支。
 * @returns 与同client绑定的opaque plan；任何读取/版本损坏直接整Tx失败。
 */
export async function planAdminSecurityWrite(client:SqlTransaction,authorization:AuthorizationService,actorId:number,targetId:number,kind:AdminSecurityWriteKind):Promise<AdminSecurityWritePlan>{
 // ids稳定升序，user JSON保数据库时间精度，版本推进只用于TOTP。
 const ids=[...new Set([actorId,targetId])].sort((a,b)=>a-b),users=await readLifecycleRows(client,'users','id=ANY($1::bigint[])',[ids]),target=users.find(row=>Number(row.id)===targetId);
 if(!target||users.length!==ids.length)throw new Error('Admin security owner is unavailable');
 const version=Number(target.auth_version),nextVersion=kind==='twofa'?version+1:version;
 if(!Number.isSafeInteger(nextVersion)||nextVersion<1)throw new Error('Admin security version cannot advance safely');
 // owners/policies/financials均在任何业务DML之前真实读取，秘密不会暴露在返回token。
 const owners:PrivateSecurityPlan['owners']=[],policies:UserPermissionWritePlan[]=[];
 for(const id of ids){const row=users.find(user=>Number(user.id)===id)!,email=String(row.email??'').trim().toLowerCase(),credentials=await readLifecycleCredentials(client,id,email),keys=await readLifecycleRows(client,'api_keys','user_id=$1',[id]);owners.push({id,email,credentials,keys});policies.push(await authorization.replaceUserPermissions(client,id,{}));}
 const financials=await readLifecycleFinancials(client,ids),expectedTarget=users.find(row=>Number(row.id)===targetId)!,owner=owners.find(item=>item.id===targetId)!;
 if(kind==='twofa'){
  expectedTarget.auth_version=nextVersion;
  owner.credentials.two_fas=[];owner.credentials.two_fa_backup_codes=[];
  owner.credentials.auth_sessions=owner.credentials.auth_sessions.map(row=>({...row,revoked:true}));
 }else if(kind==='github'){expectedTarget.github_id='';owner.credentials.oauth_identity_claims=owner.credentials.oauth_identity_claims.filter(row=>row.provider!=='github');}
 else expectedTarget.email='';
 const token=Object.freeze({targetId,kind,nextVersion});privatePlans.set(token,{client,ids,users,owners,policies,financials});return token;
}

/**
 * 全部业务写及副作用后回读完整终态；正常Root自重置的旧凭证失效由精确expected表示。
 * @param client 创建计划的同一活动事务。
 * @param authorization 完整actor/target规则末核，不补锁也不修改策略。
 * @param plan 本模块创建的opaque token。
 * @returns 全相等则允许宿主commit；抑制、改写、晚增行均固定错误并rollback。
 */
export async function assertAdminSecurityWritten(client:SqlTransaction,authorization:AuthorizationService,plan:AdminSecurityWritePlan):Promise<void>{
 const expected=privatePlans.get(plan);
 if(!expected||expected.client!==client)throw new Error('Admin security plan belongs to another transaction');
 assertLifecycleRows(await readLifecycleRows(client,'users','id=ANY($1::bigint[])',[expected.ids]),expected.users);
 for(const owner of expected.owners){const credentials=await readLifecycleCredentials(client,owner.id,owner.email);for(const table of credentialTables)assertLifecycleRows(credentials[table],owner.credentials[table]);assertLifecycleRows(await readLifecycleRows(client,'api_keys','user_id=$1',[owner.id]),owner.keys);}
 for(const policy of expected.policies)await authorization.assertUserPermissionsWritten(client,policy);
 const financials=await readLifecycleFinancials(client,expected.ids);for(const table of Object.keys(expected.financials))assertLifecycleRows(financials[table]??[],expected.financials[table]!);
}

/**
 * 已提交Admin安全动作的兼容安全事件；不把故障变成可重试业务失败。
 * @param database 唯一池，必须在宿主事务返回后调用。
 * @param owner 源兼容事件owner；actor/target语义由具体宿主固定。
 * @param event 服务器固定的因素重置或绑定清除事件。
 * @param params 宿主逐项构建的非秘密元数据，不接受HTTP原body。
 * @returns await一次best-effort完成；只记录固定故障文本。
 */
export async function recordAdminSecurityLegacy(database:DatabaseService,owner:number,event:'user.2fa_disable'|'user.binding_clear',params:Readonly<Record<string,unknown>>):Promise<void>{
 try{const inserted=await database.query('INSERT INTO security_audit_events(user_id,event_key,params_json)VALUES($1,$2,$3)',[owner,event,JSON.stringify(params)]);if(inserted.rowCount!==1)throw new Error('Admin security audit was not stored');}catch{logger.warn('Admin security compatibility audit could not be stored');}
}
