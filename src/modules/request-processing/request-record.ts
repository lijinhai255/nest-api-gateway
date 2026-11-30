import type { Input } from '../../common/input.js';

/** @param value 内部记录候选值。 @param max 公开标签的Unicode长度上界。 @returns 有界字符串，非法值undefined。 */
function text(value:unknown,max=256):string|undefined{return typeof value==='string'&&[...value].length<=max?value:undefined;}
/** @param value 记录候选对象。 @returns 仅普通JSON对象，非法形状为空对象。 */
function row(value:unknown):Input{return value&&typeof value==='object'&&!Array.isArray(value)?value as Input:{};}
/** @param value 计数候选。 @returns 非负安全整数，否则undefined。 */
function count(value:unknown):number|undefined{return Number.isSafeInteger(value)&&Number(value)>=0?Number(value):undefined;}
/** @param value 插件公开本地化名/notice。 @returns 最多8个短字符串locale值，不收录嵌套对象。 */
function localized(value:unknown):Input {return Object.fromEntries(Object.entries(row(value)).filter(([key,value])=>/^[a-zA-Z][a-zA-Z0-9-]{0,31}$/u.test(key)&&text(value,200)!==undefined).slice(0,8));}
/** @param value 数组候选。 @param max 输出项上界。 @returns 仅有界真实数组，不把字符串拆成敏感字符。 */
function list(value:unknown,max:number):unknown[]{return Array.isArray(value)?value.slice(0,max):[];}
/** @param value findings候选数组。 @param admin true包含规则标签，false仅公开分类/计数。 @returns 去除路径/内容的命中计数。 */
function findings(value:unknown,admin:boolean):Input[]{return list(value,64).map(item=>{const itemRow=row(item);const result:Input={};if(admin&&text(itemRow.rule)!==undefined)result.rule=itemRow.rule;if(text(itemRow.category)!==undefined&&itemRow.category)result.category=itemRow.category;if(count(itemRow.count)!==undefined)result.count=itemRow.count;return result;}).filter(item=>item.count!==undefined);}
/** @param value 一条内部公共记录。 @returns 明确白名单；绝不包含JSON值、header值、配置或匹配内容。 */
function publicRecord(value:unknown):Input {
 const input=row(value);const output:Input={};for(const key of ['plugin','stage'])if(text(input[key],128)!==undefined)output[key]=input[key];if(input.name)output.name=localized(input.name);if(input.notice)output.notice=localized(input.notice);
 if(input.changes)output.changes=list(input.changes,20).map(item=>{const change=row(item);return Object.fromEntries(['op','path','from','type','length'].filter(key=>key==='length'?count(change[key])!==undefined:text(change[key])!==undefined).map(key=>[key,change[key]]));});if(count(input.more_changes)!==undefined)output.more_changes=input.more_changes;
 if(input.headers){const headers=row(input.headers);output.headers={set:list(headers.set,64).filter(name=>text(name,256)!==undefined),remove:list(headers.remove,64).filter(name=>text(name,256)!==undefined)};}
 if(input.reasoning_effort!==undefined&&['none','minimal','low','medium','high','xhigh','max'].includes(String(input.reasoning_effort)))output.reasoning_effort=input.reasoning_effort;
 if(input.findings)output.findings=findings(input.findings,false);if(count(input.masked)!==undefined)output.masked=input.masked;if(input.unchecked===true)output.unchecked=true;const rejected=row(input.rejected);if(typeof rejected.code==='string'&&/^[a-z0-9_.-]{1,64}$/u.test(rejected.code))output.rejected={code:rejected.code};return output;
}
/** @param value 一条内部管理步骤。 @returns 仅版本/动作/耗时/规则计数；异常只允许宿主固定去敏消息。 */
function adminStep(value:unknown):Input {const input=row(value);const output:Input={};for(const key of ['instance','name','plugin','version','stage','action','error_class','rule'])if(text(input[key])!==undefined)output[key]=input[key];for(const key of ['effects','duration_ms'])if(count(input[key])!==undefined)output[key]=input[key];if(['Plugin hook or effect failed','Request plugin is unavailable','Reply hook or mask failed'].includes(String(input.error)))output.error=input.error;if(input.findings)output.findings=findings(input.findings,true);return output;}
/** @param result 固定计划结果，只读取record/steps，刻意不访问body、headers或配置。 @returns 最大256KiB的Go兼容日志增量，截断有明确标识。 */
export function requestRecord(result:{record:Input[];steps:Input[]}):Input {
 const records=list(result.record,64).map(publicRecord);const steps=list(result.steps,256).map(adminStep);const admin:Input={request_plugins:steps,...(result.steps.length>steps.length?{request_plugins_truncated:true}:{})};const output:Input={request_plugins:records,admin_info:admin,...(result.record.length>records.length?{request_plugins_truncated:true}:{})};
 while(Buffer.byteLength(JSON.stringify(output))>256*1024){if(steps.length){steps.splice(Math.floor(steps.length/2));admin.request_plugins_truncated=true;}else if(records.length){records.splice(Math.floor(records.length/2));output.request_plugins_truncated=true;}else break;}
 return output;
}
