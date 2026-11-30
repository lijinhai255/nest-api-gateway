import { Controller, Get } from '@nestjs/common';
import type { HealthResponse } from './health-response.dto.js';

/** 对外提供进程存活检查；数据库与队列就绪检查需在接入后另行实现。 */
@Controller('health')
export class HealthController {
  /**
   * 读取 API 进程存活状态，无外部服务调用和数据修改。
   * @returns 固定的 API 存活标记，不代表厂商或基础设施可用。
   */
  @Get('live')
  getLiveness(): HealthResponse {
    return { status: 'ok', service: 'gateway-api' };
  }
}
