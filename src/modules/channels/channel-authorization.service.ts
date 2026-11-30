import {ForbiddenException,Injectable,UnauthorizedException} from '@nestjs/common';
import {DatabaseService} from '../../infrastructure/database/database.service.js';
import type {SqlTransaction} from '../../infrastructure/database/database.types.js';
import {GO_OPTIONS_LOCK} from '../../infrastructure/settings/go-options.js';
import {AuthService} from '../auth/auth.service.js';
import type {AuthContext} from '../auth/auth.types.js';
import {ChannelConditionalPermissionDenied} from './channel-business-error.js';
import {AuthorizationPermissionDenied,AuthorizationService} from '../authorization/authorization.service.js';
import type {Permission} from '../authorization/authorization.types.js';
import {pluginLock} from '../plugins/plugin.types.js';

/** 已在唯一池活动事务中重验的事实，不能直接当HTTP响应返回。 */
export interface ChannelAccess {
 /** 唯一QueryRunner的事务连接，禁止换成全局Repository。 */ readonly client:SqlTransaction;
 /** 当前锁内真实用户；不会信任原UI矩阵。 */ readonly actor:Readonly<Record<string,unknown>>;
}
/** 宿主常量决定锁与角色，不从HTTP body接受这些选项。 */
export interface ManagementLockPlan {
 /** 当前操作需要Go设置一致性；mutation统一exclusive防止priority集合phantom。 */ readonly go:'shared'|'exclusive';
 /** 原插件writer需要既有registry锁；普通渠道无需取得。 */ readonly plugin?:boolean;
 /** 原Root源码/秘密门槛，true要求锁内仍恰为100。 */ readonly root?:boolean;
}
/** 管理资源的唯一交易编排；不用于Relay/Tasks的可信运行态路由或Billing。 */
@Injectable()
export class ChannelAuthorizationService {
 /** @param database 唯一池。 @param auth 原credential/实时expiry复核。 @param authorization 当前规则与策略锁。 */
 constructor(private readonly database:DatabaseService,private readonly auth:AuthService,private readonly authorization:AuthorizationService){}
 /**
  * 先GO→policy→可选plugin，后当前user/credential；全部持有到commit。
  * @param identity 入口真实鉴权结果，首次await前冻结credential/id/version/scopes。
  * @param required 宿主固定静态资源动作，不反向追加PAT动态scope。
  * @param work 同client业务回调；不得跨网络/编译/QuickJS执行。
  * @param plan 宿主常量锁计划，读操作shared，变更exclusive。
  * @returns 已提交真实结果；任何失败整体回滚。
  */
 async run<T>(identity:AuthContext,required:readonly Permission[],work:(access:ChannelAccess)=>Promise<T>,plan:ManagementLockPlan={go:'exclusive'}):Promise<T>{
  if(!identity?.user||!Number.isSafeInteger(identity.user.id)||!identity.sessionId)throw new UnauthorizedException('Authentication required');
  if(!['shared','exclusive'].includes(plan.go)||plan.plugin!==undefined&&typeof plan.plugin!=='boolean'||plan.root!==undefined&&typeof plan.root!=='boolean')throw new Error('Invalid management lock plan');
  // original保留PAT原grant，绝不使用有效矩阵替代；requested和lockPlan也在等待前固定。
  const original:AuthContext={...identity,user:Object.freeze({...identity.user}),...(identity.scopes?{scopes:Object.freeze([...identity.scopes]) as unknown as string[]}:{})};
  const requested=required.map(permission=>Object.freeze({resource:permission.resource,action:permission.action})),lockPlan={...plan};
  return this.database.transaction(async client=>{
   await client.query(lockPlan.go==='exclusive'?'SELECT pg_advisory_xact_lock($1)':'SELECT pg_advisory_xact_lock_shared($1)',[GO_OPTIONS_LOCK]);
   await this.authorization.lockPolicy(client,'shared');
   if(lockPlan.plugin)await client.query('SELECT pg_advisory_xact_lock($1)',[pluginLock]);
   // actor是锁后当前角色；原Root或Admin已被撤销/降级不得继续提交。
   const actor=await this.auth.assertSecurityActor(client,original);
   if(Number(actor.role)<10)throw new ForbiddenException({code:'AUTH_INSUFFICIENT_PRIVILEGE',message:'Unauthorized, insufficient privileges'});
   if(lockPlan.root&&Number(actor.role)!==100)throw new ForbiddenException({code:'AUTH_INSUFFICIENT_PRIVILEGE',message:'Unauthorized, insufficient privileges'});
   await this.authorization.assertPermissions(client,{id:Number(actor.id),role:Number(actor.role)},requested);
   return work(Object.freeze({client,actor:Object.freeze(actor)}));
  });
 }
 /** @param access 此实例run回调中的当前事实。 @param required 字段分类后追加的当前user权限。 @returns 当前动作通过；PAT仅在入口消费静态scope。 */
 async require(access:ChannelAccess,required:readonly Permission[]):Promise<void>{try{await this.authorization.assertPermissions(access.client,{id:Number(access.actor.id),role:Number(access.actor.role)},required);}catch(error){if(error instanceof AuthorizationPermissionDenied)throw new ChannelConditionalPermissionDenied(required.some(permission=>permission.resource==='task_plugin'&&permission.action==='bind'));throw error;}}
}
