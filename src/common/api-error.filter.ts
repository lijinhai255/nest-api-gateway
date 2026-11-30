import { Catch, HttpException, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthorizationPermissionDenied } from '../modules/authorization/authorization.service.js';

/** 将 HTTP 与数据库异常转换成管理端信封或 OpenAI 错误，不回显内部异常。 */
@Catch()
export class ApiErrorFilter implements ExceptionFilter {
  /**
   * 统一处理请求失败；流已开始时只结束连接，避免追加无效 JSON。
   * @param exception 控制器、校验或数据库抛出的错误。
   * @param host Nest 当前 HTTP 上下文。
   * @returns 无返回值，写入安全错误响应。
   */
  catch(exception: unknown, host: ArgumentsHost): void {
    // request/response 来自当前 HTTP 适配器，用于区分管理协议与模型协议。
    const request = host.switchToHttp().getRequest<Request>();
    const response = host.switchToHttp().getResponse<Response>();
    if (response.headersSent) { response.end(); return; }
    // status/details 只允许显式 HTTP 错误对外展示，其他错误统一去敏。
    let status = exception instanceof HttpException ? exception.getStatus() : 500;
    let details = exception instanceof HttpException ? exception.getResponse() : { message: 'Internal server error' };
    if (typeof exception === 'object' && exception && 'code' in exception && exception.code === '23505') { status = 409; details = { message: 'Resource already exists' }; }
    // message/code 提供前端可展示的错误，不含 SQL、连接字符串或上游原文。
    let message = typeof details === 'string' ? details : (details as { message?: unknown }).message ?? 'Request failed';
    let code = typeof details === 'object' && details && 'code' in details ? details.code : status === 501 ? 'FEATURE_NOT_SUPPORTED' : 'REQUEST_FAILED';
    // routePath只取框架已匹配模板，覆盖合法尾斜杠/大小写别名；不以客户端prefix扩大refresh排除。
    const routePath=typeof request.route?.path==='string'?request.route.path:request.path;
    // dashboard只补管理端公开信号；refresh保留现有会话生命周期错误，模型/只读Key协议不借此转换。
    const dashboard=request.path.startsWith('/api/'),refresh=routePath==='/api/user/auth/refresh'||routePath==='/api/user/refresh';
    if(dashboard&&!refresh&&status===401&&code==='REQUEST_FAILED'&&(message==='Authentication required'||message==='Invalid access token')){code='AUTH_UNAUTHORIZED';message='Unauthorized, invalid access token';}
    // suppliedKey只读服务端异常显式字段；其余details/cause/请求正文不复制到响应。
    const suppliedKey=typeof details==='object'&&details&&Object.hasOwn(details,'message_key')?(details as{message_key?:unknown}).message_key:undefined;
    // verificationOperation 仅标记Go走writeSecurityOperationError的固定入口；消费proof的中间件无翻译字段。
    const verificationOperation = routePath === '/api/verify' || routePath === '/api/verify/methods';
    // translated 只增加已确认来源的公开翻译键，同名安全错误在消费入口保持原Go无key信封。
    const translated = dashboard && status < 500 && typeof message === 'string'
      && (suppliedKey === message || typeof code === 'string'
        && (code === 'AUTH_UNAUTHORIZED' || code === 'AUTH_INSUFFICIENT_PRIVILEGE'
          || verificationOperation && code.startsWith('SECURITY_'))) ? { message_key: message } : {};
    if (request.path.startsWith('/v1/') || request.path.startsWith('/pg/')) {
      response.status(status).json({ error: { message: Array.isArray(message) ? message.join('; ') : message, type: 'gateway_error', code } });
    } else if (exception instanceof AuthorizationPermissionDenied) {
      // 仅专用资源拒绝类型采用Go无code信封；不能用相同消息字符串误删其它Auth错误码。
      response.status(status).json(exception.getResponse());
    } else response.status(status).json({ success: false, message, code, ...translated });
  }
}
