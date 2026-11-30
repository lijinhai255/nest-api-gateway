import { object, type Input } from '../../common/input.js';
import type { RequestReplySession } from '../request-processing/reply-session.js';
import type { ReplyChunk } from '../request-processing/reply-contract.js';
import { RequestPolicyError } from './request-policy.js';
import { isDeepStrictEqual } from 'node:util';

/** @param decision 真实回复流水线结果。 @returns 拒绝/必需失败明确中止，不允许继续输出当前未释放原文。 */
export function checkedReply(decision:{stopped:Input|null;failed:Input|null}):void {if(decision.stopped)throw new RequestPolicyError('response_rejected',`${String(decision.stopped.message||'Response stopped by policy')} (code: ${String(decision.stopped.code)})`,400);if(decision.failed)throw new RequestPolicyError('request_plugin_failed','Response plugin could not complete',500);}
/**
 * 对已完整读取的OpenAI回答应用所有choice的文本检查，原始usage完全不参与重写。
 * @param original 物理完整且usage已由Relay确认的原始响应。
 * @param session 当前请求固定的reply计划。
 * @returns 仅content发生改变的克隆；无匹配hook或Go不可读parts保持原体并记录unchecked。
 */
export async function nonstreamReply(original:Input,session:RequestReplySession):Promise<Input>{
 if(!session.active)return original;
 const body=structuredClone(original);const choices=body.choices as unknown[];const outputs:ReplyChunk[]=[];const locations=new Map<number,Input>();
 try{
  for(let position=0;position<choices.length;position++){const choice=object(choices[position]);const message=object(choice.message??{});if(message.content===undefined||message.content===null)continue;if(typeof message.content!=='string'){session.unchecked();return original;}const index=Number.isSafeInteger(choice.index)?Number(choice.index):position;if(locations.has(index))throw new RequestPolicyError('request_plugin_failed','Response choice indexes are ambiguous',500);locations.set(index,message);outputs.push({index,text:message.content,final:true});}
  if(outputs.length){const result=await session.push(outputs,false);checkedReply(result);for(const output of result.outputs)locations.get(output.index)!.content=output.text;}
  return body;
 }finally{session.finish();}
}

/** StreamField把一次客户端content槽与Go fed原输入进度绑定，不能用遮盖后长度判就绪。 */
interface StreamField { /** choices数组位置。 */ position:number; /** 稳定choice索引。 */ index:number; /** 此帧之后原上游累计UTF16单位。 */ upTo:number; /** 原帧是否实际存在content字段，空finish delta不能被补造。 */ present:boolean }
/** QueuedEvent只保留有界待交付帧；业务非文本事件等待其之前所有hold释放。 */
interface QueuedEvent { /** 不含末尾空行的原始SSE。 */ raw:string; /** 原始只读JSON。 */ body:Input; /** 可重写文本槽。 */ fields:StreamField[]; /** 无文本事件前的各输出进度。 */ after?:Map<number,number> }

