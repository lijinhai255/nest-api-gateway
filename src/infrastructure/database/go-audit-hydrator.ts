import {createHash} from 'node:crypto';
import {DatabaseService} from './database.service.js';
import type {SqlTransaction} from './database.types.js';
import {SecretsService} from '../../common/secrets.service.js';
import {projectAuditOther} from '../../modules/audit-storage/audit.protocol.js';

/** 固定Go公开列顺序，不能由来源键控制SQL标识符；最后追加两个私有provenance列。 */
const fields=['id','event_id','user_id','username','actor_role','created_at','category','action','token_ref','auth_method','ip','user_agent','method','route','status','success','request_id','content','other'] as const;
/** PostgreSQL/Go int64范围，原JSON数字不能先转Number。 */
const minInt64=-(1n<<63n),maxInt64=(1n<<63n)-1n;
/** Node24原数字JSON支持，仅对已经认证的受保护快照使用。 */
const losslessJSON=JSON as unknown as {rawJSON(value:string):unknown;isRawJSON(value:unknown):boolean;parse(source:string,reviver:(key:string,value:unknown,context:{source?:string})=>unknown):unknown};
/** 已冻结来源审计，仅在控制面内存使用，不返回原行。 */
interface PreparedAudit {
 /** 完整来源JSON的原import指纹。 */ fingerprint:string;
 /** 来源所有表的行数，核对go_imports收据。 */ counts:Record<string,number>;
 /** 按ordinal固定的原JSON行文本，与认证密文逐字核对。 */ archived:string[];
 /** 原行数组的确定性摘要，收据重试不得重写。 */ digest:string;
 /** 映射后的19列绑定参数，数字是十进制文本。 */ rows:unknown[][];
}
/** @returns 不带原数据/密文/SQL的受控错误。 */
function invalid():never{throw new Error('Go audit source verification failed');}
/** @param value 私有快照内JSON。 @param depth 有界嵌套。 @returns 确认未先丢失整数精度；不接HTTP输入。 */
function exactJSON(value:unknown,depth=0):void{
 if(depth>100)invalid();
 if(value===null||typeof value==='string'||typeof value==='boolean')return;
 if(typeof value==='number'){if(!Number.isFinite(value)||Number.isInteger(value)&&!Number.isSafeInteger(value))invalid();return;}
 if(losslessJSON.isRawJSON(value))return;
 if(!value||typeof value!=='object')invalid();
 if(Array.isArray(value)){for(const item of value)exactJSON(item,depth+1);return;}
 if(![Object.prototype,null].includes(Object.getPrototypeOf(value)))invalid();
 for(const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))){if(!Object.hasOwn(descriptor,'value'))invalid();if(descriptor.enumerable)exactJSON(descriptor.value,depth+1);}
}
/** @param value 已知int64来源值。 @returns 精确十进制文本，不用浮点。 */
function integer(value:unknown):string{
 // raw保持JSON原数字词法；兼容来源SQL导出器直接返回十进制字符串。
 const raw=losslessJSON.isRawJSON(value)?(value as {rawJSON:string}).rawJSON:typeof value==='number'&&Number.isSafeInteger(value)?String(value):typeof value==='string'?value:'';
 if(!/^-?(?:0|[1-9]\d*)$/u.test(raw))return invalid();const parsed=BigInt(raw);if(parsed<minInt64||parsed>maxInt64)return invalid();return parsed.toString();
}
/** @param value 固定来源文本。 @returns 原文本，不归一化trim/null或覆盖用户名。 */
function text(value:unknown):string{if(typeof value!=='string')return invalid();return value;}
/** @param input 与首次导入完全相同的受保护完整来源对象。 @returns 在首次await前冻结的来源、字段与摘要。 */
function prepare(input:unknown):PreparedAudit{
 exactJSON(input);if(!input||typeof input!=='object'||Array.isArray(input))return invalid();
 // encoded复用最初import的JSON.stringify指纹合同；plain带raw数字供明确int64映射使用。
 const encoded=JSON.stringify(input),plain=losslessJSON.parse(encoded,(_key,value,context)=>typeof value==='number'?losslessJSON.rawJSON(context.source!):value) as Record<string,unknown>;
 const source=input as Record<string,unknown>,counts:Record<string,number>={};
 for(const [table,rows]of Object.entries(source)){if(!Array.isArray(rows))invalid();counts[table]=rows.length;}
 if(!Array.isArray(source.audit_logs)||!Array.isArray(plain.audit_logs))return invalid();
 const archived=source.audit_logs.map(row=>JSON.stringify(row)),rows=plain.audit_logs.map(value=>{
  if(!value||typeof value!=='object'||Array.isArray(value))return invalid();const row=value as Record<string,unknown>;
  if(fields.some(field=>!Object.hasOwn(row,field)))return invalid();
  const mapped=fields.map(field=>{
   if(['id','user_id','created_at','actor_role','status'].includes(field)){
    const parsed=integer(row[field]);if(field==='id'&&BigInt(parsed)<1n||field==='user_id'&&BigInt(parsed)<0n||['actor_role','status'].includes(field)&&(BigInt(parsed)<-2147483648n||BigInt(parsed)>2147483647n))return invalid();return parsed;
   }
   if(field==='success'){if(typeof row[field]!=='boolean')return invalid();return row[field];}
   if(field==='other'){
    const metadata=typeof row.other==='string'?row.other:JSON.stringify(row.other);
    if(typeof metadata!=='string')return invalid();projectAuditOther(metadata,'root');return metadata;
   }
   return text(row[field]);
  });return mapped;
 });
 return{fingerprint:createHash('sha256').update(encoded).digest('hex'),counts,archived,digest:createHash('sha256').update(JSON.stringify(archived)).digest('hex'),rows};
}

