import { ApiProperty } from '@nestjs/swagger';

/** 存活接口的返回结构，只描述 API 进程状态。 */
export class HealthResponse {
  /** 固定为 ok，表示 HTTP 进程可接收请求，不代表依赖服务已就绪。 */
  @ApiProperty({ enum: ['ok'], example: 'ok', description: 'HTTP 进程可接收请求，不代表外部依赖就绪。' })
  status!: 'ok';
  /** 固定服务标识，供本机启动验证和监控区分 API 进程。 */
  @ApiProperty({ enum: ['gateway-api'], example: 'gateway-api', description: '当前 API 服务标识。' })
  service!: 'gateway-api';
}
