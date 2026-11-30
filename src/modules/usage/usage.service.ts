import { createHash } from 'node:crypto';
import { LogExportPolicyFailure,type LogExportOptions } from './usage-export.types.js';
import { BadRequestException, Injectable } from '@nestjs/common';
import { DatabaseService } from '../../infrastructure/database/database.service.js';
import { SecretsService } from '../../common/secrets.service.js';
import { readGoOptions } from '../../infrastructure/settings/go-options.js';
import { id, pagination } from '../../common/input.js';

/** 名字快照事实：manual即使名字为空也属于已知快照，不能关联后改的用户/Key名。 */
const frozenLogName = "l.is_historical OR l.source_username<>'' OR l.manual_adjustment_id IS NOT NULL";
/** 用户/Key显示名表达式由列表、筛选与导出共用，只有旧未存快照行回退当前名。 */
const logUsername = `CASE WHEN ${frozenLogName} THEN l.source_username ELSE COALESCE(u.username,'') END`;
const logTokenName = `CASE WHEN ${frozenLogName} THEN l.source_token_name ELSE COALESCE(k.name,'') END`;
/** manual真实trace是text而非chat UUID；不创建或假关联billing ledger。 */
const logRequestId = "CASE WHEN l.is_historical OR l.manual_adjustment_id IS NOT NULL THEN l.source_request_id ELSE COALESCE(l.request_id::text,'') END";
/** 手工操作日志永不向recipient显示操作者IP；其它日志保留原Go协议IP。 */
const logIp = "CASE WHEN l.manual_adjustment_id IS NOT NULL THEN '' ELSE l.ip END";
/** logFields只选Go公开字段，不把内部journal/ref或计费快照送到列表/导出。 */
const logFields = `l.id,l.user_id,l.created_at,l.type,l.content,l.model_name,l.quota,l.prompt_tokens,l.completion_tokens,l.use_time,l.is_stream,l.channel,l.token_id,l.group_name AS "group",${logIp} AS ip,l.upstream_request_id,l.other,
${logUsername} AS username,${logTokenName} AS token_name,${logRequestId} AS request_id,COALESCE(c.name,'') AS channel_name`;
/** logJoin保留所有历史与软删除名称；已销毁的金融父行不再参与实时名字回退。 */
const logJoin = 'FROM usage_logs l LEFT JOIN users u ON u.id=l.user_id AND u.purged_at IS NULL LEFT JOIN api_keys k ON k.id=l.token_id AND k.purged_at IS NULL LEFT JOIN channels c ON c.id=l.channel';

/**
 * 按Go可见级别投影other，Node24原始JSON数值保留超出JS安全范围的整数。
 * @param value 数据库原始other JSON字符串。
 * @param role 自身投影为1，管理员10，root100。
 * @returns 保留公共字段的JSON；无效JSON只允许root读取原文。
 */
function visibleOther(value: string, role: number): string {
 if (!value) return '';
 try {
  // parser/raw保留原数值词法，不把大整数经过IEEE754往返。
  const parser = JSON.parse as (text: string, reviver: (key: string, value: unknown, context: { source?: string }) => unknown) => Record<string, unknown>;
  const raw = (JSON as unknown as { rawJSON(value: string): unknown }).rawJSON;
  const fields = parser(value, (_key, item, context) => typeof item === 'number' && context.source ? raw(context.source) : item);
  // Go map[string]RawMessage接受JSON null为nil map；原文应和Key日志出口一致保留。
  if (fields === null) return value;
  if (typeof fields !== 'object' || Array.isArray(fields) || !value.trimStart().startsWith('{')) throw new Error('Invalid log metadata');
  // changed避免无改动时重新格式化Go保存的原始字符串。
  let changed = false;
  if (role < 10) {
   for (const key of ['admin_info','root_info','audit_info','channel_id','channel_name','channel_type','reject_reason']) if (Object.hasOwn(fields,key)) { delete fields[key]; changed=true; }
  } else {
   if (Object.hasOwn(fields,'reject_reason')) {
    // adminInfo合并旧拒绝原因，已有作用域值优先；不扩散到公共字段。
    const adminInfo = fields.admin_info && typeof fields.admin_info === 'object' && !Array.isArray(fields.admin_info) ? fields.admin_info as Record<string, unknown> : {};
    if (!Object.hasOwn(adminInfo,'reject_reason')) adminInfo.reject_reason=fields.reject_reason;
    fields.admin_info=adminInfo; delete fields.reject_reason; changed=true;
   }
   if (role < 100 && Object.hasOwn(fields,'root_info')) { delete fields.root_info; changed=true; }
  }
  return changed ? JSON.stringify(fields) : value;
 } catch { return role >= 100 ? value : '{}'; }
}

