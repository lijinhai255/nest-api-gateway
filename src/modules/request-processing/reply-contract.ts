import { object, type Input } from '../../common/input.js';

/** ReplyChunk是客户端协议适配器提取的新文本；offset由会话而非调用方维护。 */
export interface ReplyChunk { /** 客户端choice/part稳定索引。 */ index: number; /** 当前新增UTF16文本。 */ text: string; /** true表示原输出已结束，不得继续持有。 */ final: boolean }
/** ReplyWindow是某实例尚未释放的输入窗口，与Go res.outputs一致。 */
export interface ReplyWindow extends ReplyChunk { /** 本实例已释放原始输入的UTF16单位数。 */ offset: number }
/** ReplyMask仅表示本窗口的有界区间，替换内容固定为***。 */
export interface ReplyMask { /** 当前调用中的输出索引。 */ index: number; /** 含首UTF16位置。 */ start: number; /** 不含尾UTF16位置。 */ end: number; /** 可选去敏分类名。 */ category?: string }
/** ReplyResult经过完整验证，只有此类型才能改变已持有文本。 */
export interface ReplyResult { /** pass跳过本实例后续检查，stop终止整个答案。 */ action: 'continue'|'pass'|'stop'; /** 有界掩码，省略为空。 */ mask: ReplyMask[]; /** 非final保留尾部UTF16单位，0..8192。 */ hold: number; /** stop安全码。 */ code?: string; /** stop公开提示。 */ message?: string; /** 去除路径后的真实命中计数。 */ findings: Input[]; /** 公开短说明。 */ notice?: Input }
/** @param value 不可信hook findings。 @returns 仅分类/规则/计数，不带匹配文本或路径。 */
function counts(value: unknown): Input[] { if (value===undefined) return []; if (!Array.isArray(value)||value.length>32) throw new Error('Invalid reply findings'); return value.map((item)=>{const row=object(item);if(Object.keys(row).some(key=>!['rule','category','path','count'].includes(key))||typeof row.rule!=='string'||!row.rule||[...row.rule].length>256||!Number.isSafeInteger(row.count)||Number(row.count)<0||row.category!==undefined&&(typeof row.category!=='string'||[...row.category].length>256))throw new Error('Invalid reply finding');return{rule:row.rule,...(row.category?{category:row.category}:{}),count:row.count};}); }
/** @param value 不可信本地化公开说明。 @returns Go短说明，省略时undefined。 */
function notice(value:unknown):Input|undefined {if(value===undefined)return undefined;const row=typeof value==='string'?{en:value}:object(value);if(!Object.hasOwn(row,'en')||Object.keys(row).length>8||Object.entries(row).some(([locale,text])=>!/^[a-zA-Z][a-zA-Z0-9-]{0,31}$/u.test(locale)||typeof text!=='string'||[...text].length>200))throw new Error('Invalid reply notice');return row;}
/** @param raw hook真实返回值。 @param outputs 本次提供的窗口。 @returns 整体成功验证后的结果，非法字段不能局部生效。 */
export function validateReply(raw:unknown,outputs:ReplyWindow[]):ReplyResult {
 const row=object(raw);const action=row.action;if(!['continue','pass','stop'].includes(String(action)))throw new Error('Invalid reply action');const allowed=action==='continue'?['action','mask','hold','findings','notice']:action==='stop'?['action','code','message','findings','notice']:['action'];if(Object.keys(row).some(key=>!allowed.includes(key)))throw new Error('Unknown reply result field');
 const hold=row.hold??0;if(!Number.isSafeInteger(hold)||Number(hold)<0||Number(hold)>8192)throw new Error('Invalid reply hold');const masks=row.mask??[];if(!Array.isArray(masks)||masks.length>1024)throw new Error('Invalid reply masks');const byIndex=new Map(outputs.map(output=>[output.index,output]));
 const mask=masks.map((value)=>{const span=object(value);const output=byIndex.get(Number(span.index));if(Object.keys(span).some(key=>!['index','start','end','category'].includes(key))||!Number.isSafeInteger(span.index)||!output||!Number.isSafeInteger(span.start)||!Number.isSafeInteger(span.end)||Number(span.start)<0||Number(span.end)<=Number(span.start)||Number(span.end)>output.text.length||span.category!==undefined&&(typeof span.category!=='string'||[...span.category].length>256))throw new Error('Invalid reply mask');return{index:Number(span.index),start:Number(span.start),end:Number(span.end),...(span.category?{category:String(span.category)}:{})};});
 if(action==='stop'&&(typeof row.code!=='string'||!/^[a-z0-9_.-]{1,64}$/u.test(row.code)||row.message!==undefined&&(typeof row.message!=='string'||[...row.message].length>256)))throw new Error('Invalid reply stop');
 return{action:action as ReplyResult['action'],mask,hold:Number(hold),findings:counts(row.findings),notice:notice(row.notice),...(action==='stop'?{code:String(row.code),message:String(row.message??'')}:{})};
}
/** @param text 当前UTF16文本。 @param index 原始位置。 @param up true向代理对尾部取整，false向头部取整。 @returns 不拆分代理对的位置。 */
function boundary(text:string,index:number,up:boolean):number {if(index>0&&index<text.length&&/[\uD800-\uDBFF]/u.test(text[index-1]!)&&/[\uDC00-\uDFFF]/u.test(text[index]!))return index+(up?1:-1);return index;}
/** @param output 某实例本次原始窗口。 @param result 完整验证后的mask/hold。 @returns 已释放/仍持有文本及原始消耗单位，跨cut的mask整体释放。 */
export function releaseReply(output:ReplyWindow,result:ReplyResult):{released:string;held:string;consumed:number;masks:ReplyMask[]} {
 const spans=result.mask.filter(mask=>mask.index===output.index).map(mask=>({...mask,start:boundary(output.text,mask.start,false),end:boundary(output.text,mask.end,true)})).sort((a,b)=>a.start-b.start||a.end-b.end);const merged:ReplyMask[]=[];for(const span of spans){const last=merged.at(-1);if(last&&span.start<last.end)last.end=Math.max(last.end,span.end);else merged.push({...span});}
 let cut=output.final?output.text.length:Math.max(0,output.text.length-result.hold);for(const span of merged)if(span.start<cut&&cut<span.end)cut=span.end;cut=boundary(output.text,cut,false);let released='';let from=0;const masks:ReplyMask[]=[];for(const span of merged){if(span.end>cut)break;released+=output.text.slice(from,span.start)+'***';from=span.end;masks.push(span);}released+=output.text.slice(from,cut);return{released,held:output.text.slice(cut),consumed:cut,masks};
}
