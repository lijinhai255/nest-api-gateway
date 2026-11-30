import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { object } from '../../../common/input.js';
import { serializeCall, type PluginCall } from './plugin-call.js';

/** PendingRpc只允许单个未完成请求；禁止并发写入导致结果串行错配。 */
interface PendingRpc { /** 父进程序号。 */ id:number; /** 5秒墙钟watchdog。 */ timer:NodeJS.Timeout; /** 成功JSON值。 */ resolve:(value:unknown)=>void; /** 安全失败分类。 */ reject:(error:Error)=>void }
/** 复用可信Node/WASM宿主；插件每次仍在全新QuickJS runtime/context内执行。 */
export class IsolatedPluginSession {
 /** child仅在第一次真实execute时启动，空reply计划不占槽。 */ private child?:ChildProcessWithoutNullStreams;
 /** pending在任何终止路径中只完成一次。 */ private pending?:PendingRpc;
 /** buffered只累计本RPC完整一行，最多4MiB。 */ private buffered=Buffer.alloc(0);
 /** sequence不接收插件指定的请求身份。 */ private sequence=0;
 /** closed一旦置true不能自动重启，以免回复中途换成另一个宿主。 */ private closed=false;
 /** terminalError保留安全故障，不保存插件throw正文。 */ private terminalError:Error=new BadRequestException('Plugin reply session is closed');
 /** lifetime从第一次启动计算最长60秒，含空闲等待上游。 */ private lifetime?:NodeJS.Timeout;
 /** exited/resolveExited使调用者能等待OS关闭再释放共享槽。 */ private exited?:Promise<void>;private resolveExited?:()=>void;
 /** abort监听器在关闭时移除，避免请求结束后保留整个会话。 */ private readonly abort=()=>{this.terminate(new BadRequestException('Plugin reply execution cancelled'));};
 /**
  * @param acquire 共享执行器原子取4槽之一，超限抛503。
  * @param release 子进程close后仅调用一次归还槽。
  * @param signal 可选客户端/策略取消，立即kill当前宿主及拒绝等待RPC。
  */
 constructor(private readonly acquire:()=>void,private readonly release:()=>void,private readonly signal?:AbortSignal){signal?.addEventListener('abort',this.abort,{once:true});if(signal?.aborted)this.abort();}
 /** @returns 惰性启动真实进程；容量获取失败不创建任何子进程。 */
 private start():void{
  if(this.child)return;
  this.acquire();
  try{this.child=spawn(process.execPath,['--max-old-space-size=96',fileURLToPath(new URL('./isolated-session-runner.js',import.meta.url))],{env:{LANG:'C.UTF-8'},stdio:['pipe','pipe','pipe']});}
  catch{this.release();throw new ServiceUnavailableException('Plugin runtime could not start');}
  this.exited=new Promise(resolve=>{this.resolveExited=resolve;});
  // 只忽略隔离宿主stderr，不让插件错误文本流入应用日志或凭证环境。
  this.child.stderr.resume();
  this.child.stdout.on('data',(chunk:Buffer)=>this.received(chunk));
  this.child.on('error',()=>this.terminate(new ServiceUnavailableException('Plugin runtime could not start')));
  this.child.on('close',()=>{this.terminate(new BadRequestException('Plugin reply runtime exited'));this.release();this.resolveExited?.();});
  this.child.stdin.on('error',()=>this.terminate(new BadRequestException('Plugin reply IPC failed')));
  this.lifetime=setTimeout(()=>this.terminate(new BadRequestException('Plugin reply session exceeded total time limit')),60000);
 }
 /** @param chunk 真实stdout字节。 @returns 完成匹配单RPC；超量/未知ID/多余行立即终止宿主。 */
 private received(chunk:Buffer):void{
  if(this.closed)return;
  this.buffered=Buffer.concat([this.buffered,chunk]);
  if(this.buffered.length>4*1024*1024+1)return this.terminate(new BadRequestException('Plugin output exceeds limit'));
  const boundary=this.buffered.indexOf(10);if(boundary<0)return;
  try{
   const result=object(JSON.parse(this.buffered.subarray(0,boundary).toString('utf8')));
   const pending=this.pending;
   if(!pending||result.id!==pending.id||typeof result.ok!=='boolean'||this.buffered.length!==boundary+1)throw new Error('Invalid IPC response');
   this.pending=undefined;this.buffered=Buffer.alloc(0);clearTimeout(pending.timer);
   if(result.ok)pending.resolve(result.value);
   else pending.reject(new BadRequestException('Plugin compilation or execution failed within the isolated runtime'));
  }catch{this.terminate(new BadRequestException('Plugin reply IPC protocol failed'));}
 }
 /** @param error 不含源码/配置/throw的终止原因。 @returns 幂等kill，close事件负责实际归还唯一槽。 */
 private terminate(error:Error):void{
  if(this.closed)return;this.closed=true;this.terminalError=error;
  clearTimeout(this.lifetime);this.signal?.removeEventListener('abort',this.abort);
  const pending=this.pending;this.pending=undefined;
  if(pending){clearTimeout(pending.timer);pending.reject(error);}
  this.buffered=Buffer.alloc(0);this.child?.kill('SIGKILL');
 }
 /**
  * @param source 固定源码，最大8MiB；每RPC重新编译到全新QuickJS上下文。
  * @param call 可选显式hook参数，无宿主引用。
  * @returns 真实JSON值；插件执行失败不复用失败上下文，协议失败关闭整个会话。
  * @throws 400执行/取消/超时/协议错误；503共享四槽已满。
  */
 async execute(source:string,call:PluginCall={}):Promise<unknown>{
  if(this.closed)throw this.terminalError;
  if(this.pending)throw new ServiceUnavailableException('Concurrent plugin reply calls are unavailable');
  const input=serializeCall(source,call);
  this.start();
  const id=++this.sequence;
  // 封套字节也计入12MiB上限，runner不接受更大的帧。
  const message=`{"id":${id},"input":${input}}\n`;
  if(Buffer.byteLength(message)>12*1024*1024){await this.close();throw new BadRequestException('Plugin input exceeds limit');}
  return new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>this.terminate(new BadRequestException('Plugin execution exceeded time limit')),5000);
   this.pending={id,timer,resolve,reject};
   this.child!.stdin.write(message,error=>{if(error)this.terminate(new BadRequestException('Plugin reply IPC failed'));});
  });
 }
 /** @returns 幂等关闭并等待实际OS退出；没有启动过的会话立即完成且不改变容量。 */
 async close():Promise<void>{this.terminate(new BadRequestException('Plugin reply session is closed'));await this.exited;}
}
