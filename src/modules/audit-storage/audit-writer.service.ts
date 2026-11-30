import {Injectable,Logger} from '@nestjs/common';
import {randomUUID} from 'node:crypto';
import type {Request} from 'express';
import {DatabaseService} from '../../infrastructure/database/database.service.js';
import {projectAuditOther} from './audit.protocol.js';
import {goAuditText} from './audit-json.js';

/** 审计归属/当次操作者的最小标量；不是业务认证凭证，业务事务须另行重验。 */
export interface AuditActorFacts {
 /** 通常为真实actor ID；OAuth失败attempt仅可用已验证PG flow的owner ID，绝不消费body身份。 */ readonly id:number;
 /** 入场名称供admin_info使用；row.username可按Go在记录时另查。 */ readonly username:string;
 /** 当次已验证actor的入场角色；OAuth匿名attempt为0，不取旧flow角色或当前owner角色。 */ readonly role:number;
 /** 已验证凭证来源；PAT不伪装为会话。 */ readonly authMethod:'session'|'access_token';
}
/** 请求白名单，没有Bearer/Cookie、原始URL、query或body。 */
export interface AuditRequestFacts {
 /** 此进程为请求生成的UUID，不消费客户端同名header。 */ readonly requestId:string;
 /** Express既定trust proxy策略解析的IP，缺省使用socket。 */ readonly ip:string;
 /** 原UA全文，用于Go login other；顶层落库另截512码点。 */ readonly userAgent:string;
 /** 服务器HTTP方法。 */ readonly method:string;
 /** 宿主硬编码的路由模板，不能使用originalUrl。 */ readonly route:string;
}
/** 提交后的服务器事实；各producer必须从Go动作白名单重建other，不能传请求对象。 */
export interface CommittedAuditEvent {
 /** 入场审计facts，不保留AuthContext；可信OAuth flow归属例外不构成业务actor。 */ readonly actor:AuditActorFacts;
 /** 入场冻结请求白名单。 */ readonly request:AuditRequestFacts;
 /** Go四类之一，不把security_audit_events当成完整审计。 */ readonly category:'login'|'security'|'operation'|'access_token';
 /** 固定服务器动作名。 */ readonly action:string;
 /** 已完成业务的真实HTTP状态。 */ readonly status:number;
 /** 真实业务结果，HTTP200不代表true。 */ readonly success:boolean;
 /** Go英文兜底信息，不能包含原错误/秘密。 */ readonly content:string;
 /** 登录传已验证名称；空/省略按Go在记录时查未软删除users名称，查不到为空。 */ readonly username?:string;
 /** 仅Go明确给row的PAT SHA256，默认空；operation/security不自动填入。 */ readonly tokenRef?:string;
 /** Go AuditOther六个已知字段，动作参数须由各producer显式白名单组装。 */ readonly other?:Readonly<Record<string,unknown>>;
}
/** requestIds只保存server UUID，不保存请求内容；请求被回收后自动释放。 */
const requestIds=new WeakMap<object,string>();
/** 明确的凭证键拒绝网；不把它冒充对任意内容的秘密扫描器，producer仍负白名单责任。 */
const credentialKeys=new Set(['password','password_hash','authorization','cookie','set_cookie','proof','proof_token','security_proof','access_token','refresh_token','api_key','key','secret','client_secret']);
/** Go AuditOther公开struct字段，未知顶层不能借RawMessage进入存储。 */
const otherKeys=new Set(['op','admin_info','audit_info','root_info','login_method','user_agent']);

