import type { UserActionInput, UserAdminAction, UserDecision, UserFacts } from './authorization.types.js';

/** @param reason 稳定内部拒绝原因。 @returns 无proof/副作用的拒绝结果。 */
function denied(reason:string):UserDecision{return{allowed:false,reason};}
/** @param scope 精确admin.user作用域。 @param context 独立规范化上下文。 @returns 只声明所需proof，不签发/消费。 */
function proof(scope:string,context:Record<string,unknown>):Pick<UserDecision,'proof'>{return{proof:{scope,context}};}
/**
 * 复现Go逐动作角色合同；不执行凭证重验、proof、账号恢复、硬删除或财务写入。
 * @param actor 当前有效管理身份，必须来自可信宿主。
 * @param target 当前目标；list/search/create省略，其他动作需非软删目标。
 * @param action 固定用户操作，不含已由Billing负责的quota动作。
 * @param input 创建角色/敏感字段存在性/具体重置或绑定事实。
 * @returns allowed仅表示纯角色合同通过，宿主仍须在同Tx重验并完整执行副作用。
 */
export function decideUserAction(actor:UserFacts,target:UserFacts|undefined,action:UserAdminAction,input:UserActionInput={}):UserDecision{
  if(!actor||!Number.isSafeInteger(actor.id)||actor.id<1||![10,100].includes(actor.role)||actor.status!==1||actor.deletedAt!==null||!Number.isSafeInteger(actor.authVersion)||actor.authVersion<1)return denied('actor_unavailable');
  if(action==='list'||action==='search')return{allowed:true,reason:'allowed'};
  if(action==='create'){
    // requestedRole保留源0/1/10/100校验；零落库默认由未来创建宿主的Go golden确定。
    const requestedRole=input.requestedRole;
    if(requestedRole===undefined||![0,1,10,100].includes(requestedRole))return denied('invalid_role');
    if(requestedRole>=actor.role)return denied('target_hierarchy');
    if(input.matrixPresent&&actor.role!==100)return denied('root_required_for_matrix');
    return{allowed:true,reason:'allowed',...(requestedRole>=10?proof('admin.user.create',{role:requestedRole}):{})};
  }
  if(!target||!Number.isSafeInteger(target.id)||target.id<1||target.deletedAt!==null||![0,1,10,100].includes(target.role))return denied('target_unavailable');
  // hard_delete没有Root同级例外；其它目标操作沿用canManageTargetRole的Root例外。
  if(action==='hard_delete'?actor.role<=target.role:actor.role!==100&&actor.role<=target.role)return denied('target_hierarchy');
  switch(action){
    case'detail':return{allowed:true,reason:'allowed'};
    case'profile_update':
      if(input.requestedRole!==undefined&&input.requestedRole!==0&&input.requestedRole!==target.role)return denied('role_change_requires_manage');
      if(input.matrixPresent&&actor.role!==100)return denied('root_required_for_matrix');
      return{allowed:true,reason:'allowed',...(input.passwordChanged||input.matrixPresent?proof('admin.user.update',{user_id:target.id}):{})};
    case'enable':return{allowed:true,reason:'allowed',nextStatus:1,...proof('admin.user.manage',{user_id:target.id,action})};
    case'disable':return target.role===100?denied('root_protected'):{allowed:true,reason:'allowed',nextStatus:2,...proof('admin.user.manage',{user_id:target.id,action})};
    case'promote':
      if(actor.role!==100)return denied('root_required_for_promote');
      return target.role>=10?denied('already_admin'):{allowed:true,reason:'allowed',nextRole:10,...proof('admin.user.manage',{user_id:target.id,action})};
    case'demote':return target.role===100?denied('root_protected'):target.role===1?denied('already_common'):{allowed:true,reason:'allowed',nextRole:1,...proof('admin.user.manage',{user_id:target.id,action})};
    case'soft_delete':return target.role===100?denied('root_protected'):{allowed:true,reason:'allowed',...proof('admin.user.delete',{user_id:target.id})};
    case'hard_delete':return{allowed:true,reason:'allowed',...proof('admin.user.delete',{user_id:target.id})};
    case'factor_reset':
      if(input.factor!=='passkey'&&input.factor!=='twofa')return denied('invalid_factor');
      return{allowed:true,reason:'allowed',...proof(input.factor==='passkey'?'admin.user.passkey.reset':'admin.user.2fa.disable',{user_id:target.id})};
    case'binding_clear':{
      // bindingType与providerId严格互斥，匹配Go proof的两个字段规范。
      const bindingType=typeof input.bindingType==='string'?input.bindingType.trim().toLowerCase():undefined;
      if(bindingType&&bindingType.length<=32&&input.providerId===undefined)return{allowed:true,reason:'allowed',...proof('admin.user.binding.clear',{user_id:target.id,binding_type:bindingType})};
      if(input.bindingType===undefined&&Number.isSafeInteger(input.providerId)&&input.providerId!>0)return{allowed:true,reason:'allowed',...proof('admin.user.binding.clear',{user_id:target.id,provider_id:input.providerId})};
      return denied('invalid_binding');
    }
    default:return denied('unknown_action');
  }
}
