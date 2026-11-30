import { executeIsolated, type RunnerInput } from './isolated-execution.js';

// pending只保留一条尚未完整的JSON协议消息；字节界限不依赖换行出现。
let pending=Buffer.alloc(0);
/** @param bytes 父进程的一条完整NDJSON消息。 @returns 执行结果；协议故障抛出并终止整个会话。 */
async function respond(bytes:Buffer):Promise<void>{
 const message:unknown=JSON.parse(bytes.toString('utf8'));
 if(!message||typeof message!=='object'||Array.isArray(message))throw new Error('Invalid envelope');
 // id由父进程单调指定，不交给不可信插件，不接受协议外的输入对象。
 const {id,input}=message as {id:unknown;input:unknown};
 if(!Number.isSafeInteger(id)||Number(id)<1||!input||typeof input!=='object'||Array.isArray(input)||typeof(input as RunnerInput).source!=='string')throw new Error('Invalid envelope');
 let output:string;
 try{const value=await executeIsolated(input as RunnerInput);output=JSON.stringify({id,ok:true,value});if(Buffer.byteLength(output)>4*1024*1024)throw new Error('Output limit');}
 catch{output=JSON.stringify({id,ok:false,code:'PLUGIN_EXECUTION_FAILED'});}
 await new Promise<void>((resolve,reject)=>{process.stdout.write(output+'\n',error=>error?reject(error):resolve());});
}
try{
 for await(const chunk of process.stdin){pending=Buffer.concat([pending,chunk]);let boundary=pending.indexOf(10);while(boundary>=0){if(boundary>12*1024*1024)throw new Error('Input limit');const line=pending.subarray(0,boundary);pending=pending.subarray(boundary+1);await respond(line);boundary=pending.indexOf(10);}if(pending.length>12*1024*1024)throw new Error('Input limit');}
 if(pending.length)throw new Error('Incomplete envelope');
}catch{process.stdout.write(JSON.stringify({ok:false,code:'PLUGIN_PROTOCOL_FAILED'})+'\n');process.exitCode=1;process.stdin.destroy();}