/** @param identity 真实认证结果的最小结构。 @returns 与原对象分离的冻结标量；不鉴权，不授予业务权限。 */
export function auditActorFacts(identity:Readonly<{user:Readonly<{id:number;username:string;role:number}>;credentialKind?:'session'|'access_token'}>):Readonly<AuditActorFacts>{
 return Object.freeze({id:identity.user.id,username:identity.user.username,role:identity.user.role,authMethod:identity.credentialKind??'session'});
}
/** @param req 原Express请求，只读取服务器IP/方法/UA。 @param route 宿主常量路由模板。 @returns 冻结白名单；同请求保持同server UUID。 */
export function auditRequestFacts(req:Request,route:string):Readonly<AuditRequestFacts>{
 // requestId来自本进程WeakMap，不接受客户端的X-Request-ID冒充关联标识。
 let requestId=requestIds.get(req);if(!requestId){requestId=randomUUID();requestIds.set(req,requestId);}
 return Object.freeze({requestId,ip:req.ip??req.socket?.remoteAddress??'',userAgent:typeof req.headers['user-agent']==='string'?req.headers['user-agent']:'',method:req.method,route});
}
/** @returns 无输入内容的固定内部事实错误；仅Writer捕获，不改变已提交业务。 */
function invalid():never{throw new Error('Invalid committed audit facts');}
/** @param value 服务器文本。 @param max 可选varchar码点上限，省略不截断。 @returns Go合法Unicode文本，超界拒绝而非静默丢失字段。 */
function text(value:unknown,max?:number):string{if(typeof value!=='string')return invalid();const result=goAuditText(value);if(max!==undefined&&Array.from(result).length>max)return invalid();return result;}
/** @param value producer元数据对象。 @param key 固定字段名。 @returns 自有data值；非对象/缺省/getter均为undefined，不执行访问器。 */
function dataField(value:unknown,key:string):unknown{return value!==null&&typeof value==='object'?Object.getOwnPropertyDescriptor(value,key)?.value:undefined;}
/** @param value producer白名单JSON。 @param allowedKeyPaths 经固定动作/路由证明可用作公开标识的精确key路径，其它凭证键仍拒绝。 @param location 当前精确字段路径。 @param ancestors 当前递归对象，防循环。 @param depth 有界递归深度。 @returns 独立普通JSON副本，不执行getter/toJSON或接受不精确整数。 */
function safeJSON(value:unknown,allowedKeyPaths:ReadonlySet<string>=new Set(),location='',ancestors=new Set<object>(),depth=0):unknown{
 if(depth>64)return invalid();
 if(value===null||typeof value==='boolean')return value;
 if(typeof value==='string')return goAuditText(value);
 if(typeof value==='number'){if(!Number.isFinite(value)||Number.isInteger(value)&&!Number.isSafeInteger(value))return invalid();return value;}
 if(typeof value!=='object'||ancestors.has(value))return invalid();
 if(!Array.isArray(value)&&![Object.prototype,null].includes(Object.getPrototypeOf(value)))return invalid();
 const path=new Set(ancestors);path.add(value);
 if(Array.isArray(value)){
  // 数组同样不得经可执行getter或稀疏位偷偷读取输入。
  if(Object.getPrototypeOf(value)!==Array.prototype||Reflect.ownKeys(value).length!==value.length+1)return invalid();
  for(let index=0;index<value.length;index++)if(!Object.hasOwn(Object.getOwnPropertyDescriptor(value,String(index))??{},'value'))return invalid();
  return value.map((item,index)=>safeJSON(item,allowedKeyPaths,`${location}.${index}`,path,depth+1));
 }
 // descriptors拒绝隐藏的可执行getter；Object.create(null)防止__proto__键变成原型赋值。
 const descriptors=Object.getOwnPropertyDescriptors(value),output:Record<string,unknown>=Object.create(null);
 for(const [key,descriptor]of Object.entries(descriptors)){
  if(!descriptor.enumerable)continue;
  const publicName=key==='key'&&typeof descriptor.value==='string'&&allowedKeyPaths.has(`${location}.key`);
  if(!Object.hasOwn(descriptor,'value')||credentialKeys.has(key.toLowerCase().replaceAll('-','_'))&&!publicName)return invalid();
  output[goAuditText(key)]=safeJSON(descriptor.value,allowedKeyPaths,location?`${location}.${key}`:key,path,depth+1);
 }
 return output;
}