/** 仅控制面选择性激活历史审计；不连接Go、不重导用户/余额/凭证，不提供HTTP路由。 */
export class GoAuditHydrator {
 /** @param database 明确选择的Nest独立库。 @param secrets 原来源归档使用的部署密钥。 */
 constructor(private readonly database:DatabaseService,private readonly secrets:SecretsService){}
 /** @param client 当前受控事务。 @param prepared 同步冻结来源。 @returns 原完整快照收据与加密归档逐ordinal完全匹配。 */
 private async authenticate(client:SqlTransaction,prepared:PreparedAudit):Promise<void>{
  const imports=(await client.query('SELECT fingerprint,source_counts FROM go_imports')).rows;
  if(imports.length!==1||imports[0].fingerprint!==prepared.fingerprint)return invalid();
  const counts=imports[0].source_counts as Record<string,unknown>;
  if(!counts||Object.keys(counts).length!==Object.keys(prepared.counts).length||Object.entries(prepared.counts).some(([table,count])=>counts[table]!==count))return invalid();
  const rows=(await client.query("SELECT ordinal,row_ciphertext FROM go_source_rows WHERE source_table='audit_logs' ORDER BY ordinal")).rows;
  if(rows.length!==prepared.archived.length)return invalid();
  for(let ordinal=0;ordinal<rows.length;ordinal++){
   const ciphertext=rows[ordinal].row_ciphertext;
   if(rows[ordinal].ordinal!==ordinal||typeof ciphertext!=='string'||!/^v1:[a-f0-9]{24}:[a-f0-9]{32}:(?:[a-f0-9]{2})+$/u.test(ciphertext)||this.secrets.decrypt(ciphertext)!==prepared.archived[ordinal])invalid();
  }
 }
 /** @param client 当前受控事务。 @param prepared 已认证来源。 @returns 不可变收据与每个激活行完全相同；Nest新事件不受影响。 */
 private async verifyRows(client:SqlTransaction,prepared:PreparedAudit):Promise<void>{
  const receipt=(await client.query('SELECT source_count,source_digest FROM go_audit_import_receipts WHERE fingerprint=$1',[prepared.fingerprint])).rows[0];
  if(!receipt||receipt.source_count!==String(prepared.rows.length)||receipt.source_digest!==prepared.digest)return invalid();
  const selected=fields.map(field=>field==='other'?'other::text AS other':field).join(','),rows=(await client.query(`SELECT ${selected},source_ordinal FROM audit_logs WHERE source_fingerprint=$1 ORDER BY source_ordinal`,[prepared.fingerprint])).rows;
  if(rows.length!==prepared.rows.length)return invalid();
  for(let ordinal=0;ordinal<rows.length;ordinal++){
   if(rows[ordinal].source_ordinal!==ordinal)return invalid();
   for(let index=0;index<fields.length;index++){
    const field=fields[index],expected=prepared.rows[ordinal][index],actual=rows[ordinal][field];
    if(['actor_role','status'].includes(field)?String(actual)!==expected:actual!==expected)return invalid();
   }
  }
 }
 /** @param client 已持原import锁的同池事务。 @param prepared 冻结来源。 @returns 激活或只验证重试结果，无历史覆盖。 */
 private async activate(client:SqlTransaction,prepared:PreparedAudit){
  await this.authenticate(client,prepared);
  const receipt=(await client.query('SELECT fingerprint FROM go_audit_import_receipts WHERE fingerprint=$1',[prepared.fingerprint])).rows[0];
  if(receipt){await this.verifyRows(client,prepared);return{ok:true,imported:false,count:prepared.rows.length,fingerprint:prepared.fingerprint};}
  // 必须在producer对外启用前的空目标首次激活；只接受同Tx回滚，不补写混合历史。
  if((await client.query('SELECT count(*)::text AS count FROM audit_logs')).rows[0].count!=='0')return invalid();
  await client.query('INSERT INTO go_audit_import_receipts(fingerprint,source_count,source_digest)VALUES($1,$2,$3)',[prepared.fingerprint,prepared.rows.length,prepared.digest]);
  for(let ordinal=0;ordinal<prepared.rows.length;ordinal++)await client.query(`INSERT INTO audit_logs(${fields.join(',')},source_fingerprint,source_ordinal)VALUES(${fields.map((_field,index)=>`$${index+1}${index===18?'::json':''}`).join(',')},$20,$21)`,[...prepared.rows[ordinal],prepared.fingerprint,ordinal]);
  await this.verifyRows(client,prepared);
  await client.query("SELECT setval(pg_get_serial_sequence('audit_logs','id'),COALESCE((SELECT max(id) FROM audit_logs),1),(SELECT count(*)>0 FROM audit_logs))");
  return{ok:true,imported:true,count:prepared.rows.length,fingerprint:prepared.fingerprint};
 }
 /** @param input 同一受保护完整快照。 @returns 首次原子激活；已有收据仅核验，不改来源/新事件/序列。 @throws 任何来源/目标漂移整笔回滚，不返回原数据。 */
 async hydrate(input:unknown){
  const prepared=prepare(input);
  return this.database.transaction(async client=>{await client.query('SELECT pg_advisory_xact_lock(739201002)');await client.query('LOCK TABLE audit_logs IN EXCLUSIVE MODE');return this.activate(client,prepared);});
 }
 /** @param client 原完整import已持739201002独占锁的同池活动事务。 @param input 同一完整来源。 @returns 在go_imports收据插入后激活，失败与完整导入一起回滚；不另起事务。 */
 async hydrateInImport(client:SqlTransaction,input:unknown){
  const prepared=prepare(input),runner=client.manager.queryRunner;
  if(!runner?.isTransactionActive||runner.connection!==this.database.dataSource)return invalid();
  const locked=(await client.query("SELECT 1 FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='advisory' AND classid=0 AND objid=739201002::oid AND objsubid=1 AND granted AND mode='ExclusiveLock'")).rows[0];
  if(!locked)return invalid();return this.activate(client,prepared);
 }
 /** @param input 原完整快照。 @returns 只读逐字段一致；不把缺失/坏数据伪装成空数组。 @throws 不一致时固定错误。 */
 async verify(input:unknown){
  const prepared=prepare(input);
  return this.database.transaction(async client=>{await client.query('SELECT pg_advisory_xact_lock_shared(739201002)');await this.authenticate(client,prepared);await this.verifyRows(client,prepared);return{ok:true,count:prepared.rows.length,fingerprint:prepared.fingerprint};});
 }
}
