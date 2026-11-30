import {Logger} from '@nestjs/common';
import type {DatabaseService} from '../../infrastructure/database/database.service.js';
import type {AuthContext} from '../auth/auth.types.js';
import {auditActorFacts,type AuditRequestFacts,type AuditWriterService} from '../audit-storage/audit-writer.service.js';

/** 入场已认证操作者；不会保留整个AuthContext或任何Bearer。 */
export interface UserManagementActor {
  /** 真正操作者也是两种审计的owner，不是被管理用户。 */ readonly id:number;
  /** 入场用户名用于admin_info，不能被提交后lookup的新名称覆盖。 */ readonly username:string;
  /** 入场冻结的系统角色。 */ readonly role:number;
  /** 浏览器与PAT来源，不能由body伪造。 */ readonly authMethod:'session'|'access_token';
}
/** 仅业务成功提交后的白名单事实，不接受原请求对象。 */
export interface UserManagementAudit {
  /** 首次requireAdmin冻结的actor。 */ actor:Readonly<UserManagementActor>;
  /** 服务器固定动作。 */ action:'user.create'|'user.update'|'user.manage'|'user.delete';
  /** manage已提交的精确动作；不从原body延迟读取。 */ manageAction?:'enable'|'disable'|'promote'|'demote'|'delete';
  /** 生命周期实际删除的PAT数量；不是浏览器/模型Key数，不来自body。 */ revokedAccessTokens?:number;
  /** 真实创建/更新目标，只进入op.params。 */ targetUserId:number;
  /** 目标名称：create新值/update锁内旧值；不是审计row.username。 */ username:string;
  /** create原输入角色；0/省略不能改记成实际落库1。 */ requestedRole?:number;
  /** 已消费proof的SHA256，只用于查method，不落审计或输出。 */ proofHash?:string;
  /** update实际密码重置事实，只有proof操作才输出。 */ passwordReset?:boolean;
  /** update显式非null矩阵事实，nil隐式clear不能冒充该flag。 */ adminPermissionsUpdated?:boolean;
}
/** 生产Users提供Root提交后Writer及冻结request，旧两参调用只保留兼容表。 */
export interface UserManagementAuditHost {
  /** 不接受业务事务client，不反向依赖Auth。 */ writer:Pick<AuditWriterService,'recordAfterCommit'>;
  /** 不含query/body/凭证的入场请求。 */ request:Readonly<AuditRequestFacts>;
}
/** 固定warning不携带SQL、原异常或任何操作原文。 */
const logger=new Logger('UserManagementAudit');

/** @param identity 首次认证上下文。 @returns 服务器标量的独立冻结快照。 */
export function userManagementActor(identity:AuthContext):Readonly<UserManagementActor>{return auditActorFacts(identity);}

/**
 * 业务提交后一次性写入旧兼容表及Root Go审计，两处故障都不能使已提交用户/奖励被重试。
 * @param database 唯一DataSource普通query，不传尚未提交client。
 * @param event 服务器成功事实，不传body、密码、完整矩阵或凭证。
 * @param modern 生产宿主的Root Writer与请求；省略不冒称完整Go审计。
 * @returns 两个best-effort尝试结束，不回滚、重试或抛出审计错误。
 */
export async function recordUserManagementAudit(database:Pick<DatabaseService,'query'>,event:UserManagementAudit,modern?:UserManagementAuditHost):Promise<void>{
  // actor/action/target/username/role/proof/flags/request在首次I/O前复制，外部可变对象不进入后续等待。
  const actor=Object.freeze({...event.actor}),action=event.action,target=event.targetUserId,username=event.username,role=event.requestedRole??0,proofHash=event.proofHash,passwordReset=event.passwordReset??Boolean(proofHash),matrixUpdated=event.adminPermissionsUpdated??false,manageAction=event.manageAction,revokedAccessTokens=event.revokedAccessTokens,writer=modern?.writer,request=modern?Object.freeze({...modern.request}):undefined;
  // params只列Go操作白名单；目标名不作为row owner名，self不重复target_user_id。
  const params:Record<string,unknown>=action==='user.create'?{role,username}:action==='user.manage'?{action:manageAction,username,id:target}:{username,id:target};
  const adminInfo={admin_id:actor.id,admin_username:actor.username,admin_role:actor.role,auth_method:actor.authMethod};
  try{
    if(action==='user.manage'&&!['enable','disable','promote','demote','delete'].includes(String(manageAction)))throw new Error('Invalid user management audit action');
    if(action==='user.delete'||action==='user.manage'&&manageAction==='delete'){if(!Number.isSafeInteger(revokedAccessTokens)||revokedAccessTokens!<0||!proofHash)throw new Error('Invalid deletion audit facts');params.revoked_access_tokens=revokedAccessTokens;}
    if(target!==actor.id)params.target_user_id=target;
    if(proofHash){
      if(!/^[a-f0-9]{64}$/u.test(proofHash)||action==='user.create'&&role<10)throw new Error('Invalid management audit proof facts');
      // scope/context对应真实已消费操作，只查method；不保存散列或因缺数据捏造验证方式。
      const deleting=action==='user.delete'||action==='user.manage'&&manageAction==='delete',scope=deleting?'admin.user.delete':action==='user.create'?'admin.user.create':action==='user.manage'?'admin.user.manage':'admin.user.update',context=action==='user.create'?{role}:action==='user.manage'&&!deleting?{user_id:target,action:manageAction}:{user_id:target};
      const proof=(await database.query('SELECT method FROM auth_proofs WHERE proof_hash=$1 AND user_id=$2 AND scope=$3 AND context_json::jsonb=$4::jsonb AND consumed_at IS NOT NULL',[proofHash,actor.id,scope,JSON.stringify(context)])).rows[0];
      if(!proof||!['password','2fa','passkey','oauth'].includes(String(proof.method)))throw new Error('Management audit proof method unavailable');
      params.verification_method=String(proof.method);
      if(action==='user.update'){params.password_reset=passwordReset;params.admin_permissions_updated=matrixUpdated;}
    }
  }catch{logger.warn('User management audit projection could not be stored');return;}
  try{
    // 旧security_audit_events只为兼容，不能被称为完整Go audit_logs。
    const payload={success:true,admin_info:adminInfo,op:{action,params}},inserted=await database.query('INSERT INTO security_audit_events(user_id,event_key,params_json)VALUES($1,$2,$3::jsonb) RETURNING id',[actor.id,action,JSON.stringify(payload)]);
    if(inserted.rowCount!==1||inserted.rows.length!==1)throw new Error('Management audit projection was not applied');
  }catch{logger.warn('User management audit projection could not be stored');}
  if(writer&&request)try{
    // 不传event.username为row名：Root Writer按actor记录时lookup，admin_info继续使用入场名称。
    await writer.recordAfterCommit({actor,request,category:'operation',action,status:200,success:true,content:action==='user.create'?`Created user ${username} (role ${role})`:action==='user.delete'?`Deleted user ${username} (ID: ${target})`:action==='user.manage'?`Performed ${manageAction} on user ${username} (ID: ${target})`:`Updated user ${username} (ID: ${target})`,other:{admin_info:adminInfo,op:{action,params}}});
  }catch{logger.warn('User management audit projection could not be stored');}
}
