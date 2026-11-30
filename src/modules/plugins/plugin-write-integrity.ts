import {isDeepStrictEqual} from 'node:util';
import type {SqlTransaction} from '../../infrastructure/database/database.types.js';
import type {Input} from '../../common/input.js';

/** 真正的版本持久化列；任何差异只产生固定内部错误，不输出源码/图标/配置。 */
const fields=['id','key','api_version','version','source','source_hash','icon','enabled','active','created_at','remark','meta','hooks'] as const;
/** PG整数列只允许安全number或整数字符串。 */
const numeric=new Set(['id','api_version','created_at']);
/** @param value 计划或PG终态值。 @returns 合法安全整数与否，不隐式转NULL/boolean/空白。 */
function integer(value:unknown):boolean{return (typeof value==='number'||typeof value==='string'&&/^-?[0-9]+$/u.test(value))&&Number.isSafeInteger(Number(value));}
/** @param expected 锁内旧行加服务器白名单计划。 @param actual RETURNING或最终完整行。 @returns 一致时无返回；差异必须整笔回滚。 */
export function assertPluginStored(expected:Readonly<Input>,actual:Readonly<Input>|undefined):void{
 if(!actual)throw new Error('Plugin write was not applied');
 for(const field of fields){if(!Object.hasOwn(expected,field))continue;const before=expected[field],after=actual[field];if(numeric.has(field)){if(!integer(before)||!integer(after)||Number(before)!==Number(after))throw new Error('Plugin persistence mismatch');}else if(!isDeepStrictEqual(before,after))throw new Error('Plugin persistence mismatch');}
}
/** DB内摘要排除本域可切换的两个flag，其它整行（含源码/缓存/meta/图标）必须保持计划。 */
const fingerprint="encode(sha256(convert_to((to_jsonb(task_plugins)-ARRAY['active','enabled'])::text,'UTF8')),'hex')";
/** INSERT/UPDATE实际RETURNING字段；摘要只留内部计划，公开record显式排除它。 */
export const pluginReturning=`*,${fingerprint} AS config_fingerprint`;
/** @param row 真实PG snapshot/已核验RETURNING。 @returns 私有小快照，不把整表大源码装入Node。 */
export function pluginSnapshotRow(row:Readonly<Input>):Input{
 if(!integer(row.id)||!integer(row.created_at)||typeof row.version!=='string'||typeof row.active!=='boolean'||typeof row.enabled!=='boolean'||typeof row.config_fingerprint!=='string'||!/^[a-f0-9]{64}$/u.test(row.config_fingerprint))throw new Error('Plugin snapshot is invalid');
 return Object.fromEntries(['id','version','created_at','active','enabled','config_fingerprint'].map(field=>[field,row[field]]));
}
/** @param client 同池交易。 @param key 服务器已验证的插件名。 @param lock true只在既有GO/policy/plugin/actor之后按id取行锁。 @returns 有界每行摘要和flags；不含源码/配置。 */
export async function readPluginSnapshot(client:SqlTransaction,key:string,lock=false):Promise<Input[]>{
 const rows=(await client.query(`SELECT id,version,created_at,active,enabled,${fingerprint} AS config_fingerprint FROM task_plugins WHERE key=$1 ORDER BY id${lock?' FOR UPDATE':''}`,[key])).rows;
 return rows.map(pluginSnapshotRow);
}
/** @param client 同池交易。 @param key 固定插件。 @param expected 整集合计划，包含未修改的其它版本。 @returns 全部写完后的真实集合完全一致。 */
export async function assertPluginSnapshot(client:SqlTransaction,key:string,expected:readonly Readonly<Input>[]):Promise<void>{
 const stored=await readPluginSnapshot(client,key);if(stored.length!==expected.length)throw new Error('Plugin version collection mismatch');
 const actual=new Map(stored.map(row=>[Number(row.id),row]));for(const row of expected)if(!isDeepStrictEqual(pluginSnapshotRow(row),actual.get(Number(row.id))))throw new Error('Plugin version collection mismatch');
}
