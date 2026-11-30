import {isDeepStrictEqual} from 'node:util';
import type {SqlTransaction} from '../../infrastructure/database/database.types.js';
import type {Input} from '../../common/input.js';

/** 被计划修改/保持的配置列，绝不把比较差异/密钥内容放异常。 */
const configFields=['id','type','name','status','key_ciphertext','go_form_ciphertext','base_url','models','group_names','priority','created_time','test_time','response_time','balance_updated_time','payload'] as const;
/** SQLbigint的类型归一仅限已证明安全整数的渠道字段。 */
const numeric=new Set(['id','type','status','priority','created_time','test_time','response_time','balance_updated_time']);
/** @param value 计划/PG终态整数。 @returns 只接受安全number或PG整数字符串，不把NULL/空白/boolean转换成0。 */
function channelInteger(value:unknown):boolean{return (typeof value==='number'||typeof value==='string'&&/^-?[0-9]+$/u.test(value))&&Number.isSafeInteger(Number(value));}
/** @param expected 冻结计划及服务器生成字段。 @param stored 真实RETURNING/终态readback。 @returns 完全一致时无返回。 @throws 任意字段改写固定失败，交易必须回滚。 */
export function assertChannelStored(expected:Readonly<Input>,stored:Readonly<Input>|undefined):void{
 if(!stored)throw new Error('Channel write was not applied');
 for(const field of configFields){if(!Object.hasOwn(expected,field))continue;const before=expected[field],after=stored[field];if(numeric.has(field)&&before!==null){if(!channelInteger(before)||!channelInteger(after)||Number(after)!==Number(before))throw new Error('Channel persisted configuration mismatch');}else if(!isDeepStrictEqual(before,after))throw new Error('Channel persisted configuration mismatch');}
}
/** @param client 唯一池活动交易。 @param expected 已确定应有的配置行。 @returns 真实终态行。 @throws 丢失/改写整笔失败。 */
export async function readChannelStored(client:SqlTransaction,expected:Readonly<Input>):Promise<Input>{
 // stored必须在所有当前写入后读取，不能只依赖BEFORE trigger的RETURNING。
 const stored=(await client.query('SELECT * FROM channels WHERE id=$1',[expected.id])).rows[0];assertChannelStored(expected,stored);return stored!;
}

/** @param client 已持目标行锁的同池交易。 @param planned 整批已承诺的最终行。 @returns 所有写入和AFTER副作用结束后的集合核验。 */
export async function readChannelCollection(client:SqlTransaction,planned:readonly Readonly<Input>[]):Promise<void>{
 if(!planned.length)return;
 const ids=planned.map(row=>Number(row.id)),stored=await client.query('SELECT * FROM channels WHERE id=ANY($1::bigint[]) ORDER BY id',[ids]);
 if(stored.rows.length!==planned.length)throw new Error('Channel collection persistence mismatch');
 const byId=new Map(stored.rows.map(row=>[Number(row.id),row]));for(const expected of planned)assertChannelStored(expected,byId.get(Number(expected.id)));
}

/** @param client 活动同池交易。 @param row 已验证配置。 @param known 真实Go存储原值。 @param cipher 服务端加密。 @returns 元数据真实落库；失败整笔回滚。 */
export async function persistChannelSource(client:SqlTransaction,row:Input,known:import('../../common/channel-source-form.js').KnownSourceValues,cipher:import('../../common/channel-source-form.js').ChannelFormCipher):Promise<void>{
 // 懒导入仅复用同一codec，不复制格式或打开第二连接。
 const {encodeChannelSourceForm,projectChannelSource}=await import('../../common/channel-source-form.js');
 const ciphertext=encodeChannelSourceForm({channelId:Number(row.id),createdTime:Number(row.created_time)},projectChannelSource(row as unknown as {base_url:string;payload:Input}),known,cipher);
 const written=await client.query('UPDATE channels SET go_form_ciphertext=$2 WHERE id=$1 RETURNING go_form_ciphertext',[row.id,ciphertext]);
 if(written.rowCount!==1||written.rows[0]?.go_form_ciphertext!==ciphertext)throw new Error('Channel source form was not applied');
 const stored=await readChannelStored(client,{...row,go_form_ciphertext:ciphertext});if(stored.go_form_ciphertext!==ciphertext)throw new Error('Channel source form was not applied');
}
