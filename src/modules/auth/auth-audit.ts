import {HttpException} from '@nestjs/common';
import type {Request} from 'express';
import {auditActorFacts,auditRequestFacts,type AuditActorFacts,type AuditRequestFacts,type CommittedAuditEvent} from '../audit-storage/audit-writer.service.js';
import type {AuthContext} from './auth.types.js';

/** 服务器动作英文兜底来自Go controller/audit.go；不允许请求参数选择动作或文案。 */
const contents={
 'user.security_verify':'Completed security verification','user.password_change':'Account password change','user.account_delete':'Account deletion',
 'user.2fa_setup':'Started two-factor authentication setup','user.2fa_enable':'Enabled two-factor authentication','user.2fa_disable_self':'Disabled two-factor authentication','user.2fa_backup_codes':'Regenerated two-factor backup codes','user.2fa_disable':'Force-disabled two-factor authentication for the user',
 'access_token.generate':'Generated an access token','access_token.rename':'Renamed an access token','access_token.update':'Changed access token permissions','access_token.revoke':'Revoked an access token',
 'user.binding_start':'Account binding request','user.binding_bind':'Account binding','user.binding_clear':'Cleared account binding',
} as const;
/** 仅已实现的服务器producer可选择的动作集合。 */
export type AuthAuditAction=keyof typeof contents;
/** 入场冻结事实；原凭证只允许验证过的PAT SHA引用，不存Bearer/proof。 */
export interface SecurityAuditFacts {
 /** 已认证操作者，不指向原AuthContext可变对象。 */readonly actor:Readonly<AuditActorFacts>;
 /** 已冻结的请求方法/模板路由/IP/UA，无body/query/header凭证。 */readonly request:Readonly<AuditRequestFacts>;
 /** 仅真正PAT身份携带的已验证摘要；用于Go op.params而非rowref。 */readonly tokenRef?:string;
}
/** @param req 原真实HTTP请求。 @param identity 已通过鉴权的身份。 @param route 服务器固定模板。 @returns 与请求/actor分离的冻结事实；不访问数据库。 */
export function captureSecurityAudit(req:Request,identity:AuthContext,route:string):Readonly<SecurityAuditFacts>{
 return Object.freeze({actor:auditActorFacts(identity),request:auditRequestFacts(req,route),...(identity.credentialKind==='access_token'&&identity.accessTokenRef?{tokenRef:identity.accessTokenRef}:{})});
}
/**
 * 构造Go recordUserSecurityAudit/recordManageAuditFor兼容事实，不写数据库。
 * @param facts 入场已冻结的身份/请求。
 * @param action 服务器固定动作。
 * @param params producer逐字段白名单，绝不能传body/密码/code/proof/context对象。
 * @param status 完成尝试的HTTP状态，省略200。
 * @param managed true仅管理员reset等来源明确带admin_info的动作；普通安全操作不自动提为operation。
 * @returns 提交后交Writer的一次事件；success参数存在时才附来源audit_info。
 */
export function securityAuditEvent(facts:SecurityAuditFacts,action:AuthAuditAction,params:Readonly<Record<string,unknown>>={},status=200,managed=false):CommittedAuditEvent{
 // fields仅复制宿主白名单；PAT引用来自认证结果而不是调用方输入。
 const fields:Record<string,unknown>={...params,...(!managed&&facts.tokenRef?{token_ref:facts.tokenRef}:{})};
 // success只由服务器最终业务结果驱动；未声明success的Go安全动作固定成功。
 const success=typeof fields.success==='boolean'?fields.success:true;
 // 只有Go绑定清除模板包含目标公开名称；不渲染任意请求字符串或异常。
 const content=action==='user.binding_clear'?`Cleared ${String(fields.bindingType??'')} binding for user ${String(fields.username??'')}`:contents[action];
 return {actor:facts.actor,request:facts.request,category:managed?'operation':'security',action,status,success,content,other:{op:{action,params:fields},...(managed?{admin_info:{auth_method:facts.actor.authMethod,admin_id:facts.actor.id,admin_username:facts.actor.username,admin_role:facts.actor.role}}:{}),...(typeof fields.success==='boolean'?{audit_info:{method:facts.request.method,route:facts.request.route,path:facts.request.route,status,success}}:{})}};
}
/**
 * 成功登录专用投影，不用于refresh/安全轮换或未完成挑战。
 * @param actor 最终已验证登录用户，归属与username均取该用户。
 * @param request 入场请求冻结事实。
 * @param method 会话保留的主认证方法；github仅在审计中映射oauth:github。
 * @param verificationMethod 完成MFA时传2fa，缺省不增加该字段。
 * @returns login事件；fullUA只放other，Writer负责顶层512码点。
 */
export function loginAuditEvent(actor:AuditActorFacts,request:AuditRequestFacts,method:string,verificationMethod?:'2fa'):CommittedAuditEvent{
 // sourceMethod不改写会话的login_method，只将Node内部github映射Go动态provider名。
 const sourceMethod=method==='github'?'oauth:github':method;
 return {actor,request,category:'login',action:'login',status:200,success:true,username:actor.username,content:`Logged in successfully via ${sourceMethod}`,other:{op:{action:'login',params:{method:sourceMethod,...(verificationMethod?{verification_method:verificationMethod}:{})}},login_method:sourceMethod,user_agent:request.userAgent}};
}

/**
 * 将宿主自己的HTTP异常降为安全结果，不复制message/stack/任意异常属性。
 * @param error 当前操作抛出的真实异常，不从请求体传入。
 * @returns 实际HTTP状态及可选服务器错误码；未知异常只记500，不包含原文。
 */
export function securityAuditFailure(error:unknown):{status:number;code?:string}{
 // response仅取Nest显式异常的code，消息/SQL/秘密不进入事件。
 const response=error instanceof HttpException?error.getResponse():undefined;
 const code=typeof response==='object'&&response!==null&&'code'in response&&typeof response.code==='string'&&/^[A-Z][A-Z0-9_]{0,127}$/u.test(response.code)?response.code:undefined;
 return {status:error instanceof HttpException?error.getStatus():500,...(code?{code}:{})};
}

/**
 * Go OAuth bind callback的特殊审计归属：日志owner是已查验state所属用户，角色属于本次可选认证。
 * @param ownerId 唯一PG oauth_flows已验证行的user_id，绝不可从query/body/payload角色取值。
 * @param request 入口固定模板/UA/IP等白名单。
 * @param actor 本次已经验证的可选browser事实；完全匿名省略，角色0仅Root可读。
 * @returns 仅供失败attempt审计的事实，没有sessionId/version/scopes，不能用作AuthContext或业务授权。
 * @throws 数据库owner不是正安全整数时内部失败；不伪造actor或跳过认证。
 */
export function trustedFlowBindingAudit(ownerId:number,request:AuditRequestFacts,actor?:AuditActorFacts):Readonly<SecurityAuditFacts>{
 if(!Number.isSafeInteger(ownerId)||ownerId<1)throw new Error('Invalid trusted flow audit owner');
 return Object.freeze({actor:Object.freeze({id:ownerId,username:'',role:actor?.role??0,authMethod:actor?.authMethod??'session'}),request});
}
