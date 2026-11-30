import {decodeGoAuditOther,goAuditText} from './audit-json.js';

/** 固定Go审计过滤器的公开业务错误；HTTP宿主转为200 false，绝不附原始外部值。 */
export class AuditFilterError extends Error {}

/** 真实审计查询的服务器过滤快照；self身份由认证宿主传入，不消费query.user_id。 */
export interface AuditFilter {
  /** 一基页码，来自Go p，最大100000000。 */ page:number;
  /** page_size/ps/size优先级，默认10且上限100。 */ pageSize:number;
  /** 安全整数偏移，用作参数化LIMIT/OFFSET。 */ offset:number;
  /** self的真实owner，global为null。 */ userId:number|null;
  /** global精确用户名；self固定空串。 */ username:string;
  /** 空串或Go四种类别。 */ category:string;
  /** 只允许空串或64位小写十六进制。 */ tokenRef:string;
  /** 排除该代PAT的不可逆指纹，语法同tokenRef。 */ excludeTokenRef:string;
  /** 精确请求标识，不参与SQL拼接。 */ requestId:string;
  /** 正Unix秒的int64十进制文本，省略表示不筛选。 */ startTimestamp?:string;
  /** 正Unix秒的包含式上界，省略表示不筛选。 */ endTimestamp?:string;
  /** true/false筛选；undefined不筛选。 */ success?:boolean;
}
/** metadata投影与actor-role过滤分开：Root self仍需self元数据可见性。 */
export type AuditVisibility='root'|'admin'|'self';
/** Go在64位服务器使用的有符号整数范围；原始JSON整数不先转换为浮点。 */
const MIN_INT64=-(1n<<63n),MAX_INT64=(1n<<63n)-1n,MAX_SAFE=BigInt(Number.MAX_SAFE_INTEGER);
/** Go合法审计类别；空值由调用方单独作为无过滤处理。 */
const categories=new Set(['login','security','operation','access_token']);
/** Node24的原始JSON数值API，只在已验证JSON词法处使用。 */
const rawJSON=JSON as unknown as {rawJSON(value:string):unknown;isRawJSON(value:unknown):boolean};

/** @param query 原HTTP单值/多值查询对象。 @param name 固定Go参数名。 @returns URLValues.Get语义的第一文本值，缺失为空串。 */
function first(query:Readonly<Record<string,unknown>>,name:string):string{
  // value只读取外部自有参数；重复参数按Gin Query第一项，不拼接数组。
  const value=query[name];return typeof value==='string'?value:Array.isArray(value)&&typeof value[0]==='string'?value[0]:'';
}
/**
 * 保留Go ParseInt/Atoi返回值与错误的区别，兼容分支会使用溢出时的饱和值。
 * @param value HTTP单值文本，仅允许十进制ASCII与可选正负号。
 * @returns valid=false时syntax为0、range为对应int64端点；不先转浮点或分配超大BigInt。
 */
