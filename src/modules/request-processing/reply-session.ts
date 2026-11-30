import { performance } from 'node:perf_hooks';
import type { Input } from '../../common/input.js';
import type { PluginVersion } from '../plugins/plugin.types.js';
import type { PluginEngineService } from '../plugins/runtime/plugin-engine.service.js';
import type { RequestPluginInstance } from './request-processing.types.js';
import { releaseReply, validateReply, type ReplyChunk, type ReplyWindow } from './reply-contract.js';

/** ReplyTarget固定某实例的来源/配置视图；不包含宿主凭证。 */
export interface ReplyTarget { /** 已验证实例。 */ instance:RequestPluginInstance; /** 请求开始固定的源版本。 */ plugin:PluginVersion; /** 不含认证的Go ctx。 */ context:Input; /** 隔离关键词数据。 */ keywords:Record<string,string[]> }
/** ReplySummary每实例只生成一次，适用于Go public/admin日志投影。 */
export interface ReplySummary { /** 聚合管理步骤。 */ steps:Input[]; /** 去敏公共记录。 */ record:Input[]; /** 实际策略停止。 */ stopped:Input|null; /** 必需hook失败。 */ failed:Input|null }
/** Layer是某实例的独立持有/原输入offset状态。 */
interface Layer { /** 固定目标。 */ target:ReplyTarget; /** 各choice尚未释放窗口。 */ windows:Map<number,ReplyWindow>; /** pass或optional故障后不再调用JS。 */ skipped:boolean; /** 聚合去敏步骤。 */ step:Input; /** 聚合去敏记录。 */ record:Input; /** 至少调用过一次。 */ started:boolean; /** 累计实际hook毫秒。 */ duration:number }

