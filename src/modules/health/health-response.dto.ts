/** 存活接口的返回结构，只描述 API 进程状态。 */
export interface HealthResponse {
  /** 固定为 ok，表示 HTTP 进程可接收请求，不代表依赖服务已就绪。 */
  status: 'ok';
  /** 固定服务标识，供本机启动验证和监控区分 API 进程。 */
  service: 'gateway-api';
}
