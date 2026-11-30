import {Catch,type ArgumentsHost,type ExceptionFilter} from '@nestjs/common';
import type {Response} from 'express';

/** 仅本域已逐源确认的HTTP200业务失败，不泛化其它输入/认证异常。 */
export class ChannelBusinessRejected extends Error {
 /** 固定公开信封，不接受外部错误文本。 */readonly response:Readonly<{success:false;message:string;message_key?:string}>;
 /** @param reason 宿主固定来源分支。 */constructor(reason:'sensitive'|'bind'|'status'){super('Channel business rejected');const message=reason==='bind'?'task plugin channels require the task_plugin.bind permission':reason==='status'?'Invalid parameters':'Unauthorized, insufficient privileges';this.response=Object.freeze({success:false,message,...(reason==='bind'?{}:{message_key:message})});}
}
/** Go handler内条件Can失败属于HTTP200业务拒绝，与router RequirePermission的403分开。 */
export class ChannelConditionalPermissionDenied extends ChannelBusinessRejected {
 /** @param taskBinding true对应任务绑定Can，否则对应sensitive_write。 */
 constructor(taskBinding:boolean){super(taskBinding?'bind':'sensitive');}
}
/** 仅当前Channels控制器转换此专用类型；不改变其它403/Auth或共享错误Filter。 */
@Catch(ChannelBusinessRejected)
export class ChannelConditionalPermissionFilter implements ExceptionFilter {
 /** @param exception 本域锁内条件权限拒绝。 @param host 当前HTTP上下文。 @returns Go精确无code业务信封。 */
 catch(exception:ChannelBusinessRejected,host:ArgumentsHost):void{host.switchToHttp().getResponse<Response>().status(200).json(exception.response);}
}
