/** 由控制器固定身份的导出选项；HTTP参数不能赋予全站查看权。 */
export interface LogExportOptions {
 /** 当前请求真实actor，用于每用户跨进程互斥，不接受query选择。 */ actorId:number;
 /** 本人导出固定ID；undefined只允许已验证管理员全站路径。 */ ownerId?:number;
 /** 真实角色1/10/100，决定全站元数据投影；本人始终使用用户投影。 */ role:number;
 /** 原Go日志筛选，分页字段在导出中忽略。 */ query:Record<string,string>;
 /** HTTP客户端中断信号；中断后不再读下一行或发送完成标记。 */ signal:AbortSignal;
 /** 取得锁并建立cursor后调用一次，用来发送NDJSON头。 */ onStart():void;
 /** 按顺序写一条已去敏日志；Promise应在背压解除后完成。 */ write(log:Record<string,unknown>):Promise<void>;
}
/** 原Go导出业务失败，控制器以HTTP200信封返回；不携带底层异常。 */
export class LogExportPolicyFailure extends Error {
 /** @param message 原Go英文消息/翻译键。 @param params 可选翻译数字参数，只由服务器生成。 */
 constructor(message:string,readonly params?:Record<string,number>){super(message);}
 /** @returns 原Go业务失败信封，与流式失败末行共享形状。 */
 envelope(){return{success:false,message:this.message,message_key:this.message,...(this.params?{message_params:this.params}:{})};}
}
