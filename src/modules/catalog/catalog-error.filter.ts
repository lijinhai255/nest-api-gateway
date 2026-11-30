import { Catch, HttpException, type ArgumentsHost } from '@nestjs/common';
import { ApiErrorFilter } from '../../common/api-error.filter.js';

/** 保留Go供应商引用冲突的顶层reference_counts，其余异常复用安全全局格式。 */
@Catch()
export class CatalogErrorFilter extends ApiErrorFilter {
  /**
   * 只额外透传本模块显式构造的引用计数，不回显数据库内部错误。
   * @param error 控制器/服务异常。
   * @param host 当前HTTP上下文。
   * @returns 写入最终错误响应。
   */
  override catch(error: unknown, host: ArgumentsHost): void {
    if (error instanceof HttpException) {
      const details = error.getResponse();
      if (typeof details === 'object' && details && 'reference_counts' in details && 'code' in details && details.code === 'VENDOR_REFERENCED') { host.switchToHttp().getResponse().status(error.getStatus()).json(details); return; }
    }
    super.catch(error, host);
  }
}
