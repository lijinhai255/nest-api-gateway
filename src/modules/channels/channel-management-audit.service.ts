import {HttpException,Injectable} from '@nestjs/common';
import type {Request} from 'express';
import type {AuthContext} from '../auth/auth.types.js';
import {auditActorFacts,auditRequestFacts,AuditWriterService} from '../audit-storage/audit-writer.service.js';
import {ChannelBusinessRejected} from './channel-business-error.js';

/** 仅真实handler显式记录的安全动作数据；绝不接受请求对象或原raw字段。 */
export interface ChannelAuditSuccess {
 /** 本域固定Go动作名，默认generic留给Auth管理写fallback。 */readonly action:string;
 /** 已由producer逐字段重建的安全参数。 */readonly params:Readonly<Record<string,unknown>>;
}
/** 进程内事实不进入公开DTO；只把本域已核实写回结果绑定到其返回对象。 */
const completed=new WeakMap<object,Readonly<ChannelAuditSuccess>>();
/** @param result 真实提交前已核实的响应对象。 @param action 源固定动作。 @param params 安全标量/字段名白名单。 @returns 同一公开对象，不增加任何序列化字段。 */
export function channelAuditResult<T extends object>(result:T,action:string,params:Readonly<Record<string,unknown>>):T{completed.set(result,Object.freeze({action,params:structuredClone(params)}));return result;}
/** Go有模板的本域操作；未登记动作沿Go返回action本身。 */
const templates:Readonly<Record<string,string>>=Object.freeze({'channel.create':'Created channel ${name} (type ${type}, count ${count})','channel.update':'Updated channel ${name} (ID: ${id})','channel.delete':'Deleted channel ${name} (ID: ${id})','channel.delete_batch':'Batch deleted ${count} channels','channel.delete_disabled':'Deleted all disabled channels (${count})','channel.key_view':'Viewed channel key ${name} (ID: ${id})','channel.tag_disable':'Disabled channels with tag ${tag}','channel.tag_enable':'Enabled channels with tag ${tag}','channel.tag_edit':'Edited channels with tag ${tag}','channel.tag_batch_set':'Batch set tag for ${count} channels','channel.copy':'Copied channel (source ID: ${sourceId}) to ${name} (new ID: ${id})'});
/** @param facts 明确动作与白名单值。 @returns 固定Go英文兜底模板，不拼接外部错误。 */
function content(facts:ChannelAuditSuccess):string{return (templates[facts.action]??facts.action).replace(/\$\{([^}]+)\}/gu,(_match,key:string)=>String(facts.params[key]??''));}
/** Channels/Root插件管理的提交后producer，不反向依赖授权或控制业务交易。 */
@Injectable()
export class ChannelManagementAuditService {
 /** @param writer 共享唯一审计存储；不构造第二DB/reader。 */constructor(private readonly writer:AuditWriterService){}
 /**
  * 已通过AdminAuth/RootAuth后才进入，静态资源拒绝与业务拒绝保留真实失败状态。
  * @param req 真实请求，只读取固定route参数和既有IP策略。
  * @param route 宿主常量Go模板，尾斜杠按源保留。
  * @param identity 入场可信身份，第一次await前冻结显示名/角色；业务仍另行锁内重验。
  * @param work 授权/交易或有界网络；本函数不持DB锁。
  * @param success 仅源显式manual producer，使用真实结果和先前固定标量。
  * @returns 原业务结果，审计失败不得改变已提交结果。
  */
 async run<T>(req:Request,route:string,identity:AuthContext,work:()=>Promise<T>,success?:(result:T)=>ChannelAuditSuccess):Promise<T>{
  const actor=auditActorFacts(identity),request=auditRequestFacts(req,route),routeParams=Object.fromEntries([...route.matchAll(/:([A-Za-z_][A-Za-z_0-9]*)/gu)].map(match=>[match[1]!,String(req.params[match[1]!]??'')]));
  let result:T;try{result=await work();}catch(error){const status=error instanceof ChannelBusinessRejected?200:error instanceof HttpException?error.getStatus():500;await this.record(actor,request,routeParams,status,false);throw error;}
  const businessSuccess=!(result!==null&&typeof result==='object'&&Object.hasOwn(result,'success')&&(result as unknown as {success:unknown}).success===false);
  let manual:ChannelAuditSuccess|undefined;
  // 提交后展示事实构造失败也不能改变已提交结果；只退到不含body的generic事实。
  if(businessSuccess){try{manual=success?.(result)??(result!==null&&typeof result==='object'?completed.get(result):undefined);}catch{manual=undefined;}}
  await this.record(actor,request,routeParams,200,businessSuccess,manual);return result;
 }
 /** @param actor 入场事实。 @param request 固定请求事实。 @param params 仅路由参数。 @param status 真实返回码。 @param success 业务是否成功。 @param manual 源显式成功producer。 @returns 单次best-effort完成，无重试无业务throw。 */
 private async record(actor:ReturnType<typeof auditActorFacts>,request:ReturnType<typeof auditRequestFacts>,params:Record<string,string>,status:number,success:boolean,manual?:ChannelAuditSuccess):Promise<void>{
  // manual对应recordManageAudit，源不加audit_info；fallback对应finishAdminAudit。
  const action=manual?.action??'generic',op=manual??{action,params:{method:request.method,route:request.route}};
  try{await this.writer.recordAfterCommit({actor,request,category:'operation',action,status,success,content:manual?content(manual):`${request.method} ${request.route}`,other:{op:{action,params:op.params},admin_info:{admin_id:actor.id,admin_username:actor.username,admin_role:actor.role,auth_method:actor.authMethod},...(manual?{}:{audit_info:{method:request.method,route:request.route,path:request.route,status,success,...(Object.keys(params).length?{params}:{})}})}});}catch{/* Writer按契约不抛；防注入替身异常改变已提交业务。 */}
 }
}
