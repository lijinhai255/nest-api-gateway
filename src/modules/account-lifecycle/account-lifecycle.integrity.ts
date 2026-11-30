import type {SqlTransaction} from '../../infrastructure/database/database.types.js';
import type {AccountLifecycleInput,LifecycleCredential} from './account-lifecycle.types.js';
import {positiveLifecycleId} from './account-lifecycle.policy.js';

/** 私有原始行JSON快照；只存在事务内，不进入任何HTTP/审计/日志。 */
export type LifecycleRow=Record<string,unknown>;
/** 既有认证表固定集合，无客户端表/列插值；顺序同时用于末尾完整回读。 */
export const credentialTables=['auth_sessions','user_access_tokens','auth_proofs','auth_flows','oauth_flows','two_fas','two_fa_backup_codes','oauth_identity_claims','account_verifications'] as const;
/** 每个认证表的精确原行，保留重复/未知合法字段和timestamp微秒字符串。 */
export type CredentialSnapshot=Record<(typeof credentialTables)[number],LifecycleRow[]>;
/** hard允许清空的全部现有用户身份/策略字段，不含任何金融/邀请数字。 */
const scrubbedUserFields=['username','password_hash','display_name','email','remark','setting','group_name','github_id','discord_id','oidc_id','wechat_id','telegram_id','linux_do_id','stripe_customer','aff_code'] as const;

/**
 * 复制最低凭证事实，避免调用方在锁等待期间改变用户/原scopes。
 * @param input 真实宿主已完成proof的服务器结构。
 * @returns 与原对象分离的冻结结构，不带无关钱包/设置/能力视图。
 * @throws 内部事实损坏时固定Error，不输出输入或secret。
 */
export function freezeLifecycleInput(input:AccountLifecycleInput):AccountLifecycleInput{
 if(!input||!['admin_manage','admin_delete','self'].includes(input.entry)||!positiveLifecycleId(input.targetId))throw new Error('Invalid account lifecycle context');
 // identity/user/scopes在首次await前只读一次；authVersion必须是实际入场版本。
 const identity=input.identity,user=identity?.user,scopes=identity?.scopes;
 if(!user||!positiveLifecycleId(user.id)||typeof user.username!=='string'||!Number.isSafeInteger(user.role)||!positiveLifecycleId(identity.authVersion)||typeof identity.sessionId!=='string'||!identity.sessionId||identity.sessionId.length>512||identity.credentialKind!==undefined&&!['session','access_token'].includes(identity.credentialKind))throw new Error('Invalid account lifecycle credential');
 if(identity.credentialKind==='access_token'&&(!positiveLifecycleId(identity.accessTokenId)||!Array.isArray(scopes)||!scopes.length)||scopes!==undefined&&(!Array.isArray(scopes)||scopes.length>1000||scopes.some(scope=>typeof scope!=='string'||!scope||scope.length>256)))throw new Error('Invalid account lifecycle grant facts');
 const frozen:LifecycleCredential=Object.freeze({user:Object.freeze({id:user.id,username:user.username,role:user.role}),sessionId:identity.sessionId,...(identity.credentialKind===undefined?{}:{credentialKind:identity.credentialKind}),authVersion:identity.authVersion,...(identity.accessTokenId===undefined?{}:{accessTokenId:identity.accessTokenId}),...(scopes===undefined?{}:{scopes:Object.freeze([...scopes])})});
 return Object.freeze({entry:input.entry,targetId:input.targetId,identity:frozen});
}
/** @param value 私有行/集合。 @returns 深复制；to_jsonb时间字符串不丢微秒，不执行未知对象toJSON。 */
export function copyLifecycleRow<T>(value:T):T{return structuredClone(value);}
/** @param rows 私有原行集合。 @returns 忽略行顺序但保留重复的规范文本，仅内部比较。 */
export function canonicalLifecycleRows(rows:readonly LifecycleRow[]):string{
 /** @param value 私有JSON值。 @returns 每层对象键排序，数组顺序/全部嵌套字段保留。 */
 const stable=(value:unknown):unknown=>Array.isArray(value)?value.map(stable):value!==null&&typeof value==='object'?Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([key,item])=>[key,stable(item)])):value;
 return JSON.stringify(rows.map(row=>JSON.stringify(stable(row))).sort());
}
/** @param actual 所有副作用后真实行。 @param expected DML前冻结的预期原行。 @returns 相等即完成；不相等固定错误，不输出真实行。 */
export function assertLifecycleRows(actual:readonly LifecycleRow[],expected:readonly LifecycleRow[]):void{if(canonicalLifecycleRows(actual)!==canonicalLifecycleRows(expected))throw new Error('Account lifecycle final state mismatch');}
/**
 * 读取精确JSON行；table/where仅由本模块固定字面量或固定集合提供。
 * @param client 唯一池事务。
 * @param table 服务端固定表名，不导出给HTTP输入。
 * @param where 服务端参数化条件。
 * @param params 外部标量仅作绑定值。
 * @param lock true仅用于当前actor credential/目标Key；缺省false，不锁ledger/job。
 * @returns 独立JSON快照，时间保持数据库精度。
 */
