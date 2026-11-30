/** @param value Go原始other文本。 @returns 强制普通投影，保留未修改原始JSON及不安全整数词法；损坏JSON为{}。 */
export function userLogOther(value:string):string{
 if(!value)return'';
 // map目标只接受JSON object或null；先检查顶层，避免rawJSON把根数字伪装成对象。
 if(value.trim()==='null')return value;
 if(!value.trimStart().startsWith('{'))return'{}';
 try{
  // rawJSON保留整数词法，不允许解析→浮点→重新序列化损坏原Go日志。
  const raw=(JSON as unknown as{rawJSON(value:string):unknown}).rawJSON;
  const parse=JSON.parse as(text:string,reviver:(key:string,value:unknown,context:{source?:string})=>unknown)=>Record<string,unknown>;
  const fields=parse(value,(_key,item,context)=>typeof item==='number'&&context.source?raw(context.source):item);
  // Go Unmarshal到map时JSON null是合法nil map，不同于数字/数组等错误目标形状。
  if(fields===null)return value;
  if(!fields||typeof fields!=='object'||Array.isArray(fields))return'{}';
  let changed=false;
  for(const key of ['admin_info','root_info','audit_info','channel_id','channel_name','channel_type','reject_reason'])if(Object.hasOwn(fields,key)){delete fields[key];changed=true;}
  return changed?JSON.stringify(fields):value;
 }catch{return'{}';}
}

/** @param value PG整数或数值。 @returns 安全整数；数据损坏时拒绝而非舍入。 */
export function safeNumber(value:unknown):number{
 const number=Number(value);if(!Number.isSafeInteger(number))throw new Error('Invalid stored usage integer');return number;
}

/** @param row 显式SELECT的Go公开日志列。 @param position 从1开始的展示序号。 @returns 专门字段投影，不spread任何数据库行或管理身份。 */
export function tokenLog(row:Record<string,unknown>,position:number):Record<string,unknown>{
 const projected:Record<string,unknown>={id:position,user_id:safeNumber(row.user_id),created_at:safeNumber(row.created_at),type:safeNumber(row.type),content:String(row.content??''),username:String(row.username??''),token_name:String(row.token_name??''),model_name:String(row.model_name??''),quota:safeNumber(row.quota),prompt_tokens:safeNumber(row.prompt_tokens),completion_tokens:safeNumber(row.completion_tokens),use_time:Number(row.use_time),is_stream:Boolean(row.is_stream),channel:safeNumber(row.channel),channel_name:'',token_id:safeNumber(row.token_id??0),group:String(row.group_name??''),ip:String(row.ip??''),other:userLogOther(String(row.other??''))};
 if(row.request_id)projected.request_id=String(row.request_id);if(row.upstream_request_id)projected.upstream_request_id=String(row.upstream_request_id);return projected;
}