function atoiResult(value:string):{value:bigint;valid:boolean}{
  // negative/index分别表示符号与首位数字；Go先解析uint64，再应用有符号边界。
  const negative=value[0]==='-';let index=value[0]==='-'||value[0]==='+'?1:0;
  if(index===value.length)return{value:0n,valid:false};
  let parsed=0n;const unsignedMax=(1n<<64n)-1n;
  for(;index<value.length;index++){
    const digit=value.charCodeAt(index)-48;
    if(digit<0||digit>9)return{value:0n,valid:false};
    parsed=parsed*10n+BigInt(digit);
    // uint64先溢出便立即返回range，即使后面还有无效字符，也不变成syntax零值。
    if(parsed>unsignedMax)return{value:negative?MIN_INT64:MAX_INT64,valid:false};
  }
  const signed=negative?-parsed:parsed;
  return signed<MIN_INT64?{value:MIN_INT64,valid:false}:signed>MAX_INT64?{value:MAX_INT64,valid:false}:{value:signed,valid:true};
}
/** @param value Go ParseInt文本。 @returns 成功int64；错误/溢出为undefined，时间过滤不得使用饱和兼容。 */
function atoi(value:string):bigint|undefined{const parsed=atoiResult(value);return parsed.valid?parsed.value:undefined;}
/** @param query 原查询对象。 @param selfUserId 已认证self ID；null表示global。 @returns 独立标量过滤快照。 @throws AuditFilterError Go公开参数错误；非法服务器身份抛内部错误。 */
export function parseAuditFilter(query:Readonly<Record<string,unknown>>,selfUserId:number|null):AuditFilter{
  if(selfUserId!==null&&(!Number.isSafeInteger(selfUserId)||selfUserId<1))throw new Error('Invalid audit view identity');
  // rawPage/rawSize沿Go默认与兼容优先级；负值不被无声换成另一别名。
  const pageInput=atoiResult(first(query,'p')),sizeInput=atoiResult(first(query,'page_size'));
  let rawPage=pageInput.valid?pageInput.value:0n,rawSize=sizeInput.valid?sizeInput.value:0n;
  if(rawPage<1n)rawPage=pageInput.value||1n;
  if(rawSize===0n)rawSize=atoiResult(first(query,'ps')).value||atoiResult(first(query,'size')).value||10n;
  if(rawPage<1n||rawPage>100000000n||rawSize<1n)throw new AuditFilterError('Invalid audit pagination');
  // page/pageSize已由来源有界范围证明能精确转换；offset最大约1e10。
  const page=Number(rawPage),pageSize=Number(rawSize>100n?100n:rawSize),offset=(page-1)*pageSize;
  const category=first(query,'category'),tokenRef=first(query,'token_ref'),excludeTokenRef=first(query,'exclude_token_ref');
  if(category&&!categories.has(category)||[tokenRef,excludeTokenRef].some(value=>value!==''&&!/^[a-f0-9]{64}$/u.test(value)))throw new AuditFilterError('Invalid audit filters');
  /** @param name 来源时间筛选名。 @returns 非负int64，0为不筛选；无效值不回显。 */
  const timestamp=(name:string):bigint=>{const value=first(query,name);if(value==='')return 0n;const parsed=atoi(value);if(parsed===undefined||parsed<0n)throw new AuditFilterError('Invalid audit time range');return parsed;};
  const start=timestamp('start_timestamp'),end=timestamp('end_timestamp'),result=first(query,'success');
  if(end>0n&&end<start)throw new AuditFilterError('Invalid audit time range');
  if(result!==''&&result!=='true'&&result!=='false')throw new AuditFilterError('Invalid audit result');
  return{page,pageSize,offset,userId:selfUserId,username:selfUserId===null?first(query,'username'):'',category,tokenRef,excludeTokenRef,requestId:first(query,'request_id'),...(start>0n?{startTimestamp:start.toString()}:{}),...(end>0n?{endTimestamp:end.toString()}:{}),...(result!==''?{success:result==='true'}:{})};
}

/** @returns 不含输入/字段值的固定内部读取错误。 */
function invalidMetadata():Error{return new Error('Invalid stored audit metadata');}
/** @param value Go string字段的解码值。 @returns 缺省/null零值；其它非文本拒绝。 */
function metadataText(value:unknown):string{if(value==null)return'';if(typeof value!=='string')throw invalidMetadata();return goAuditText(value);}
/** @param value Go bool字段。 @returns 缺省/null=false；非bool不得JS真值强转。 */
function metadataBoolean(value:unknown):boolean{if(value==null)return false;if(typeof value!=='boolean')throw invalidMetadata();return value;}
/** @param text JSON整数词法。 @returns Go int64，拒绝小数/指数/溢出。 */
function exactInteger(text:string):bigint{
  if(!/^-?(?:0|[1-9]\d*)$/u.test(text))throw invalidMetadata();
  const parsed=BigInt(text);if(parsed<MIN_INT64||parsed>MAX_INT64)throw invalidMetadata();return parsed;
}
/** @param value Go已知struct int字段；字符串不被当数字。 @returns 类型正确的有符号int64。 */
function metadataInteger(value:unknown):bigint{
  if(value==null)return 0n;
  if(rawJSON.isRawJSON(value))return exactInteger((value as {rawJSON:string}).rawJSON);
  if(typeof value==='number'&&Number.isSafeInteger(value))return exactInteger(String(value));
  throw invalidMetadata();
}
/** @param value 参数化PG整数，不通过Number舍入。 @returns 有符号int64，坏类型抛固定内部错误。 */
function databaseInteger(value:unknown):bigint{
  if(value==null)return 0n;
  if(typeof value==='string')return exactInteger(value);
  if(typeof value==='bigint')return exactInteger(value.toString());
  return metadataInteger(value);
}
/** @param value 已验证整数。 @returns 小整数供普通DTO使用，大整数由Node24保持原数字JSON类型。 */
function encodedInteger(value:bigint):unknown{return value>=-MAX_SAFE&&value<=MAX_SAFE?Number(value):rawJSON.rawJSON(value.toString());}
/**
 * 按Go AuditOther struct解码并投影；未知struct字段丢弃，已知map保留RawMessage数字。
 * @param source 数据库other::text；null表示SQL NULL或JSON null的零struct。
 * @param visibility 根/管理/本人投影，不能由HTTP query控制。
 * @returns 仅Go已知字段的object，可直接由JSON.stringify保持大整数；不回显坏原文。
 * @throws 格式、已知字段类型、数值溢出或Node无lossless支持时固定内部错误。
 */