export async function readLifecycleRows(client:SqlTransaction,table:string,where:string,params:unknown[],lock=false):Promise<LifecycleRow[]>{
 const result=await client.query<{row:LifecycleRow}>(`SELECT to_jsonb(t) AS row FROM ${table} t WHERE ${where}${lock?' FOR UPDATE':''}`,params);
 return result.rows.map(item=>copyLifecycleRow(item.row));
}
/** @param client 同池事务。 @param owner 目标ID。 @param email 原规范邮箱。 @returns 所有认证集合；匿名email码只限原邮箱，不误删别人reset。 */
export async function readLifecycleCredentials(client:SqlTransaction,owner:number,email:string):Promise<CredentialSnapshot>{
 // snapshot逐表顺序读取，query不逃逸全局pool；每表完整结果在末阶段重新比较。
 const snapshot={} as CredentialSnapshot;
 for(const table of credentialTables)snapshot[table]=await readLifecycleRows(client,table,table==='account_verifications'?"user_id=$1 OR (purpose='email_verification' AND lower(btrim(email))=$2 AND $2<>'')":'user_id=$1',table==='account_verifications'?[owner,email]:[owner]);
 return snapshot;
}
/** @param before 第一条生命周期DML前完整用户行。 @param stamp 同事务数据库clock_timestamp JSON文本。 @param hard true销毁身份，false只soft。 @returns 精确应有终态，任何非白名单字段保持。 */
export function expectedLifecycleUser(before:LifecycleRow,stamp:string,hard:boolean):LifecycleRow{
 const expected=copyLifecycleRow(before),version=Number(before.auth_version)+1;
 if(!Number.isSafeInteger(version)||version<1)throw new Error('User authentication version cannot advance safely');
 expected.auth_version=version;expected.deleted_at=before.deleted_at??stamp;
 if(hard){expected.purged_at=stamp;expected.status=2;expected.last_login_at=0;for(const field of scrubbedUserFields)expected[field]='';}
 return expected;
}
/** @param before 原Key金融行。 @param stamp 本次销毁时刻。 @returns 不可认证的Key金融父行，余额/使用量不改变。 */
export function expectedShreddedKey(before:LifecycleRow,stamp:string):LifecycleRow{return{...copyLifecycleRow(before),purged_at:before.purged_at??stamp,deleted_at:before.deleted_at??stamp,status:2,key_hash:null,key_ciphertext:null,name:'[deleted]',expired_time:-1,model_limits_enabled:false,model_limits:'',group_name:'',allow_ips:'',default_model:'',auto_groups:'',cross_group_retry:false,allow_user_quota_query:false};}
/** @param before 原认证集合。 @param hard 是否全部物理清认证。 @returns soft只撤browser/删PAT及其FK级联行，其它原事实不变。 */
export function expectedLifecycleCredentials(before:CredentialSnapshot,hard:boolean):CredentialSnapshot{
 const expected=copyLifecycleRow(before),patIds=new Set(before.user_access_tokens.map(row=>Number(row.id)));
 for(const table of credentialTables){
  if(hard){expected[table]=[];continue;}
  if(table==='auth_sessions')expected[table]=before[table].map(row=>({...copyLifecycleRow(row),revoked:true}));
  if(table==='user_access_tokens')expected[table]=[];
  if(table==='auth_proofs'||table==='auth_flows')expected[table]=before[table].filter(row=>row.access_token_id===null||!patIds.has(Number(row.access_token_id))).map(copyLifecycleRow);
 }
 return expected;
}
/** @param client 本池事务。 @param ids actor/target稳定ID。 @returns 相关金融投影（无锁），原始snapshot/usage/receipt不重算。 */
export async function readLifecycleFinancials(client:SqlTransaction,ids:number[]):Promise<Record<string,LifecycleRow[]>>{
 // specs覆盖实际用户金融FK及无FK历史；task只保金融owner/quota，允许后台无费用的进度GET继续。
 const specs:[string,string][]=[['billing_ledger','user_id=ANY($1::bigint[])'],['wallet_transactions','user_id=ANY($1::bigint[]) OR actor_id=ANY($1::bigint[])'],['manual_quota_adjustments','user_id=ANY($1::bigint[]) OR actor_id=ANY($1::bigint[])'],['account_creation_receipts','new_user_id=ANY($1::bigint[]) OR actor_id=ANY($1::bigint[]) OR inviter_id=ANY($1::bigint[])'],['root_bootstrap_receipts','user_id=ANY($1::bigint[])'],['top_ups','user_id=ANY($1::bigint[])'],['redemptions','user_id=ANY($1::bigint[]) OR used_user_id=ANY($1::bigint[])'],['go_quota_data','user_id=ANY($1::bigint[])']];
 // 财务JSON以数据库原text包裹比较，NUMERIC/旧int64不能先被JS JSON.parse舍入。
 const snapshot:Record<string,LifecycleRow[]>={};for(const[table,where]of specs)snapshot[table]=(await client.query<{row:LifecycleRow}>(`SELECT jsonb_build_object('__lifecycle_record',to_jsonb(t)::text) AS row FROM ${table} t WHERE ${where}`,[ids])).rows.map(item=>copyLifecycleRow(item.row));
 // perf_*是原结算后合法采样，不应把独立性能记录误当财务改写；其它日志字段完整比较。
 snapshot.usage_logs=(await client.query<{row:LifecycleRow}>("SELECT jsonb_build_object('__lifecycle_record',(to_jsonb(t)-'perf_outcome'-'ttft_ms'-'generation_ms')::text) AS row FROM usage_logs t WHERE user_id=ANY($1::bigint[])",[ids])).rows.map(item=>copyLifecycleRow(item.row));
 snapshot.task_history=(await client.query<{row:LifecycleRow}>('SELECT jsonb_build_object(\'__lifecycle_record\',jsonb_build_object(\'id\',id,\'user_id\',user_id,\'quota\',quota)::text) AS row FROM task_history WHERE user_id=ANY($1::bigint[])',[ids])).rows.map(item=>copyLifecycleRow(item.row));
 return snapshot;
}
