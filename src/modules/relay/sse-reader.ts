/**
 * 有界读取完整SSE帧；只有实际reader EOF才完成，取消不能伪装为完整终态。
 * @param reader 已绑定Provider超时/取消的原始响应字节reader，锁由Relay统一释放。
 * @param signal 可选请求取消信号，取消立即中止待读并以失败结束迭代。
 * @returns 不含空行分隔符的完整帧；UTF8及CRLF跨块保留，总16MiB、每帧1MiB。
 */
export async function* readSseFrames(reader:ReadableStreamDefaultReader<Uint8Array>,signal?:AbortSignal):AsyncGenerator<string>{
 // decoder只在真实EOF时flush，避免把分块UTF8拆成替代字符；pending仅保留未完整的一帧。
 const decoder=new TextDecoder();let pending='';let bytes=0;
 /** @returns 唤醒等待中的read；下方仍检查signal并抛错，不把cancel的done当物理EOF。 */
 const abort=()=>{void reader.cancel().catch(()=>undefined);};signal?.addEventListener('abort',abort,{once:true});
 try{
  while(true){if(signal?.aborted)throw new Error('Upstream stream cancelled');const chunk=await reader.read();if(signal?.aborted)throw new Error('Upstream stream cancelled');if(chunk.done)break;bytes+=chunk.value.byteLength;if(bytes>16*1024*1024)throw new Error('Upstream response limit exceeded');pending+=decoder.decode(chunk.value,{stream:true});
   let boundary=/\r?\n\r?\n/u.exec(pending);while(boundary){const frame=pending.slice(0,boundary.index);pending=pending.slice(boundary.index+boundary[0].length);if(Buffer.byteLength(frame)>1024*1024)throw new Error('Upstream SSE frame limit exceeded');yield frame;boundary=/\r?\n\r?\n/u.exec(pending);}if(Buffer.byteLength(pending)>1024*1024)throw new Error('Upstream SSE frame limit exceeded');
  }
  pending+=decoder.decode();if(pending.trim())throw new Error('Incomplete upstream SSE frame');
 }finally{signal?.removeEventListener('abort',abort);}
}
