import {createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import type {ProviderChannel} from '../providers/provider.service.js';
import {fingerprintChannelSourceField,projectChannelSource,CHANNEL_SOURCE_FIELDS} from '../../common/channel-source-form.js';
import {object,type Input} from '../../common/input.js';

/** 最大诊断窗口60秒，配置的上游timeout不能把诊断无限拉长。 */
const operationLifetimeMs=60_000;
/** capability只留服务器内存，WeakMap不接受HTTP伪造或重复消费。 */
const admissions=new WeakMap<object,{channel:ProviderChannel;fingerprint:string;channelId?:number;deadline:number}>();
/** 对外只有不可序列化的句柄，不暴露凭证/固定配置。 */
export interface ChannelOperation {/** 仅内部结构占位；实际有效性必须由WeakMap确认。 */readonly kind:'channel-operation'}
/** @param value 可信配置JSON。 @returns 稳定对象键编码；数组顺序保留。 */
function canonical(value:unknown):string{if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';if(value&&typeof value==='object')return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical((value as Input)[key])).join(',')+'}';return JSON.stringify(value);}
/** @param row 当前实际dispatch配置行。 @returns 仅敏感/协议配置的指纹，不含显示名/健康/优先级。 */
export function channelOperationFingerprint(row:Readonly<Input>):string{
 // payload按执行白名单挑选；key仅以现有密文参与私有摘要，不写日志或响应。
 const projection=projectChannelSource({base_url:String(row.base_url),payload:object(row.payload)}),payload=object(row.payload);
 return createHash('sha256').update(canonical({kind:'channel-operation:v1',type:row.type,key_ciphertext:row.key_ciphertext,models:row.models,fields:CHANNEL_SOURCE_FIELDS.map(field=>fingerprintChannelSourceField(field,projection)),model_mapping:payload.model_mapping??{}})).digest('hex');
}
/** @param channel 短事务内固定的上游配置。 @param fingerprint 原渠道配置指纹，无存储渠道为''。 @param channelId 明确借用的存储渠道，草稿纯新凭证省略。 @returns 单次私有句柄；不跨进程持久化。 */
export function createChannelOperation(channel:ProviderChannel,fingerprint:string,channelId?:number):ChannelOperation{
 // command没有任何secret字段；私有snapshot深克隆，调用方不能在commit后换目标。
 const command=Object.freeze({kind:'channel-operation' as const});
 admissions.set(command,{channel:structuredClone(channel),fingerprint,channelId,deadline:performance.now()+operationLifetimeMs});return command;
}
/** @param command 此进程签发句柄。 @param clientSignal 客户端断开信号。 @returns 固定配置与原指纹；有效期/已消费/伪造均失败。 */
export function consumeChannelOperation(command:ChannelOperation,clientSignal?:AbortSignal){
 // snapshot只能消费一次，即使后续网络失败也不能自动重发。
 const snapshot=admissions.get(command);admissions.delete(command);
 if(!snapshot||snapshot.deadline<=performance.now())throw new Error('Channel operation admission is invalid');
 // remaining为单调毫秒的整数下界，Node原生timeout不接受小数。
 const remaining=Math.max(1,Math.floor(snapshot.deadline-performance.now())),timeout=AbortSignal.timeout(remaining);
 return {...snapshot,signal:clientSignal?AbortSignal.any([clientSignal,timeout]):timeout};
}
