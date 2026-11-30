/** 上游错误仅保留安全状态，绝不附带请求密钥、URL或响应正文。 */
export class UpstreamError extends Error {
  /** 上游 HTTP 状态；网络错误为502，超时为504。 */
  readonly status: number;
  /** true为明确HTTP失败，false表示结果未知，账务不能假定没有消耗。 */
  readonly responseReceived: boolean;
  /**
   * 创建去敏的出站错误。
   * @param status 上游状态或网关网络错误状态。
   * @param responseReceived 是否收到明确HTTP失败，默认false。
   * @returns 可安全交给Relay处理的错误。
   */
  constructor(status: number, responseReceived = false) {
    super(status === 504 ? 'Upstream request timed out' : 'Upstream request failed');
    this.name = 'UpstreamError'; this.status = status; this.responseReceived = responseReceived;
  }
}