/**
 * 列表与导出共享Go字段投影，禁止不同出口泄露admin/root元信息。
 * @param row 显式SELECT的日志行，不包含账务快照。
 * @param ownerId 服务器固定本人范围，undefined代表管理员路径。
 * @param role 实际管理员级别，本人仍强制普通用户投影。
 * @param position 本人展示的从1开始位置，不作为真实数据库ID。
 * @returns 数字归一且按身份去敏的Go日志。
 */
function projectLog(row:Record<string,unknown>,ownerId:number|undefined,role:number,position:number):Record<string,unknown>{
 // projected只拷贝logFields选中的公开字段，field逐个归一安全账务数字。
 const projected:Record<string,unknown>={...row};
 for(const field of ['id','user_id','created_at','type','quota','prompt_tokens','completion_tokens','use_time','channel','token_id'])projected[field]=Number(row[field]??0);
 if(ownerId!==undefined){projected.id=position;projected.channel_name='';}
 if(!projected.request_id)delete projected.request_id;if(!projected.upstream_request_id)delete projected.upstream_request_id;
 projected.other=visibleOther(String(row.other??''),ownerId!==undefined?1:role);return projected;
}

/** 用户日志和仪表盘使用Go历史快照加Nest新流水，历史聚合不重复从日志生成。 */
@Injectable()
export class UsageService {
 /** @param database 独立账务库。 @param secrets 解密服务端日志设置，不向响应输出。 */
 constructor(private readonly database: DatabaseService, private readonly secrets: SecretsService) {}

 /**
  * 构造参数化日志筛选；自身忽略管理员专用username/channel，显式百分号才做模糊查询。
  * @param query HTTP筛选参数。
  * @param ownerId 固定本人ID，管理员全局省略。
  * @param time true包含日期和type；false用于实时RPM/TPM独立窗口。
  * @returns 固定列SQL与绑定参数。
  */
 private filter(query: Record<string,string>, ownerId?: number, time=true) {
  // clauses/values分别保存固定SQL表达式和外部参数，列名不接受外部输入。
  const clauses: string[]=[]; const values: unknown[]=[];
  /** @param column 固定受控列。 @param value 绑定值。 @param operator 固定比较操作。 @returns 无返回；追加本次条件。 */
  const add=(column:string,value:unknown,operator='=')=>{values.push(value);clauses.push(`${column}${operator}$${values.length}`);};
  /** @param column 固定文本表达式。 @param value 外部模型/用户名。 @returns 无返回；Go兼容精确/显式模糊筛选。 */
  const text=(column:string,value?:string)=>{
   if (!value) return;
   if (!value.includes('%')) { add(column,value); return; }
   if (value.includes('%%') || value.split('%').length>3 || Buffer.byteLength(value.replaceAll('%',''))<2) throw new BadRequestException('Invalid wildcard search pattern');
   values.push(value.replaceAll('!','!!').replaceAll('_','!_')); clauses.push(`${column} LIKE $${values.length} ESCAPE '!'`);
  };
  if(ownerId!==undefined) add('l.user_id',ownerId);
  text('l.model_name',query.model_name);
  if(ownerId===undefined) { text(logUsername,query.username); if(query.channel&&query.channel!=='0')add('l.channel',id(query.channel)); }
  if(query.token_name)add(logTokenName,query.token_name);
  if(query.group)add('l.group_name',query.group);
  if(time) {
   if(query.request_id)add(logRequestId,query.request_id);
   if(query.upstream_request_id)add('l.upstream_request_id',query.upstream_request_id);
   if(query.type&&query.type!=='0')add('l.type',id(query.type));
   for(const [field,operator] of [['start_timestamp','>='],['end_timestamp','<=']] as const)if(query[field]&&query[field]!=='0')add('l.created_at',id(query[field]),operator);
  }
  return {where:clauses.length?clauses.join(' AND '):'true',values};
 }

