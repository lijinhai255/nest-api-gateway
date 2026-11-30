import { BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { IsolatedPluginSession } from './plugin-session.js';
import { serializeCall, type PluginCall } from './plugin-call.js';
import { object, type Input } from '../../../common/input.js';

/** PluginInspection是实际编译器返回的元数据、函数及成员，不从源码正则猜测能力。 */
export interface PluginInspection {
 /** meta是插件导出的JSON清单。 */ meta: Input;
 /** hooks是实际导出的顶层函数名。 */ hooks: string[];
 /** members是对象导出内的实际可调用成员名。 */ members: Record<string, string[]>;
}

/** 独立进程+QuickJS WASM执行器；不使用node:vm或把Node权限标志当作恶意代码沙箱。 */
@Injectable()
export class PluginEngineService {
 /** running限定每个API/worker进程最多4个解释器子进程。 */ private running = 0;
 /**
  * 执行一次有界解释器请求，杀死超时/超量输出子进程，环境不继承任何凭证。
  * @param source 管理员或只读内置源码，最大8MiB。
  * @param call 可选hook/member与JSON实参；省略时检查元数据。
  * @returns 解释器返回的JSON值。
  * @throws 400编译/执行失败；503并发上限；不回显插件异常秘密。
  */
 async execute(source: string, call: PluginCall = {}): Promise<unknown> {
  const input = serializeCall(source, call);
  if (this.running >= 4) throw new ServiceUnavailableException('Plugin execution capacity exceeded'); this.running++;
  return new Promise((resolve,reject)=>{
   // child只有spawn返回后才占有实际OS句柄；同步抛错没有close事件，立即归还预占槽。
   let child:ReturnType<typeof spawn>;
   try{child=spawn(process.execPath,['--max-old-space-size=96',fileURLToPath(new URL('./isolated-runner.js',import.meta.url))],{env:{LANG:'C.UTF-8'},stdio:['pipe','pipe','ignore']});}
   catch{this.running--;reject(new ServiceUnavailableException('Plugin runtime could not start'));return;}
   // chunks/bytes是当前一次性结果缓冲；settled仅控制Promise，不控制OS槽的释放。
   const chunks:Buffer[]=[];let bytes=0;let settled=false;
   /** @param error 安全故障，省略时解析实际结果。 @returns 仅结束Promise一次，提前拒绝后仍等实际close归还槽。 */
   const finish=(error?:Error)=>{if(settled)return;settled=true;clearTimeout(timer);child.kill('SIGKILL');if(error){reject(error);return;}try{const result=object(JSON.parse(Buffer.concat(chunks).toString('utf8')));if(result.ok!==true)throw new Error('Execution failed');resolve(result.value);}catch{reject(new BadRequestException('Plugin compilation or execution failed within the isolated runtime'));}};
   // timer只约束此RPC墙钟；watchdog/error/output可先reject，但不能提前让第5个子进程进入。
   const timer=setTimeout(()=>finish(new BadRequestException('Plugin execution exceeded time limit')),5000);
   child.stdout!.on('data',(chunk:Buffer)=>{bytes+=chunk.length;if(bytes>4*1024*1024){finish(new BadRequestException('Plugin output exceeds limit'));return;}chunks.push(chunk);});
   child.on('error',()=>finish(new ServiceUnavailableException('Plugin runtime could not start')));
   child.once('close',()=>{this.running--;finish();});
   child.stdin!.on('error',()=>undefined);child.stdin!.end(input);
  });
 }
 /** @param signal 可选回复取消信号。 @returns 惰性、最多60秒的独立宿主会话，所有RPC仍使用新QuickJS上下文。 */
 openSession(signal?:AbortSignal):IsolatedPluginSession{return new IsolatedPluginSession(()=>{if(this.running>=4)throw new ServiceUnavailableException('Plugin execution capacity exceeded');this.running++;},()=>{this.running--;},signal);}
 /** @param source 插件ES模块。 @returns 真实编译及导出结构；非法清单400。 */
 async inspect(source: string): Promise<PluginInspection> { const result = object(await this.execute(source)); return { meta: object(result.meta), hooks: result.hooks as string[], members: result.members as Record<string, string[]> }; }
}
