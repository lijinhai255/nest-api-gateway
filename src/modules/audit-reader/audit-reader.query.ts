import {projectAuditRecord,type AuditFilter} from '../audit-storage/audit.protocol.js';

/** 只读固定Go19字段；other以文本交协议层，避免PG JSON驱动先舍入大整数。 */
const columns=Object.freeze(['id','event_id','user_id','username','actor_role','created_at','category','action','token_ref','auth_method','ip','user_agent','method','route','status','success','request_id','content','other_json']);
/** 单statement计划；params绝不作为SQL标识符或排序文本。 */
export interface AuditReadQuery {
  /** 固定列、固定排序的count/page共享statement快照。 */ sql:string;
  /** 来自纯协议filter及当前服务器角色的绑定值。 */ params:unknown[];
}
/** 真实页结果；超JS安全范围的Go int64以Node24原始JSON number输出。 */
export interface AuditReadPage {
  /** 已按Root协议完整投影的Go19字段，不含导入私有列。 */ items:Record<string,unknown>[];
  /** 实际count；number或Node24 lossless JSON number包装，不能转成字符串。 */ total:unknown;
  /** 来源一基页码。 */ page:number;
  /** 来源限制后的实际页长。 */ page_size:number;
}

/**
 * 构造同一statement下的count与page，空页仍保留真实total。
 * @param filter Root纯协议已验证、owner由认证宿主固定的过滤快照。
 * @param viewerRole Auth锁内当前角色；nonRoot只看事件冻结actor_role1/10，不关联owner当前角色。
 * @returns 单条参数化SQL及绑定值，不执行SQL或取得任何锁。
 * @throws 非法服务器角色为内部合同错误，不能当成空页成功。
 */
export function buildAuditReadQuery(filter:AuditFilter,viewerRole:number):AuditReadQuery{
  if(!Number.isSafeInteger(viewerRole)||viewerRole<1||viewerRole<10&&filter.userId===null)throw new Error('Invalid audit viewer role');
  // where只拼服务端固定表达式，params保留原始字符串/整秒int64文本及布尔false。
  const where:string[]=[],params:unknown[]=[];
  /** @param expression 固定列比较符。 @param value 已验证绑定值。 @returns 不返回值，追加过滤计划。 */
  const bind=(expression:string,value:unknown):void=>{params.push(value);where.push(`${expression}$${params.length}`);};
  if(viewerRole<100)where.push('actor_role IN(1,10)');
  if(filter.userId!==null)bind('user_id=',filter.userId);
  if(filter.username)bind('username=',filter.username);
  if(filter.category)bind('category=',filter.category);
  if(filter.tokenRef)bind('token_ref=',filter.tokenRef);
  if(filter.excludeTokenRef)bind('token_ref<>',filter.excludeTokenRef);
  if(filter.requestId)bind('request_id=',filter.requestId);
  if(filter.startTimestamp!==undefined)bind('created_at>=',filter.startTimestamp);
  if(filter.endTimestamp!==undefined)bind('created_at<=',filter.endTimestamp);
  if(filter.success!==undefined)bind('success=',filter.success);
  // pageSize/offset只用于最后两个绑定，不允许query提供任意ORDER BY或SQL片段。
  params.push(filter.pageSize,filter.offset);
  const selected=columns.map(column=>column==='other_json'?'other::text AS other_json':column).join(','),pageColumns=columns.join(','),output=columns.map(column=>`p.${column}`).join(',');
  const sql=`WITH filtered AS NOT MATERIALIZED (SELECT ${selected} FROM audit_logs WHERE ${where.join(' AND ')||'TRUE'}), counted AS (SELECT count(1)::text AS total FROM filtered), paged AS (SELECT ${pageColumns} FROM filtered ORDER BY created_at DESC,event_id DESC LIMIT $${params.length-1} OFFSET $${params.length}) SELECT c.total,${output} FROM counted c LEFT JOIN paged p ON TRUE ORDER BY p.created_at DESC,p.event_id DESC`;
  return{sql,params};
}

/**
 * 处理count LEFT JOIN page的实际驱动记录，任一坏字段拒绝整页。
 * @param rows 同一statement返回的完整记录；只有id=null表示真正空页sentinel。
 * @param filter 来源分页快照；不能用query直接控制身份。
 * @param view 锁内viewer角色与服务器固定self owner。
 * @returns Go分页对象；metadata仍由Root协议按root/admin/self投影。
 * @throws count、记录或metadata不符合存储合同时内部错误，不返回假空列表或部分成功。
 */
export function projectAuditPage(rows:readonly Record<string,unknown>[],filter:AuditFilter,view:Readonly<{viewerRole:number;selfUserId:number|null}>):AuditReadPage{
  // 空页也必须验证viewer/owner，不能因为没有逐行projectAuditRecord而泄漏另一范围的total。
  if(!Number.isSafeInteger(view.viewerRole)||view.viewerRole<1||view.viewerRole<10&&view.selfUserId===null||view.selfUserId!==filter.userId||view.selfUserId!==null&&(!Number.isSafeInteger(view.selfUserId)||view.selfUserId<1))throw new Error('Invalid audit page visibility');
  if(rows.length<1||typeof rows[0].total!=='string'||!/^(?:0|[1-9]\d*)$/u.test(rows[0].total))throw new Error('Invalid audit page count');
  // total在int64中保真，count值不能经Number先舍入再伪称精确。
  const total=BigInt(rows[0].total);
  if(total>(1n<<63n)-1n||rows.some(row=>row.total!==rows[0].total))throw new Error('Invalid audit page count');
  // items只接受真实page行，空页仍使用同statement的count；不spread任何驱动或私有字段。
  const items=rows.filter(row=>row.id!==null).map(row=>projectAuditRecord(row,view));
  if(items.length>filter.pageSize||BigInt(items.length)>total)throw new Error('Invalid audit page size');
  const exactJSON=JSON as unknown as {rawJSON(value:string):unknown};
  return{items,total:total<=BigInt(Number.MAX_SAFE_INTEGER)?Number(total):exactJSON.rawJSON(total.toString()),page:filter.page,page_size:filter.pageSize};
}
