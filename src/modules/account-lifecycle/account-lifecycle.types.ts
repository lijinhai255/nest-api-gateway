import type {SqlTransaction} from '../../infrastructure/database/database.types.js';

/** 三个真实宿主；固定决定soft/hard，客户端不能选择trusted旁路。 */
export type AccountLifecycleEntry='admin_manage'|'admin_delete'|'self';
/** 内部审计事实；不作为HTTP tombstone DTO。 */
export type AccountLifecycleAction='soft_delete'|'hard_delete';
/** Auth入场事实的最小结构，不能包含钱包/设置/能力视图或原Bearer。 */
export interface LifecycleCredential {
 /** 当前服务器用户主键/入场名/系统角色，Core会clone并冻结。 */ readonly user:Readonly<{id:number;username:string;role:number}>;
 /** 原会话ID，PAT为其原pat:<id>；不接受body构造。 */ readonly sessionId:string;
 /** 缺省为browser session；PAT不能借机改为session。 */ readonly credentialKind?:'session'|'access_token';
 /** 仅PAT的真实行ID。 */ readonly accessTokenId?:number;
 /** 原认证版本；Core实际调用要求正安全整数。 */ readonly authVersion?:number;
 /** 原存储grant，不是当前capability交集；缺省仅browser有效。 */ readonly scopes?:readonly string[];
}
/** 已经完成源入口认证/proof的宿主输入；首次await前被复制。 */
export interface AccountLifecycleInput {
 /** 固定宿主来源。 */ readonly entry:AccountLifecycleEntry;
 /** 正安全整数目标；self必须等于actor。 */ readonly targetId:number;
 /** 原credential facts，不是新的授权凭证。 */ readonly identity:LifecycleCredential;
}
/** Scoped/Unscoped预读的最小目标事实，purged始终当不存在。 */
export interface DeletionTargetFacts {
 /** 必须与真实路径或manage id相同。 */ readonly id:number;
 /** 当前系统角色，missing manage由pure helper用role0占位。 */ readonly role:number;
 /** 非null为softdeleted；不代表恢复能力。 */ readonly deletedAt:string|null;
 /** 私有hard-purge状态，仅服务器使用。 */ readonly purgedAt:string|null;
}
/** 固定proof声明；宿主消费后才进入core事务。 */
export interface DeletionPreflight {
 /** 三宿主决定的soft或hard。 */ readonly action:AccountLifecycleAction;
 /** 不允许manage proof替代delete proof。 */ readonly scope:'admin.user.delete'|'account.delete';
 /** self空context，其余精确目标。 */ readonly context:Readonly<{user_id:number}|Record<string,never>>;
}
/** 仅真实commit后返回给宿主后提交审计。 */
export interface AccountLifecycleResult {
 /** 原目标ID，金融行继续保留这个ID。 */ readonly targetId:number;
 /** 变更前真实名，不从scrub空壳查询生成。 */ readonly originalUsername:string;
 /** 本次DELETE RETURNING实际删除的PAT数量，可以为0。 */ readonly revokedAccessTokens:number;
 /** 实际完成的源动作，不等同model物理存储形态。 */ readonly action:AccountLifecycleAction;
}
/** 由宿主闭包调用统一Auth重验；Core不签发/消费proof、不发送网络。 */
export type LifecycleActorRecheck=(client:SqlTransaction,identity:LifecycleCredential)=>Promise<Record<string,unknown>>;