 /**
  * 按配置限制本人查询范围，管理员日志不受此限制；仪表盘本人均受限制。
  * @param query 原始查询，不原地修改。
  * @returns 缺省start补最长窗口，显式超范围拒绝。
  */
 async bounded(query:Record<string,string>) {
  // options/days仅服务端解密配置，默认365天与Go一致。
  const options=await readGoOptions(this.database,this.secrets);
  const configured=Number(options['log_setting.max_range_days']??365);
  const days=Number.isSafeInteger(configured)&&configured>=1?configured:365;
  const end=Math.min(Math.floor(Date.now()/1000),Number(query.end_timestamp)||Infinity);
  const start=Number(query.start_timestamp)||0;
  if(start&&end-start>days*86400)throw new BadRequestException(`The time range cannot exceed ${days} days`);
  return {...query,start_timestamp:String(start||Math.max(1,end-days*86400))};
 }

 /** @param query 分页筛选。 @param ownerId 本人ID，管理员省略。 @param role 管理员展示级别，默认root；本人始终按用户投影。 @returns 仅Go协议字段的分页日志。 */
 async logs(query:Record<string,string>,ownerId?:number,role=100) {
  // filter/page共享查询范围；两条查询均不因历史资源删除而丢失记录。
  const filter=this.filter(query,ownerId); const page=pagination(query);
  const count=await this.database.query(`SELECT count(*) AS total ${logJoin} WHERE ${filter.where}`,filter.values);
  const records=await this.database.query(`SELECT ${logFields} ${logJoin} WHERE ${filter.where} ORDER BY ${ownerId===undefined?'l.created_at DESC,':''}l.id DESC LIMIT $${filter.values.length+1} OFFSET $${filter.values.length+2}`,[...filter.values,page.page_size,page.offset]);
  return {...page,offset:undefined,total:Number(count.rows[0]!.total),items:records.rows.map((row,index)=>projectLog(row,ownerId,role,page.offset+index+1))};
 }

 /**
  * 以只读快照逐行读取Go兼容日志，不能因分页参数截断或把全结果放内存。
  * @param input 已认证控制器固定的actor/可见范围、筛选、取消和背压出口。
  * @returns 完整写出的行数；取消或SQL失败抛出，调用方不得发送假成功末行。
  * @throws 原Go开关/日期/互斥业务失败为LogExportPolicyFailure，非法筛选400；DB错误交安全出口去敏。
  */
 async exportLogs(input:LogExportOptions):Promise<number>{
  // options取当前Go开关，days是服务器配置最长天数；输入query只接受字符串。
  if(Object.values(input.query).some(value=>typeof value!=='string'))throw new BadRequestException('Invalid log filter');
  const options=await readGoOptions(this.database,this.secrets),configured=Number(options['log_setting.max_range_days']??365),days=Number.isSafeInteger(configured)&&configured>=1?configured:365;
  if(input.ownerId!==undefined&&input.role<10&&options['log_setting.user_export_enabled']==='false')throw new LogExportPolicyFailure('Log export is disabled');
  // end按Go只在计算最大窗口时钳到现在，真实筛选仍保留原end；缺省start补整个窗口。
  const end=Math.min(Math.floor(Date.now()/1000),Number(input.query.end_timestamp)||Infinity),start=Number(input.query.start_timestamp)||0;
  if(start&&end-start>days*86400)throw new LogExportPolicyFailure('The time range cannot exceed {{days}} days',{days});
  const query={...input.query,start_timestamp:String(start||Math.max(1,end-days*86400))},filter=this.filter(query,input.ownerId);
  // lockId使用域隔离的64位带符号摘要，不把64位用户ID截为pg int32；相同用户跨进程一致。
  const lockId=createHash('sha256').update(`newapi:log-export:${input.actorId}`).digest().readBigInt64BE(0).toString();
  return this.database.transaction(async client=>{
   await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
   const acquired=(await client.query('SELECT pg_try_advisory_xact_lock($1::bigint) AS acquired',[lockId])).rows[0]?.acquired;
   if(acquired!==true)throw new LogExportPolicyFailure('Another log export is running. Try again after it finishes.');
   // 10000毫秒只限制每条数据库语句；客户端取消后最多等待当前有界SQL，不重试或读下一行。
   await client.query('SET LOCAL statement_timeout = 10000');input.signal.throwIfAborted();
   await client.query(`DECLARE usage_export NO SCROLL CURSOR FOR SELECT ${logFields} ${logJoin} WHERE ${filter.where} ORDER BY ${input.ownerId===undefined?'l.created_at DESC,':''}l.id DESC`,filter.values);
   input.signal.throwIfAborted();input.onStart();let count=0;
   while(true){
    input.signal.throwIfAborted();
    // row每次只取一条，避免历史other/content较大时批量加载耗尽内存。
    const row=(await client.query('FETCH FORWARD 1 FROM usage_export')).rows[0];if(!row)break;
    input.signal.throwIfAborted();await input.write(projectLog(row,input.ownerId,input.role,count+1));count++;
   }
   input.signal.throwIfAborted();await client.query('CLOSE usage_export');return count;
  });
 }

