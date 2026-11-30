import {BadRequestException} from '@nestjs/common';
import {captureChannelSourcePatch,channelSourceFieldChanged,type ChannelSourceKnowledge,type SourcePatch,CHANNEL_SOURCE_FIELDS} from '../../common/channel-source-form.js';
import {ChannelBusinessRejected} from './channel-business-error.js';
import {channelJson} from './channel.input.js';
import type {Input} from '../../common/input.js';

/** Go已知敏感字段；请求存在性不能因未支持选项为空而被抹掉。 */
const sensitive=new Set(['type','key',...CHANNEL_SOURCE_FIELDS,'key_mode']);
/** Go明确允许普通路由write的字段。 */
const ordinary=new Set(['id','test_model','name','weight','models','group','model_mapping','status_code_mapping','priority','auto_ban','other_info','tag','remark','channel_info','multi_key_mode']);
/** 服务器统计只校验JSON类型后忽略，不允许修改资产或运行统计。 */
const readOnly=new Set(['created_time','test_time','response_time','balance','balance_updated_time','used_quota','balance_detail']);
/** 原patch与解码raw都冻结；effective保存计划只能之后单独生成。 */
export interface ChannelMutation {
 /** 客户端原字段存在性及值，未知字段仍在。 */readonly input:Readonly<Input>;
 /** Go七个string/*string字段的严格解码值。 */readonly raw:SourcePatch;
}
/** @param input 来自HTTP或服务器调用的JSONpatch。 @returns 独立冻结原输入。 @throws 结构/只读类型错误400；status presence为Go固定业务拒绝，由本域HTTP过滤器输出200 false。 */
export function captureChannelMutation(input:Input):ChannelMutation{
 if(!input||typeof input!=='object'||Array.isArray(input))throw new BadRequestException('Invalid channel update');
 if(Object.hasOwn(input,'status'))throw new ChannelBusinessRejected('status');
 // snapshot保持未知字段与null，不把JSON配置先规范化再授权。
 let snapshot:Input;try{snapshot=structuredClone(input);}catch{throw new BadRequestException('Invalid channel update');}
 /** @param value 已克隆JSON。 @returns 深冻结，不允许异步等待时替换字段。 */
 const active=new Set<object>();
 const freeze=(value:unknown,depth=0):void=>{if(depth>32)throw new BadRequestException('Invalid channel update');if(value&&typeof value==='object'){if(active.has(value))throw new BadRequestException('Invalid channel update');active.add(value);Object.values(value).forEach(child=>freeze(child,depth+1));active.delete(value);Object.freeze(value);}};
 // Go已知string/int字段拒绝数组或隐式转换，nullable JSON保留到分类与写计划各自处理。
 for(const field of ['key','key_mode','name','models','group','model_mapping','status_code_mapping','test_model','tag','remark','other_info','multi_key_mode'])if(Object.hasOwn(snapshot,field)&&snapshot[field]!==null){if(typeof snapshot[field]!=='string')throw new BadRequestException('Invalid channel update');snapshot[field]=(snapshot[field] as string).replace(/[\uD800-\uDFFF]/gu,'\uFFFD');}
 for(const field of ['id','type','priority','weight','auto_ban'])if(Object.hasOwn(snapshot,field)&&snapshot[field]!==null&&(!Number.isSafeInteger(snapshot[field])))throw new BadRequestException('Invalid channel update');
 for(const name of readOnly){if(!Object.hasOwn(snapshot,name)||snapshot[name]===null)continue;const value=snapshot[name];if(name==='balance_detail'?(typeof value!=='object'||Array.isArray(value)):typeof value!=='number'||!Number.isFinite(value)||name!=='balance'&&!Number.isSafeInteger(value))throw new BadRequestException('Invalid channel update');}
 freeze(snapshot);return Object.freeze({input:snapshot,raw:captureChannelSourcePatch(snapshot)});
}
/** @param mutation 原请求。 @param oldType 锁内真实厂商。 @param oldKey 锁内安全解密值，绝不记录。 @param knowledge 当前raw基线。 @returns Go是否需要当前user sensitive_write。 */
export function channelSensitiveChanges(mutation:ChannelMutation,oldType:number,oldKey:string,knowledge:ChannelSourceKnowledge):boolean{
 // input只读原presence；Go没有掩码哨兵，显式********也是待比较的新key。
 const input=mutation.input;
 if(Object.hasOwn(input,'type')&&input.type!==null&&input.type!==oldType)return true;
 if(Object.hasOwn(input,'type')&&input.type===null&&oldType!==0)return true;
 if(Object.hasOwn(input,'key')&&input.key!==null&&input.key!==''&&input.key!==oldKey)return true;
 for(const field of CHANNEL_SOURCE_FIELDS)if(mutation.raw[field]&&channelSourceFieldChanged(knowledge,field,mutation.raw[field]!.value as never))return true;
 if(Object.hasOwn(input,'key_mode')&&input.key_mode!==null)return true;
 return Object.keys(input).some(field=>!sensitive.has(field)&&!ordinary.has(field)&&!readOnly.has(field));
}
/** @param setting Go已解码设置对象。 @returns task主/扩展去重排序集合，不含有序request_plugins。 */
export function channelTaskBindings(setting:Readonly<Input>):string[]{
 // values只消费真实任务绑定名，不改变实际保存/执行数组。
 const values:unknown[]=[...(typeof setting.task_plugin_key==='string'&&setting.task_plugin_key?[setting.task_plugin_key]:[]),...(Array.isArray(setting.task_extend_plugin_keys)?setting.task_extend_plugin_keys:[])];
 if(values.some(value=>typeof value!=='string'))throw new BadRequestException('Invalid task plugin binding');
 return [...new Set(values.filter((value):value is string=>typeof value==='string'&&value!==''))].sort();
}
/** @param mutation 原PUTpatch。 @param oldSetting 锁内canonical旧设置。 @returns Go显式type61或实际任务集合变化才要求bind。 */
export function channelRequiresBind(mutation:ChannelMutation,oldSetting:Readonly<Input>):boolean{
 if(mutation.input.type===61)return true;
 if(!Object.hasOwn(mutation.input,'setting'))return false;
 // next是请求解码值，即使Go最终跳过null，授权条件仍按请求中的空集合判断。
 const next=channelTaskBindings(channelJson(mutation.raw.setting!.value)),before=channelTaskBindings(oldSetting);
 return next.length!==before.length||next.some((value,index)=>value!==before[index]);
}
/** @param input 原tag操作。 @returns Go两个override指针非nil即敏感，同值或空串仍需要。 */
export function channelTagSensitive(input:Readonly<Input>):boolean{return ['param_override','header_override'].some(field=>Object.hasOwn(input,field)&&input[field]!==null&&input[field]!==undefined);}
/** @param mutation 原patch。 @returns 不含服务器统计/已知raw字段的其它实际功能输入；七项raw另走Go持久化resolver。 */
export function channelNonRawPatch(mutation:ChannelMutation):Input{
 // struct零值和nil pointer在Go通用Updates中跳过；只影响保存计划，不改变授权原presence。
 const scalarZero=new Set(['name','models','group','other_info']);
 return Object.fromEntries(Object.entries(mutation.input).filter(([field,value])=>!readOnly.has(field)&&!(CHANNEL_SOURCE_FIELDS as readonly string[]).includes(field)&&!(ordinary.has(field)&&value===null)&&!(scalarZero.has(field)&&value==='')&&!(field==='type'&&(value===null||value===0))));
}
