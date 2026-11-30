import { Injectable } from '@nestjs/common';

/** 数据库渠道提供的上游配置，仅用于服务端出站请求。 */
export interface ProviderChannel {
  /** 管理员配置的上游 API 前缀，可包含 /v1；请求前校验主机白名单。 */
  base_url: string;
  /** 服务端保存的上游密钥，仅写入出站 Authorization 请求头。 */
  key: string;
  /** 对外模型名到上游模型名的映射；未配置的模型原样发送。 */
  model_mapping?: Record<string, string>;
}

/** 上游错误使用固定文案，避免将 URL、响应正文和密钥带给调用方。 */
export class UpstreamError extends Error {
  /** 上游 HTTP 状态，网络错误为 502，超时为 504。 */
  readonly status: number;
  /** true 表示已收到明确 HTTP 失败响应；false 表示网络结果不确定，计费不得假定未消耗。 */
  readonly responseReceived: boolean;

  /**
   * 创建可安全反馈给 Relay 的错误。
   * @param status 上游状态或网关生成的网络错误状态。
   * @param responseReceived 是否收到明确的 HTTP 失败响应；默认 false，表示出站结果不确定。
   * @returns 新建的去敏错误。
   */
  constructor(status: number, responseReceived = false) {
    super(status === 504 ? 'Upstream request timed out' : 'Upstream request failed');
    this.name = 'UpstreamError';
    this.status = status;
    this.responseReceived = responseReceived;
  }
}

/**
 * 校验管理员填写的上游 URL，并移除末尾斜杠。
 * @param baseUrl 渠道配置中的原始 URL，只允许 http/https 和精确匹配的白名单主机。
 * @returns 可拼接 /chat/completions 或 /models 的 URL 前缀。
 * @throws Error URL 非法、含认证信息/查询/片段，或主机未获允许时抛出去敏错误。
 */
export function validateBaseUrl(baseUrl: string): string {
  // parsed 保存标准化 URL；原始问号和井号也拒绝，防止空查询/片段绕过约束。
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new Error('Invalid upstream base URL');
  }
  // allowedHosts 来自部署配置；省略时仅开放 OpenAI，空白配置不会开放任意主机。
  const allowedHosts = (process.env.CHANNEL_ALLOWED_HOSTS ?? 'api.openai.com')
    .split(',').map((host) => host.trim().toLowerCase()).filter(Boolean);
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password
    || baseUrl.includes('?') || baseUrl.includes('#') || !parsed.hostname
    || !allowedHosts.includes(parsed.hostname.toLowerCase())) {
    throw new Error('Invalid upstream base URL');
  }
  return parsed.href.replace(/\/+$/u, '');
}

/** OpenAI 兼容协议出站适配；不重试、不透传客户端认证头，不修改额度。 */
@Injectable()
export class ProviderService {
  /**
   * 将聊天请求发送到渠道，保留原始响应供 Relay 转发普通 JSON 或 SSE。
   * @param channel 服务端渠道配置，密钥不会写入异常文案。
   * @param body 已由 Relay 校验的客户端聊天请求；这里复制并转换模型和流选项。
   * @param signal 可选的客户端断开信号；省略时仍受上游超时限制。
   * @returns 上游原始 Response，其响应体保持流式读取。
   * @throws UpstreamError 上游失败、网络失败或超时；请求只执行一次。
   */
  async complete(channel: ProviderChannel, body: Record<string, unknown>, signal?: AbortSignal): Promise<Response> {
    // payload 是独立的上游请求副本，避免覆盖 Relay 后续用于计费的公开模型名。
    const payload = { ...body };
    if (typeof body.model === 'string' && channel.model_mapping
      && Object.hasOwn(channel.model_mapping, body.model)) {
      payload.model = channel.model_mapping[body.model];
    }
    if (body.stream === true) {
      // options 只保留对象字段，并强制上游发送流结束时的 usage。
      const options = typeof body.stream_options === 'object' && body.stream_options !== null
        && !Array.isArray(body.stream_options) ? body.stream_options : {};
      payload.stream_options = { ...options, include_usage: true };
    }
    return this.request(channel, '/chat/completions', signal, payload);
  }

