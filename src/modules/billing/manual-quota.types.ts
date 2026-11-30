import type { SqlTransaction } from '../../infrastructure/database/database.types.js';

/** Billing内部人工调整，不接受HTTP原样对象；每次HTTP调用必须产生新operationId。 */
export interface ManualQuotaInput {
  /** 本次服务器资金操作UUID，仅精确内部重试可复用。 */ operationId:string;
  /** 已验证目标/操作者真实用户主键。 */ userId:number; actorId:number;
  /** Go三种操作；只有override接受零与负数。 */ mode:'add'|'subtract'|'override';
  /** 请求额度，绝不接受字符串或不安全整数。 */ value:number;
  /** 服务端生成trace，与资金operationId独立；省略由Billing生成。 */ requestId?:string;
  /** 已认证凭证种类，仅用于非秘密操作日志。 */ authMethod?:'session'|'access_token'|'internal';
  /** 真实认证admission冻结的显示姓名/角色，仅日志用；权限仍按锁内当前角色判断，旧内部调用省略则锁内fallback。 */ admissionActor?:{/** 认证上下文用户名，不从body取。 */ username:string;/** 认证上下文管理角色。 */ role:number};
  /** HTTP编排在稳定顺序预锁actor/target后重验凭证；旧内部调用省略。 */ authorize?:(client:SqlTransaction)=>Promise<void>;
}
/** 原子资金journal的安全整数投影；不保存超过安全范围的delta。 */
export interface ManualQuotaReceipt {
  /** 冻结资金操作与身份主键。 */ id:string; userId:number; actorId:number;
  /** 冻结原模式/值及调整前后钱包。 */ mode:ManualQuotaInput['mode']; requestedValue:number; before:number; after:number;
  /** Go日志需要的锁内用户名和真实角色。 */ username:string; actorUsername:string; actorRole:number;
  /** 原操作的服务端trace及凭证种类。 */ requestId:string; authMethod:string;
}
/** Go人工额度业务失败使用HTTP200信封；认证错误仍由鉴权层401/403表达。 */
export class ManualQuotaError extends Error {
  /** @param reason 可审计的固定失败分类，不含SQL/密码。 @param message 仅内部固定Go文案，外部请求不得直接传入。 */
  constructor(readonly reason:'invalid_parameters'|'permission_denied'|'target_not_found'|'quota_limit_exceeded'|'database_error',message?:string){super(message??({invalid_parameters:'Invalid parameters',permission_denied:'No permission to update users of same or higher permission level',target_not_found:'User does not exist',quota_limit_exceeded:`wallet quota exceeds ${Number.MAX_SAFE_INTEGER}`,database_error:'Quota adjustment failed'})[reason]);}
}
