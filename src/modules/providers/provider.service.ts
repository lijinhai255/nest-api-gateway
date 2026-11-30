import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { UpstreamError } from './provider.errors.js';
import { applyChannelOptions, protocolBaseUrl } from './provider.options.js';
import { geminiRequest, geminiCompletion, geminiStream, readNativeJson } from './adapters/gemini/gemini.adapter.js';
export { UpstreamError } from './provider.errors.js';

/** 数据库渠道提供的上游配置，仅用于服务端出站请求。 */
export interface ProviderChannel {
  /** Go渠道类型：1 OpenAI、24 Gemini、26 Zhipu v4、45 VolcEngine；省略兼容旧OpenAI调用。 */
  type?: number;
  /** 渠道可服务分组，仅用于路由/诊断，不发给厂商。 */
  groups?: string[];
  /** 渠道系统提示词、思考展示等设置，来源为服务器持久配置。 */
  setting?: Record<string, unknown>;
  /** 厂商特有设置，保留Go配置并按已实现能力解释。 */
  settings?: Record<string, unknown>;
  /** root配置的生成参数覆盖；不允许改写模型/消息/最大预算。 */
  param_override?: Record<string, unknown>;
  /** OpenAI渠道服务端组织标识，不读取客户端请求头。 */
  openai_organization?: string;
  /** 管理员配置的上游 API 前缀，可包含 /v1；请求前校验主机白名单。 */
  base_url: string;
  /** 服务端保存的上游密钥，仅写入出站 Authorization 请求头。 */
  key: string;
  /** 对外模型名到上游模型名的映射；未配置的模型原样发送。 */
  model_mapping?: Record<string, string>;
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
  const allowedHosts = (process.env.CHANNEL_ALLOWED_HOSTS ?? 'api.openai.com,generativelanguage.googleapis.com,open.bigmodel.cn,api.z.ai,api.kimi.com,ark.cn-beijing.volces.com')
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
   * 在额度预留之前验证确定的本地配置与协议转换，不发网络请求、不改变输入。
   * @param channel 服务端冻结的渠道配置。
   * @param prepared 已应用渠道映射/覆盖的OpenAI标准请求体。
   * @returns 本地条件就绪后完成，未知网络结果仍只能由实际出站后判断。
   * @throws 白名单/URL错误503；协议不支持由转换器明确拒绝，均不消耗预留额度。
   */
  preflight(channel:ProviderChannel,prepared:Record<string,unknown>):void {
    try { validateBaseUrl(protocolBaseUrl(channel)); }
    catch { throw new ServiceUnavailableException('Upstream channel configuration is not ready'); }
    if(channel.type===24)geminiRequest(prepared);
  }

  /**
   * 将聊天请求发送到渠道，保留原始响应供 Relay 转发普通 JSON 或 SSE。
   * @param channel 服务端渠道配置，密钥不会写入异常文案。
   * @param body 已由 Relay 校验的客户端聊天请求；这里复制并转换模型和流选项。
   * @param signal 可选的客户端断开信号；省略时仍受上游超时限制。
   * @returns 上游原始 Response，其响应体保持流式读取。
   * @throws UpstreamError 上游失败、网络失败或超时；请求只执行一次。
   */
  async complete(channel: ProviderChannel, body: Record<string, unknown>, signal?: AbortSignal): Promise<Response> {
    // payload 先执行Go导入的参数操作/模型映射/系统指令，原始输入保持不变。
    const payload = applyChannelOptions(channel, body);
    if (channel.type === 24) {
      // model 只允许作为单个URL段，不能借模型名改变上游路径或查询。
      const model = String(payload.model).replace(/^models\//u, '');
      const response = await this.request(channel, '/models/' + encodeURIComponent(model) + (payload.stream === true ? ':streamGenerateContent?alt=sse' : ':generateContent'), signal, geminiRequest(payload));
      return payload.stream === true ? geminiStream(response, model, channel.setting?.thinking_to_content === true) : geminiCompletion(response, model, channel.setting?.thinking_to_content === true);
    }
    if (channel.type === 26) {
      if (typeof payload.top_p === 'number' && payload.top_p >= 1) payload.top_p = 0.99;
      if (typeof payload.stop === 'string') payload.stop = [payload.stop];
      if (payload.max_completion_tokens !== undefined) { payload.max_tokens = payload.max_completion_tokens; delete payload.max_completion_tokens; }
      delete payload.stream_options;
    } else if (payload.stream === true) {
      // options 保留已验证对象字段，并强制兼容厂商发送最终usage。
      const options = typeof payload.stream_options === 'object' && payload.stream_options !== null && !Array.isArray(payload.stream_options) ? payload.stream_options : {};
      payload.stream_options = { ...options, include_usage: true };
    }
    // Volc的bot模型使用独立bots路径，其余兼容API保留chat/completions。
    const endpoint = channel.type === 45 && typeof payload.model === 'string' && payload.model.startsWith('bot') && !protocolBaseUrl(channel).endsWith('/api/coding/v3') ? '/bots/chat/completions' : '/chat/completions';
    return this.request(channel, endpoint, signal, payload);
  }

  /**
   * 拉取渠道模型列表；最多读取 2 MiB，并按首次出现顺序保留唯一模型名。
   * @param channel 服务端渠道配置。
   * @param signal 可选客户端取消信号，省略时仅应用配置的超时。
   * @returns 有效的唯一模型 ID；上游空列表返回空数组。
   * @throws UpstreamError 响应超限、协议非法、网络失败或超时。
   */
  async listModels(channel: ProviderChannel, signal?: AbortSignal): Promise<string[]> {
    // ids 按首次出现顺序去重；每页和总模型数均有界，拒绝分页循环。
    const ids = new Set<string>();
    const pages = new Set<string>();
    let pageToken = '';
    for (let page = 0; page < 10; page++) {
      const suffix = pageToken ? '/models?pageToken=' + encodeURIComponent(pageToken) : '/models';
      const document = await readNativeJson(await this.request(channel, suffix, signal));
      const entries = channel.type === 24 ? document.models : document.data;
      if (!Array.isArray(entries) || entries.length > 10000) throw new UpstreamError(502);
      for (const entry of entries) {
        const value = entry && typeof entry === 'object' ? channel.type === 24 ? entry.name : entry.id : undefined;
        if (typeof value === 'string' && value.trim() && value.length <= 263) {
          const id = channel.type === 24 ? value.replace(/^models\//u, '') : value;
          if (id.length <= 256) ids.add(id);
        }
      }
      if (ids.size > 10000) throw new UpstreamError(502);
      if (channel.type !== 24 || !document.nextPageToken) return [...ids];
      if (typeof document.nextPageToken !== 'string' || document.nextPageToken.length > 2048 || pages.has(document.nextPageToken)) throw new UpstreamError(502);
      pageToken = document.nextPageToken; pages.add(pageToken);
    }
    throw new UpstreamError(502);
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
    const baseUrl = validateBaseUrl(protocolBaseUrl(channel));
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
        headers: { ...(channel.type === 24 ? { 'x-goog-api-key': channel.key } : { Authorization: `Bearer ${channel.key}` }), ...((channel.type === 1 || channel.type === undefined) && channel.openai_organization ? { 'OpenAI-Organization': channel.openai_organization } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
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
