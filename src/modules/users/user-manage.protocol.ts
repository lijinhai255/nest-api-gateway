import {UserAdministrationError} from './user-admin.input.js';

/** 仅本片交付的Go状态/角色动作；delete由后续独立片负责。 */
export type UserManageAction='enable'|'disable'|'promote'|'demote';
/** 请求首次异步等待前固定的管理输入，不保存原body引用。 */
export interface UserManageInput {
  /** 请求id，安全边界要求正安全整数，绝不复制Go零id选首行行为。 */ readonly userId:number;
  /** 精确动作，同时用于proof context和固定审计事实。 */ readonly action:UserManageAction;
}
/** 来源动作只修改一个非零角色或状态字段，其余字段保留原数据库事实。 */
export interface UserManageChange {
  /** promote/demote新的系统角色；状态操作省略。 */ role?:number;
  /** enable/disable新的状态；角色操作省略。 */ status?:number;
}

/**
 * 固定Go ManageRequest的typed字段，忽略与管理动作无关的客户端赋值。
 * @param input 真实HTTP JSON，不修改调用方对象。
 * @returns 独立ID/action；未知字段不会变成财务/角色/资料写指令。
 * @throws UserAdministrationError 非正ID、字段类型或动作非法时返回Go业务错误。
 */
export function parseUserManage(input:unknown):UserManageInput{
  if(!input||typeof input!=='object'||Array.isArray(input))throw new UserAdministrationError('Invalid parameters');
  // body仅在同步读取期间使用；返回值不包含外部嵌套对象。
  const body=input as Record<string,unknown>;
  for(const field of ['id','value'])if(body[field]!==undefined&&body[field]!==null&&!Number.isSafeInteger(body[field]))throw new UserAdministrationError('Invalid parameters');
  for(const field of ['action','mode'])if(body[field]!==undefined&&body[field]!==null&&typeof body[field]!=='string')throw new UserAdministrationError('Invalid parameters');
  // userId与action保留已解码标量；只接受本片四个可执行动作。
  const userId=body.id??0,action=body.action??'';
  if(typeof userId!=='number'||userId<1||!['enable','disable','promote','demote'].includes(String(action)))throw new UserAdministrationError('Invalid parameters');
  return Object.freeze({userId,action:action as UserManageAction});
}

/**
 * 复现ManageUser的前置层级及动作保护，既用于proof前也用于锁内当前事实。
 * @param actorRole 已认证的当前服务器角色，不读取客户端role。
 * @param targetRole 已查得的目标角色；软删可在前置查询出现，不能在此假装已恢复。
 * @param action 固定四动作。
 * @returns 仅需要写入的非零role或status，实际版本变化由事务比较原值决定。
 * @throws UserAdministrationError Go可翻译业务失败，不能用未消费proof冒充动作通过。
 */
export function decideUserManage(actorRole:number,targetRole:number,action:UserManageAction):UserManageChange{
  if(actorRole!==100&&actorRole<=targetRole)throw new UserAdministrationError('No permission to update users of same or higher permission level');
  switch(action){
    case'enable':return{status:1};
    case'disable':if(targetRole===100)throw new UserAdministrationError('Cannot disable super administrator user');return{status:2};
    case'promote':
      if(actorRole!==100)throw new UserAdministrationError('Regular administrators cannot promote other users to administrator');
      if(targetRole>=10)throw new UserAdministrationError('This user is already an administrator');
      return{role:10};
    case'demote':
      if(targetRole===100)throw new UserAdministrationError('Cannot demote super administrator user');
      if(targetRole===1)throw new UserAdministrationError('This user is already a common user');
      return{role:1};
  }
}

/**
 * 投影真实Go clearUser零结构，故意不使用当前用户序列化器或目标资料。
 * @param role 事务最终已核验的系统角色。
 * @param status 事务最终已核验的状态。
 * @returns Go common.Marshal(model.User{Role,Status})的29个固定字段；空remark与admin_permissions按omitempty省略。
 */
export function projectManagedUser(role:number,status:number):Record<string,unknown>{
  return{id:0,username:'',password:'',original_password:'',display_name:'',role,status,email:'',github_id:'',discord_id:'',oidc_id:'',wechat_id:'',telegram_id:'',verification_code:'',quota:0,used_quota:0,request_count:0,group:'',aff_code:'',aff_count:0,aff_quota:0,aff_history_quota:0,inviter_id:0,DeletedAt:null,linux_do_id:'',setting:'',stripe_customer:'',created_at:0,last_login_at:0};
}

/**
 * 核对目标完整行的管理终态，不接受RETURNING旧候选或客户端资料。
 * @param before 目标UPDATE前同事务锁定的完整数据库行。
 * @param actual 所有规则/会话副作用结束后重新SELECT的当前行；缺失时拒绝。
 * @param role 当前动作应有的最终角色。
 * @param status 当前动作应有的最终状态。
 * @param version 实际变化才递增一次的预期安全认证版本。
 * @returns 完整保护字段保持，只有role/status/auth_version/updated_at可按本动作变化。
 * @throws 真实终态不一致时抛内部错误，由宿主整Tx回滚；异常不含原行或任何凭证。
 */
export function assertManagedUserState(before:Record<string,unknown>,actual:Record<string,unknown>|undefined,role:number,status:number,version:number):void{
  // mutable是此单一管理DML允许改变的列，钱包/资料/绑定/created_at等均不在集合中。
  const mutable=new Set(['role','status','auth_version','updated_at']);
  if(!actual||actual.deleted_at||actual.role!==role||actual.status!==status||!Number.isSafeInteger(version)||Number(actual.auth_version)!==version||Object.keys(actual).sort().join('\0')!==Object.keys(before).sort().join('\0'))throw new Error('User management state was not applied');
  // JSON标量和Date按真实值比较；BIGINT字符串保留原样，不通过Number把资金精度抹掉。
  if(Object.keys(before).some(field=>!mutable.has(field)&&JSON.stringify(actual[field])!==JSON.stringify(before[field])))throw new Error('User management protected fields were changed');
}
