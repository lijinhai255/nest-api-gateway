import {Logger} from '@nestjs/common';
import type {DatabaseService} from '../../infrastructure/database/database.service.js';
import type {AuthContext} from '../auth/auth.types.js';

/** 入场时已认证的最小操作者信息；不保留Bearer、密码、邮箱或AuthContext引用。 */
export interface UserManagementActor {
  /** 真实管理身份ID，也是security_audit_events归属者。 */ readonly id:number;
  /** 入场认证时的显示用户名，不在提交后按users当前值重读。 */ readonly username:string;
  /** 入场角色，用于未来audit权限判断，不能用target角色代替。 */ readonly role:number;
  /** 真实凭证来源，PAT不能伪装session。 */ readonly authMethod:'session'|'access_token';
}
/** 已提交管理动作的本地审计事实；不是客户端request body或完整Go audit host。 */
export interface UserManagementAudit {
  /** 首次requireAdmin得到的独立标量快照。 */ actor:Readonly<UserManagementActor>;
  /** 固定Go资源动作。 */ action:'user.create'|'user.update';
  /** 真实创建/更新用户，非self时放入op.params.target_user_id。 */ targetUserId:number;
  /** create新用户名；update修改前锁定行的用户名。 */ username:string;
  /** 仅create保留原请求role，0/省略不能偷换成落库后的1。 */ requestedRole?:number;
  /** 仅Root密码流程已成功消费的proof SHA256；只查询method，绝不持久化此散列或原凭证。 */ proofHash?:string;
}
/** 静态logger只写通用投影故障，不输出SQL、原始异常或敏感参数。 */
const logger=new Logger('UserManagementAudit');

/** @param identity 首次真实Auth认证上下文。 @returns 冻结的Go admin_info来源，不随事务等待中的角色/显示变化重读。 */
export function userManagementActor(identity:AuthContext):Readonly<UserManagementActor>{
  return Object.freeze({id:identity.user.id,username:identity.user.username,role:identity.user.role,authMethod:identity.credentialKind??'session'});
}

/**
 * 在账号/资金事务提交后尝试一次本地审计；失败不改变已经提交的业务结果。
 * @param database 唯一DataSource的普通query入口，不接受尚未commit的交易client。
 * @param event 服务器冻结的已提交事实，禁止传入整个body/密码/邮箱Token。
 * @returns 完成或记录通用投影故障；不会抛异常让客户端重试已提交资金。
 */
export async function recordUserManagementAudit(database:Pick<DatabaseService,'query'>,event:UserManagementAudit):Promise<void>{
  try{
    // params仅重建Go owning controller公开白名单，actor/target不能从client actor_*字段取得。
    const params:Record<string,unknown>=event.action==='user.create'?{role:event.requestedRole??0,username:event.username}:{username:event.username,id:event.targetUserId};
    if(event.targetUserId!==event.actor.id)params.target_user_id=event.targetUserId;
    if(event.proofHash){
      // 沿现有Github proof宿主模式只读已消费的真实method；缺元数据则整个projection失败，不捏造method。
      if(event.action!=='user.update'||!/^[a-f0-9]{64}$/u.test(event.proofHash))throw new Error('Invalid management audit proof facts');
      const proof=(await database.query("SELECT method FROM auth_proofs WHERE proof_hash=$1 AND user_id=$2 AND scope='admin.user.update' AND context_json::jsonb=$3::jsonb AND consumed_at IS NOT NULL",[event.proofHash,event.actor.id,JSON.stringify({user_id:event.targetUserId})])).rows[0];
      if(!proof||!['password','2fa','passkey','oauth'].includes(String(proof.method)))throw new Error('Management audit proof method unavailable');
      params.verification_method=String(proof.method);params.password_reset=true;params.admin_permissions_updated=false;
    }
    // adminInfo采用Go原字段；user_id归操作者，不把被管理用户伪作操作人。
    const adminInfo={admin_id:event.actor.id,admin_username:event.actor.username,admin_role:event.actor.role,auth_method:event.actor.authMethod};
    const payload={success:true,admin_info:adminInfo,op:{action:event.action,params}};
    const inserted=await database.query('INSERT INTO security_audit_events(user_id,event_key,params_json)VALUES($1,$2,$3::jsonb) RETURNING id',[event.actor.id,event.action,JSON.stringify(payload)]);
    if(inserted.rowCount!==1||inserted.rows.length!==1)throw new Error('Management audit projection was not applied');
  }catch{logger.warn('User management audit projection could not be stored');}
}