/** Go回复流水线：先前实例的***结果才成为后续实例输入，UTF16持有窗口有界。 */
export class RequestReplySession {
 /** layers顺序严格为计划的全局/组/绑定渠道顺序。 */ private readonly layers:Layer[];
 /** pending按Go收集首块立即、后续32个新UTF16单位或final才调用hook。 */ private readonly pending=new Map<number,ReplyChunk>();
 /** seen记录各choice首次调用，不能由客户端指定offset。 */ private readonly seen=new Set<number>();
 /** ended在整个回答内固定已结束choice，不能用清空小批次绕过结束标志。 */ private readonly ended=new Set<number>();
 /** fed统计原上游已送入流水线的UTF16单位，供协议队列判断可呈现的事件。 */ private readonly fed=new Map<number,number>();
 /** stopped/failed是整个答案的固定停止结果，不能继续释放文本。 */ private stopped:Input|null=null;private failed:Input|null=null;
 /** reported防止重复finish把同一检查重复写入日志。 */ private reported=false;
 /** @param targets 固定实例和安全上下文。 @param engine 真实隔离执行器，可由宿主以同接口提供有界IPC会话。 @param report 可选单次日志回调。 */
 constructor(targets:ReplyTarget[],private readonly engine:Pick<PluginEngineService,'execute'>&{close?:()=>Promise<void>},private readonly report?:(summary:ReplySummary)=>void){this.layers=targets.map(target=>({target,windows:new Map(),skipped:false,started:false,duration:0,step:{instance:target.instance.id,name:target.instance.name,plugin:target.instance.plugin,version:target.plugin.version,stage:'reply',action:'continue',effects:0,duration_ms:0},record:{plugin:target.instance.plugin,name:target.plugin.meta.name_i18n??{en:target.plugin.meta.name},stage:'reply'}}));}
 /** @returns 当前是否有实际适用reply实例；无实例的协议帧可以完全走原路径。 */
 get active():boolean{return this.layers.length>0;}
 /** @param index 客户端choice索引。 @returns 已送入首层检查的原上游UTF16单位，不是遮盖后长度。 */
 fedCount(index:number):number{return this.fed.get(index)??0;}
 /** @param index 客户端choice索引。 @returns 任一实例仍持有此choice的文本时true。 */
 hasHeld(index:number):boolean{return this.layers.some(layer=>Boolean(layer.windows.get(index)?.text));}
 /** @returns 已观察但尚未final的输出，用于物理EOF后的最后检查。 */
 openIndexes():number[]{return [...new Set([...this.seen,...this.pending.keys()])].filter(index=>!this.ended.has(index));}
 /** @returns 当业务metadata到达时强制把不足32单位的待处理文本送入检查，不强制释放hold。 */
 flush():Promise<{outputs:ReplyChunk[];stopped:Input|null;failed:Input|null}>{return this.push([],true,true);}
 /** @param layer 当前实例。 @param category 去敏分类。 @param count 实际释放的命中数。 @returns 聚合分类计数，不保存路径或原文。 */
 private count(layer:Layer,category:string,count:number):void {const counts=(layer.record.findings??=[]) as Input[];const prior=counts.find(item=>(item.category??'')===category);if(prior)prior.count=Number(prior.count)+count;else counts.push({...category?{category}:{},count});}
 /** @param layer 当前实例。 @param finding 已验证的规则/分类计数。 @returns 管理与公开记录同步计数，最多64种。 */
 private finding(layer:Layer,finding:Input):void {const list=(layer.step.findings??=[]) as Input[];const prior=list.find(item=>item.rule===finding.rule&&(item.category??'')===(finding.category??''));if(prior)prior.count=Number(prior.count)+Number(finding.count);else if(list.length<64)list.push(structuredClone(finding));this.count(layer,String(finding.category??''),Number(finding.count));}
 /** @returns 原协议内容不可读时如Go记录unchecked，不执行任何JS或伪称完成过滤。 */
 unchecked():void {for(const layer of this.layers){layer.started=true;layer.step.action='unchecked';layer.record.unchecked=true;layer.skipped=true;}}
 /** @returns 所有待持有文本的有界总量；不允许插件用大量hold扩大内存。 */
 private checkHeld():void {let bytes=0;for(const chunk of this.pending.values())bytes+=Buffer.byteLength(chunk.text);for(const layer of this.layers)for(const window of layer.windows.values())bytes+=Buffer.byteLength(window.text);if(bytes>2*1024*1024)throw new Error('Reply hold buffer limit');}
 /**
  * 消费新文本，只有完整验证的释放片段才能交给协议适配器发送。
  * @param chunks 每choice当前新增文本/结束标志，不包含已有前缀。
  * @param stream true按32单位批次与hold处理，false每实例一次检查全部final输出。
  * @param force true在业务metadata到达时处理未满32单位的文本，不改变hold规则。
  * @returns 安全释放文本或明确停止/失败；停止时本次没有任何文本交付。
  */
 async push(chunks:ReplyChunk[],stream:boolean,force=false):Promise<{outputs:ReplyChunk[];stopped:Input|null;failed:Input|null}>{
  if(this.reported)throw new Error('Reply session already finished');if(this.stopped||this.failed)return{outputs:[],stopped:this.stopped,failed:this.failed};
  let outputs:ReplyChunk[]=[];
  try {
   const indices=new Set<number>();for(const chunk of chunks){if(this.ended.has(chunk.index))throw new Error('Content after reply output ended');if(!Number.isSafeInteger(chunk.index)||chunk.index<0||chunk.index>32767||indices.has(chunk.index)||typeof chunk.text!=='string'||typeof chunk.final!=='boolean')throw new Error('Invalid reply chunk');indices.add(chunk.index);const prior=this.pending.get(chunk.index);if(prior?.final)throw new Error('Content after reply output ended');this.pending.set(chunk.index,{index:chunk.index,text:(prior?.text??'')+chunk.text,final:chunk.final});}if(new Set([...this.seen,...this.pending.keys()]).size>64)throw new Error('Too many reply outputs');
   for(const [index,pending]of this.pending)if(pending.final||pending.text.length>0&&(!stream||force||!this.layers.some(layer=>!layer.skipped)||!this.seen.has(index)||pending.text.length>=32)){outputs.push(pending);this.pending.delete(index);this.seen.add(index);this.fed.set(index,this.fedCount(index)+pending.text.length);if(pending.final)this.ended.add(index);}if(!outputs.length){this.checkHeld();return{outputs:[],stopped:null,failed:null};}
   for(const layer of this.layers){
    // windows先作为待提交候选；当前实例非法结果不能留下半个mask或offset变更。
    const windows=outputs.map(chunk=>{const old=layer.windows.get(chunk.index);return{...chunk,text:(old?.text??'')+chunk.text,offset:old?.offset??0};});let next:ReplyChunk[]=[];
    if(!layer.skipped){const started=performance.now();layer.started=true;try{const raw=await this.engine.execute(layer.target.plugin.source,{hook:'reply',args:[layer.target.context,{stream,outputs:windows}],keywords:layer.target.keywords});const result=validateReply(raw,windows);if(result.notice)layer.record.notice=result.notice;for(const finding of result.findings)this.finding(layer,finding);
      if(result.action==='stop'){this.stopped={instance:layer.target.instance.id,code:result.code,message:result.message??''};layer.step.action='stop';layer.record.rejected={code:result.code};return{outputs:[],stopped:this.stopped,failed:null};}
      if(result.action==='pass'){layer.skipped=true;layer.step.action='continue';}
      for(const window of windows){const released=layer.skipped?{released:window.text,held:'',consumed:window.text.length,masks:[]}:releaseReply(window,result);layer.windows.set(window.index,{...window,text:released.held,offset:window.offset+released.consumed});if(released.released||window.final)next.push({index:window.index,text:released.released,final:window.final});layer.step.effects=Number(layer.step.effects)+released.masks.length;layer.record.masked=Number(layer.record.masked??0)+released.masks.length;for(const mask of released.masks)if(mask.category)this.finding(layer,{rule:mask.category,category:mask.category,count:1});}
     }catch{layer.step.action='fail';layer.step.error_class='invalid_effect';layer.step.error='Reply hook or mask failed';if(layer.target.plugin.meta.optional!==true){this.failed={instance:layer.target.instance.id,error:'Reply hook or mask failed'};layer.record.rejected={code:'request_plugin_failed'};return{outputs:[],stopped:null,failed:this.failed};}layer.skipped=true;next=windows.filter(window=>window.text||window.final).map(window=>({index:window.index,text:window.text,final:window.final}));for(const window of windows)layer.windows.set(window.index,{...window,text:'',offset:window.offset+window.text.length});}
     finally{layer.duration+=performance.now()-started;layer.step.duration_ms=Math.floor(layer.duration);}
    }else{next=windows.filter(window=>window.text||window.final).map(window=>({index:window.index,text:window.text,final:window.final}));for(const window of windows)layer.windows.set(window.index,{...window,text:'',offset:window.offset+window.text.length});}
    // pass/optional跳过必须同时释放其它choice此前持有的尾部，而非遗留永久悬挂窗口。
    if(layer.skipped)for(const [index,window]of layer.windows)if(window.text&&!windows.some(item=>item.index===index)){next.push({index,text:window.text,final:window.final});layer.windows.set(index,{...window,text:'',offset:window.offset+window.text.length});}
    outputs=next;this.checkHeld();
   }
   return{outputs,stopped:null,failed:null};
  }catch{this.failed={instance:'',error:'Reply protocol or buffer limit failed'};return{outputs:[],stopped:null,failed:this.failed};}
 }
 /** @returns 等待可选IPC宿主实际退出；一次性执行器或空计划无需额外资源。 */
 async close():Promise<void>{await this.engine.close?.();}
 /** @returns 每实例聚合一次的去敏步骤和公共记录；多次调用返回同一逻辑快照，不重复report。 */
 finish():ReplySummary {const summary={steps:this.layers.filter(layer=>layer.started).map(layer=>layer.step),record:this.layers.filter(layer=>layer.started&&(Number(layer.record.masked)>0||layer.record.findings||layer.record.notice||layer.record.rejected||layer.record.unchecked)).map(layer=>{const record={...layer.record};if(!record.masked)delete record.masked;return record;}),stopped:this.stopped,failed:this.failed};if(!this.reported){this.reported=true;this.report?.(structuredClone(summary));void this.close().catch(()=>undefined);}return structuredClone(summary);}
}