  /**
   * 拉取渠道模型列表；最多读取 2 MiB，并按首次出现顺序保留唯一模型名。
   * @param channel 服务端渠道配置。
   * @param signal 可选客户端取消信号，省略时仅应用配置的超时。
   * @returns 有效的唯一模型 ID；上游空列表返回空数组。
   * @throws UpstreamError 响应超限、协议非法、网络失败或超时。
   */
  async listModels(channel: ProviderChannel, signal?: AbortSignal): Promise<string[]> {
    // response 的 body 延续 request 创建的取消和超时信号。
    const response = await this.request(channel, '/models', signal);
    // reader 按块读取而不是 response.json，防止超大模型列表耗尽内存。
    const reader = response.body?.getReader();
    if (!reader) throw new UpstreamError(502);
    // chunks 和 total 保存不超过 2 MiB 的响应数据及已累计字节数。
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        // chunk 是本次网络读取结果；done 为 true 表示完整响应结束。
        const chunk = await reader.read();
        if (chunk.done) break;
        total += chunk.value.byteLength;
        if (total > 2 * 1024 * 1024) {
          await reader.cancel();
          throw new UpstreamError(502);
        }
        chunks.push(chunk.value);
      }
      // document 是受字节上限保护的 OpenAI 模型响应；严格要求 data 数组。
      const document: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (typeof document !== 'object' || document === null || !('data' in document)
        || !Array.isArray(document.data) || document.data.length > 10_000) throw new UpstreamError(502);
      // ids 依据原始完整 ID 去重，忽略非字符串、空白及超过 256 字符的条目。
      const ids = new Set<string>();
      for (const entry of document.data) {
        if (typeof entry === 'object' && entry !== null && typeof entry.id === 'string'
          && entry.id.trim() && entry.id.length <= 256) ids.add(entry.id);
      }
      return [...ids];
    } catch (error) {
      if (error instanceof UpstreamError) throw error;
      throw new UpstreamError(error instanceof Error && error.name === 'TimeoutError' ? 504 : 502);
    } finally {
      reader.releaseLock();
    }
  }

  /**
   * 创建一次受超时和取消信号约束的上游请求；任何重定向都视为失败。
   * @param channel 已持久化的渠道配置，URL 在每次请求前重新检查白名单。
   * @param path 适配器固定的协议路径，不接受客户端任意路径。
   * @param signal 可选的客户端取消信号。
   * @param body POST 请求体；省略则 GET。
   * @returns 成功的原始响应，超时继续约束其响应体读取。
   * @throws UpstreamError HTTP 非成功、网络错误、取消或超时；无自动重试。
   */
  private async request(channel: ProviderChannel, path: string, signal?: AbortSignal, body?: Record<string, unknown>): Promise<Response> {
    // baseUrl 只来自经过精确主机校验的渠道配置。
    const baseUrl = validateBaseUrl(channel.base_url);
    // configuredTimeout 以毫秒读取部署参数，非法值回退到 60 秒。
    const configuredTimeout = Number(process.env.UPSTREAM_TIMEOUT_MS ?? 60_000);
    // timeout 使用 Node 原生信号，无需手动定时器且持续覆盖流式响应读取。
    const timeout = AbortSignal.timeout(Number.isSafeInteger(configuredTimeout) && configuredTimeout > 0
      && configuredTimeout <= 2_147_483_647 ? configuredTimeout : 60_000);
    // combined 在客户端取消或上游超时中的任一条件发生时中断网络请求。
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      // response 仅使用这里构造的 Authorization/Content-Type，绝不转发管理请求头与 Cookie。
      const response = await fetch(`${baseUrl}${path}`, {
        method: body ? 'POST' : 'GET',
        headers: { Authorization: `Bearer ${channel.key}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
        redirect: 'error',
        signal: combined,
      });
      if (!response.ok) {
        // 上游错误正文直接取消，不读取、不记录，从而不会超出 64 KiB 错误预算。
        await response.body?.cancel().catch(() => undefined);
        throw new UpstreamError(response.status, true);
      }
      return response;
    } catch (error) {
      if (error instanceof UpstreamError) throw error;
      throw new UpstreamError(timeout.aborted ? 504 : 502);
    }
  }
}