/** OpenAI客户端SSE适配，包含原生Gemini转换后的OpenAI；不改变usage或非content字段。 */
export class OpenAIReplyStream {
 /** received仅统计原始content，不统计***、reasoning/tool等未检查字段。 */ private readonly received=new Map<number,number>();
 /** released为已检查但尚未被某个协议帧承载的安全文本。 */ private readonly released=new Map<number,string>();
 /** queue保持业务事件顺序；comments/pings不进入此队列。 */ private readonly queue:QueuedEvent[]=[];
 /** queuedBytes/releasedBytes合计最大2MiB，防止hold长期堵住元数据造成无界堆。 */ private queuedBytes=0;private releasedBytes=0;
 /** template只保留合成delta所需的原响应公开身份字段。 */ private template:Input={};
 /** @param session 单个请求固定reply流水线。 @param abort 可选上游立即取消回调，策略停止时先执行再抛错。 */
 constructor(private readonly session:RequestReplySession,private readonly abort:()=>void=()=>undefined){}
 /** @param decision 真实流水线输出。 @returns 累积安全文本，策略停止立即取消，不释放当前待检查值。 */
 private consume(decision:Awaited<ReturnType<RequestReplySession['push']>>):void {if(decision.stopped||decision.failed){this.abort();checkedReply(decision);}for(const output of decision.outputs){this.released.set(output.index,(this.released.get(output.index)??'')+output.text);this.releasedBytes+=Buffer.byteLength(output.text);}this.bound();}
 /** @returns 缓冲上限检查；超过时本地策略失败并取消上游，账务仍由物理完成标志决定。 */
 private bound():void {if(this.queuedBytes+this.releasedBytes>2*1024*1024){this.abort();throw new RequestPolicyError('request_plugin_failed','Response plugin buffer limit exceeded',500);}}
 /** @param raw 原SSE帧。 @param body 重写后的安全JSON。 @returns 保留event/id/retry等所有非data行的帧。 */
 private rewrite(raw:string,body:Input):string {const lines=raw.split(/\r?\n/u);let wrote=false;const output:string[]=[];for(const line of lines){if(line.startsWith('data:')){if(!wrote){output.push('data: '+JSON.stringify(body));wrote=true;}}else output.push(line);}return output.join('\n')+'\n\n';}
 /** @returns 没有原帧承载的安全尾部，以标准同choice delta发送，绝不补造usage/finish/DONE。 */
 private tails():string[]{const frames:string[]=[];for(const [index,text]of this.released){if(!text)continue;frames.push('data: '+JSON.stringify({...this.template,choices:[{index,delta:{content:text},finish_reason:null}]})+'\n\n');this.released.set(index,'');this.releasedBytes-=Buffer.byteLength(text);}return frames;}
 /** @param event 队首事件。 @returns 文本都已送入检查，或此前所有文本都已释放时true。 */
 private ready(event:QueuedEvent):boolean {for(const field of event.fields)if(this.session.fedCount(field.index)<field.upTo)return false;for(const [index,count]of event.after??[])if(count>0&&(this.session.fedCount(index)<count||this.session.hasHeld(index)))return false;return true;}
 /** @param all true仅在物理EOF后的final检查通过时排空。 @returns 按原队列顺序的安全SSE帧。 */
 private drain(all=false):string[]{const frames:string[]=[];while(this.queue.length){const event=this.queue[0]!;if(!all&&!this.ready(event))break;this.queue.shift();this.queuedBytes-=Buffer.byteLength(event.raw);if(!event.fields.length){frames.push(...this.tails(),event.raw+'\n\n');continue;}const body=structuredClone(event.body);const choices=body.choices as Input[];for(const field of event.fields){const value=this.released.get(field.index)??'';this.released.set(field.index,'');this.releasedBytes-=Buffer.byteLength(value);if(!field.present&&!value)continue;const choice=choices[field.position]!;const delta=object(choice.delta??{});delta.content=value;choice.delta=delta;}frames.push(isDeepStrictEqual(body,event.body)?event.raw+'\n\n':this.rewrite(event.raw,body));}return frames;}
 /**
  * 处理一帧，上游data已由Relay校验JSON/usage；无reply实例时完全透传。
  * @param raw 不含末尾分隔空行的SSE帧。
  * @param parsed 可选已解析JSON，省略时仅comments/ping等无data帧。
  * @returns 可立即发送的安全帧；空数组表示有界hold/待处理，不代表静默丢弃。
  */
 async frame(raw:string,parsed?:Input):Promise<string[]>{
  if(!this.session.active||parsed===undefined)return[raw+'\n\n'];
  for(const field of ['id','object','created','model'])if(parsed[field]!==undefined)this.template[field]=structuredClone(parsed[field]);
  const fields:StreamField[]=[];const chunks:ReplyChunk[]=[];const indexes=new Set<number>();
  if(parsed.choices!==undefined){if(!Array.isArray(parsed.choices)||parsed.choices.length>64)throw new Error('Invalid streamed choices');for(let position=0;position<parsed.choices.length;position++){const choice=object(parsed.choices[position]);const index=Number.isSafeInteger(choice.index)?Number(choice.index):position;if(index<0||index>32767||indexes.has(index))throw new Error('Invalid streamed choice index');indexes.add(index);const delta=choice.delta&&typeof choice.delta==='object'&&!Array.isArray(choice.delta)?choice.delta as Input:undefined;const content=delta?.content;const ended=typeof choice.finish_reason==='string'&&choice.finish_reason!=='';const received=(this.received.get(index)??0)+(typeof content==='string'?content.length:0);this.received.set(index,received);if(typeof content==='string'||ended&&delta)fields.push({position,index,upTo:received,present:typeof content==='string'});if(typeof content==='string'&&content.length||ended)chunks.push({index,text:typeof content==='string'?content:'',final:ended});else if(content!==undefined&&content!==null&&typeof content!=='string')this.session.unchecked();}}
  if(this.received.size>64)throw new Error('Too many streamed outputs');
  if(chunks.length)this.consume(await this.session.push(chunks,true));else if(!fields.length)this.consume(await this.session.flush());
  this.queue.push({raw,body:parsed,fields,...(!fields.length?{after:new Map(this.received)}:{})});this.queuedBytes+=Buffer.byteLength(raw);this.bound();return this.drain();
 }
 /** @returns 仅在调用方已确认[DONE]+EOF+原usage后执行final检查并排空安全尾部，不发送[DONE]。 */
 async finalize():Promise<string[]>{if(!this.session.active)return[];const chunks=this.session.openIndexes().map(index=>({index,text:'',final:true}));if(chunks.length)this.consume(await this.session.push(chunks,true,true));else this.consume(await this.session.flush());return[...this.drain(true),...this.tails()];}
}