export function projectAuditOther(source:string|null,visibility:AuditVisibility):Record<string,unknown>{
  if(!['root','admin','self'].includes(visibility))throw invalidMetadata();
  try{
    if(typeof rawJSON.rawJSON!=='function'||typeof rawJSON.isRawJSON!=='function')throw invalidMetadata();
    // 全部已知字段先按Go顺序解码/校验，之后才剥离；坏早期重复值不能被后项隐藏。
    const output=decodeGoAuditOther(source);
    if(visibility!=='root')delete output.root_info;
    if(visibility==='self'){delete output.admin_info;delete output.audit_info;}
    return output;
  }catch{throw invalidMetadata();}
}

/**
 * 显式Go AuditLog字段投影，事件冻结角色决定可见性，不关联当前用户角色。
 * @param row SELECT白名单及other::text AS other_json，不接受whole entity spread。
 * @param view 真实viewer角色与服务器self owner；Root self仍剥离特权metadata。
 * @returns Go全部19字段；大整数仍是JSON number，未知内部列不输出。
 * @throws SQL可见性/owner合同违背或坏存储类型时拒绝整页，不发布假count/部分数据。
 */
export function projectAuditRecord(row:Readonly<Record<string,unknown>>,view:Readonly<{viewerRole:number;selfUserId:number|null}>):Record<string,unknown>{
  // actorRole/owner来自不可变事件行；role来自真实当前viewer而非日志owner或query。
  const actorRole=databaseInteger(row.actor_role),owner=databaseInteger(row.user_id),role=view.viewerRole;
  if(!Number.isSafeInteger(role)||role<1||role<100&&actorRole!==1n&&actorRole!==10n||role<10&&view.selfUserId===null||view.selfUserId!==null&&(!Number.isSafeInteger(view.selfUserId)||view.selfUserId<1||owner!==BigInt(view.selfUserId)))throw new Error('Audit visibility check failed');
  if(!Object.hasOwn(row,'other_json')||row.other_json!==null&&typeof row.other_json!=='string')throw new Error('Invalid audit storage projection');
  const visibility:AuditVisibility=view.selfUserId!==null?'self':role>=100?'root':'admin';
  return{id:encodedInteger(databaseInteger(row.id)),event_id:metadataText(row.event_id),user_id:encodedInteger(owner),username:metadataText(row.username),actor_role:encodedInteger(actorRole),created_at:encodedInteger(databaseInteger(row.created_at)),category:metadataText(row.category),action:metadataText(row.action),token_ref:metadataText(row.token_ref),auth_method:metadataText(row.auth_method),ip:metadataText(row.ip),user_agent:metadataText(row.user_agent),method:metadataText(row.method),route:metadataText(row.route),status:encodedInteger(databaseInteger(row.status)),success:metadataBoolean(row.success),request_id:metadataText(row.request_id),content:metadataText(row.content),other:projectAuditOther(row.other_json as string|null,visibility)};
}
