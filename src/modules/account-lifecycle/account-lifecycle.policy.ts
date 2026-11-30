import {ForbiddenException} from '@nestjs/common';
import type {AccountLifecycleEntry,DeletionPreflight,DeletionTargetFacts} from './account-lifecycle.types.js';

/** Go业务200错误；HTTP宿主显式转换，不能被当作成功或秘密诊断输出。 */
export class AccountLifecycleBusinessError extends Error {
 /** ApiErrorT保留message_key；普通ApiError的record-not-found不附加。 */ readonly messageKey?:string;
 /** @param message 固定来源消息，不接受原SQL/body。 @param translated 缺省true对应ApiErrorT；false不附message_key。 */
 constructor(message:string,translated=true){super(message);this.name='AccountLifecycleBusinessError';if(translated)this.messageKey=message;}
}
/** @param value 服务器或HTTP规范化ID。 @returns 是否为正安全整数，绝不支持Go零id选首行。 */
export function positiveLifecycleId(value:unknown):value is number{return typeof value==='number'&&Number.isSafeInteger(value)&&value>0;}
/**
 * 复现删除前置顺序；self仅声明proof，不抢先覆盖Auth方法的Root403。
 * @param entry 服务器固定宿主。
 * @param actor 真实入场用户ID/角色。
 * @param targetId 规范化正目标ID。
 * @param target 源Scoped/Unscoped预读，缺省为不存在；purged也不存在。
 * @returns 与输入分离的冻结proof声明，不执行认证/写入/恢复。
 * @throws 来源业务拒绝或当前角色不足；内部宿主/事实损坏为固定Error。
 */
export function preflightAccountDeletion(entry:AccountLifecycleEntry,actor:Readonly<{id:number;role:number}>,targetId:number,target:DeletionTargetFacts|undefined):DeletionPreflight{
 if(!positiveLifecycleId(targetId))throw new AccountLifecycleBusinessError('Invalid parameters');
 if(!['admin_manage','admin_delete','self'].includes(entry)||!actor||!positiveLifecycleId(actor.id)||!Number.isSafeInteger(actor.role))throw new Error('Invalid account lifecycle host facts');
 if(entry==='self'){
  if(targetId!==actor.id)throw new Error('Self deletion must use its original actor');
  return Object.freeze({action:'soft_delete',scope:'account.delete',context:Object.freeze({})});
 }
 if(actor.role<10)throw new ForbiddenException({code:'AUTH_INSUFFICIENT_PRIVILEGE',message:'Unauthorized, insufficient privileges'});
 if(target&&target.id!==targetId)throw new Error('Invalid account lifecycle target facts');
 // current保留原soft事实，只有purged视为物理不存在；manage missing继续role0前置。
 const current=target?.purgedAt?undefined:target;
 if(entry==='admin_delete'&&(!current||current.deletedAt!==null))throw new AccountLifecycleBusinessError('record not found',false);
 // targetRole源初读未命中仍为0；hard已先Scoped拒绝missing，不能Root例外删peer。
 const targetRole=current?.role??0;
 if(!Number.isSafeInteger(targetRole))throw new Error('Invalid account lifecycle target role');
 if(entry==='admin_delete'?actor.role<=targetRole:actor.role!==100&&actor.role<=targetRole)throw new AccountLifecycleBusinessError('No permission to update users of same or higher permission level');
 if(entry==='admin_manage'&&targetRole===100)throw new AccountLifecycleBusinessError('Cannot delete super administrator account');
 return Object.freeze({action:entry==='admin_delete'?'hard_delete':'soft_delete',scope:'admin.user.delete',context:Object.freeze({user_id:targetId})});
}