 /** @param query 费用筛选，type与请求ID不改变Go消耗统计定义。 @param ownerId 本人固定身份。 @returns 消耗总额与独立最近60秒RPM/TPM。 */
 async stats(query:Record<string,string>,ownerId?:number) {
  // spending只统计type2消耗；live不受历史日期和type输入影响。
  const spending=this.filter({...query,type:'2',request_id:'',upstream_request_id:''},ownerId);
  const live=this.filter(query,ownerId,false);
  const amount=await this.database.query(`SELECT COALESCE(sum(l.quota),0) AS quota ${logJoin} WHERE ${spending.where}`,spending.values);
  const rate=await this.database.query(`SELECT count(*) AS rpm,COALESCE(sum(l.prompt_tokens+l.completion_tokens),0) AS tpm ${logJoin} WHERE l.type=2 AND l.created_at>=extract(epoch FROM now())-60 AND ${live.where}`,live.values);
  return {quota:Number(amount.rows[0]!.quota),rpm:Number(rate.rows[0]!.rpm),tpm:Number(rate.rows[0]!.tpm)};
 }

 /**
  * 合并原Go quota_data与仅新Nest成功日志，避免把历史日志再次计费统计。
  * @param query 仪表盘小时窗口；用户名仅管理员可筛选。
  * @param ownerId 本人固定ID。
  * @param flow true按调用流向聚合，false按小时。
  * @param users true为管理员按用户名小时图。
  * @param role 管理员流向可见级别，默认root；本人始终隐藏渠道/主机/用户维度。
  * @returns Go QuotaData或FlowQuotaData数组，空库返回空数组。
  */
 async data(query:Record<string,string>,ownerId:number|undefined,flow:boolean,users=false,role=100) {
  // filters/values只作用于合并后的真实维度；时序使用小时桶而非原请求秒时间。
  const filters:string[]=[];const values:unknown[]=[];
  /** @param column 固定字段。 @param value 绑定值。 @param op 固定比较符。 @returns 无返回；加入外层筛选。 */
  const add=(column:string,value:unknown,op='=')=>{values.push(value);filters.push(`${column}${op}$${values.length}`);};
  if(ownerId!==undefined)add('q.user_id',ownerId);else if(query.username)add('q.username',query.username);
  for(const [field,op] of [['start_timestamp','>='],['end_timestamp','<=']] as const)if(query[field]&&query[field]!=='0')add('q.created_at',id(query[field]),op);
  if(flow)filters.push("q.use_group<>''");
  // dimensions完全由服务端路径和角色决定，自身查询从SQL层就不暴露渠道/主机维度。
  const dimensions=flow?(ownerId!==undefined?'q.token_id,q.use_group,q.model_name':role>=100?'q.user_id,q.username,q.node_name,q.token_id,q.use_group,q.model_name,q.channel_id':'q.user_id,q.username,q.use_group,q.model_name,q.channel_id'):(users?'q.username,q.created_at':ownerId!==undefined||query.username?'q.user_id,q.username,q.model_name,q.created_at':'q.model_name,q.created_at');
  const rows=await this.database.query(`WITH q AS (
   SELECT user_id,username,model_name,created_at,use_group,token_id,channel_id,node_name,token_used,count,quota,cache_read_tokens,cache_creation_tokens FROM go_quota_data
   UNION ALL
   SELECT l.user_id,CASE WHEN l.source_username<>'' THEN l.source_username ELSE COALESCE(u.username,'') END,l.model_name,l.created_at-l.created_at%3600,l.group_name,COALESCE(l.token_id,0),l.channel,$${values.length+1}::text,l.prompt_tokens+l.completion_tokens,1,l.quota,
   COALESCE((b.usage->>'cache_read_input_tokens')::bigint,(b.usage->'prompt_tokens_details'->>'cached_tokens')::bigint,0),COALESCE((b.usage->>'cache_creation_input_tokens')::bigint,(b.usage->'prompt_tokens_details'->>'cache_creation_tokens')::bigint,(b.usage->'prompt_tokens_details'->>'cache_write_tokens')::bigint,0)
   FROM usage_logs l LEFT JOIN users u ON u.id=l.user_id AND u.purged_at IS NULL LEFT JOIN billing_ledger b USING(request_id) WHERE NOT l.is_historical AND l.type=2
  ) SELECT ${dimensions},sum(q.token_used) AS token_used,sum(q.count) AS count,sum(q.quota) AS quota${flow?'':',sum(q.cache_read_tokens) AS cache_read_tokens,sum(q.cache_creation_tokens) AS cache_creation_tokens'} FROM q WHERE ${filters.join(' AND ')||'true'} GROUP BY ${dimensions} ORDER BY ${flow?'sum(q.quota) DESC': 'q.created_at ASC'}`,[...values,process.env.NODE_NAME??'']);
  // tokenNames/channelNames只解析本次涉及ID，已删除渠道保留Go的channel-ID标签。
  const tokenIds=flow&& (ownerId!==undefined||role>=100)?[...new Set(rows.rows.map(row=>Number(row.token_id)).filter(Boolean))]:[];
  const channelIds=flow&&ownerId===undefined?[...new Set(rows.rows.map(row=>Number(row.channel_id)).filter(Boolean))]:[];
  const tokenNames=new Map((tokenIds.length?(await this.database.query('SELECT id,name FROM api_keys WHERE id=ANY($1::bigint[]) AND deleted_at IS NULL',[tokenIds])).rows:[]).map(row=>[Number(row.id),String(row.name)]));
  const channelNames=new Map((channelIds.length?(await this.database.query('SELECT id,name FROM channels WHERE id=ANY($1::bigint[])',[channelIds])).rows:[]).map(row=>[Number(row.id),String(row.name)]));
  return rows.rows.map(row=>{
   // projected补齐Go无omitempty的QuotaData字段；Flow只包含当前角色选中的非空维度。
   const projected:Record<string,unknown>=flow?{...row}:{id:0,user_id:0,username:'',model_name:'',created_at:0,use_group:'',token_id:0,channel_id:0,node_name:'',...row};
   for(const field of ['id','user_id','created_at','token_id','channel_id','token_used','count','quota','cache_read_tokens','cache_creation_tokens'])if(Object.hasOwn(projected,field))projected[field]=Number(projected[field]??0);
   if(flow){if(projected.token_id&&tokenNames.has(Number(projected.token_id)))projected.token_name=tokenNames.get(Number(projected.token_id));if(projected.channel_id)projected.channel_name=channelNames.get(Number(projected.channel_id))??`channel-${projected.channel_id}`;for(const field of ['user_id','username','node_name','token_id','channel_id'])if(!projected[field])delete projected[field];}
   return projected;
  });
 }

 /** @returns root可见待对账记录；不自动扣退、不含凭证或模型输入输出。 */
 async pending() {
  // records保留未知账务与崩溃预留，按最早创建排序供人工核对。
  const records=await this.database.query("SELECT request_id,user_id,key_id,channel_id,model_name,state,reserved,created_at FROM billing_ledger WHERE state IN ('reserved','pending') ORDER BY created_at LIMIT 100");
  return records.rows.map(row=>({...row,user_id:Number(row.user_id),key_id:row.key_id===null?null:Number(row.key_id),channel_id:Number(row.channel_id),reserved:Number(row.reserved)}));
 }
}