/** 独立审计写入器，只依赖唯一Database；不反向依赖Auth/Reader或控制业务事务。 */
@Injectable()
export class AuditWriterService {
 /** 固定日志不含驱动异常、SQL或事件原文。 */
 private readonly logger=new Logger(AuditWriterService.name);
 /** @param database 唯一DataSource普通query入口；明确不接受未提交的SqlTransaction。 */
 constructor(private readonly database:DatabaseService){}
 /**
  * Go RecordAuditLog兼容的提交后best-effort；调用方必须await，失败不抛出让客户端重试已提交动作。
  * @param event 已完成事务后的白名单facts；同步复制完成后才第一次I/O，不持有body/actor可变引用。
  * @returns 一次存储尝试完成；验证/DB失败只写固定warning，不重试，不回滚已提交业务。
  */
 async recordAfterCommit(event:CommittedAuditEvent):Promise<void>{
  try{
   // 全部facts在首次await前变成独立绑定参数；后续调用者修改不能污染事件。
   const actor=event.actor,request=event.request;
   if(!Number.isSafeInteger(actor.id)||actor.id<1||!Number.isSafeInteger(actor.role)||!['session','access_token'].includes(actor.authMethod)||!['login','security','operation','access_token'].includes(event.category)||!Number.isInteger(event.status)||event.status<100||event.status>599||typeof event.success!=='boolean')invalid();
   // op/opParams是固定动作与参数，auditInfo/routeParams是路由结果与参数；只读data descriptor，不提前执行getter。
   const op=dataField(event.other,'op'),opParams=dataField(op,'params'),auditInfo=dataField(event.other,'audit_info'),routeParams=dataField(auditInfo,'params');
   // option.update只允许设置名；plugin generic只允许四个固定宿主的公开路由标识。
   const optionKey=event.action==='option.update'&&dataField(op,'action')==='option.update';
   // pluginRoute仅匹配四个既有宿主的服务器方法/模板，不接受原URL或query。
   const pluginRoute=request.method==='POST'&&['/api/plugin/task/:key/activate','/api/plugin/task/:key/status','/api/plugin/task/:key/dryrun'].includes(request.route)||request.method==='DELETE'&&request.route==='/api/plugin/task/:key/versions/:version';
   // pluginName是路由公开标识；pluginKey还逐项绑定动作/请求/结果，不允许任意key路径。
   const pluginName=dataField(routeParams,'key');
   const pluginKey=event.category==='operation'&&event.action==='generic'&&dataField(op,'action')==='generic'&&pluginRoute&&dataField(opParams,'method')===request.method&&dataField(opParams,'route')===request.route&&dataField(auditInfo,'method')===request.method&&dataField(auditInfo,'route')===request.route&&dataField(auditInfo,'path')===request.route&&dataField(auditInfo,'status')===event.status&&dataField(auditInfo,'success')===event.success&&typeof pluginName==='string'&&/^[a-z0-9][a-z0-9_-]{0,29}$/u.test(pluginName);
   // allowedKeyPaths只在本事件有效，递归复制仍拒其它凭证键和嵌套伪装。
   const allowedKeyPaths=new Set<string>([...(optionKey?['op.params.key']:[]),...(pluginKey?['audit_info.params.key']:[])]);
   const other=safeJSON(event.other??{},allowedKeyPaths) as Record<string,unknown>;
   if(Object.keys(other).some(key=>!otherKeys.has(key)))invalid();
   // 复用Go typed struct序列化，默认/省略语义与Reader一致；不是whole-body审计。
   const encoded=JSON.stringify(projectAuditOther(JSON.stringify(other),'root')),tokenRef=event.tokenRef??'';
   if(tokenRef!==''&&!/^[a-f0-9]{64}$/u.test(tokenRef))invalid();
   const params:unknown[]=[randomUUID(),actor.id,text(event.username??'',64),[1,10,100].includes(actor.role)?actor.role:0,Math.floor(Date.now()/1000),event.category,text(event.action,128),tokenRef,actor.authMethod,text(request.ip,64),Array.from(text(request.userAgent)).slice(0,512).join(''),text(request.method,16),text(request.route,255),event.status,event.success,text(request.requestId||randomUUID(),64),text(event.content),encoded];
   // 空用户名沿Go GetUsernameById的默认soft-delete scope；admin_info入场名不被查询覆盖。
   const inserted=await this.database.query(`INSERT INTO audit_logs(event_id,user_id,username,actor_role,created_at,category,action,token_ref,auth_method,ip,user_agent,method,route,status,success,request_id,content,other) VALUES($1,$2,COALESCE(NULLIF($3,''),(SELECT username FROM users WHERE id=$2 AND deleted_at IS NULL),''),$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18::json) RETURNING id`,params);
   if(inserted.rowCount!==1||inserted.rows.length!==1)invalid();
  }catch{this.logger.warn('Audit event could not be stored');}
 }
}
