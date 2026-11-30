import { Injectable, NotImplementedException, ServiceUnavailableException } from '@nestjs/common';
import { UpstreamError } from './provider.errors.js';
import { applyChannelContext, applyParameterOverrides, protocolBaseUrl } from './provider.options.js';
import { geminiRequest, geminiCompletion, geminiStream, readNativeJson } from './adapters/gemini/gemini.adapter.js';
import { assertChatCapabilities } from './adapters/openai/chat-protocol.js';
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

/** PreparedCompletion是协议转换后的真实wire快照；上下文已经注入，发送不能再次applyChannelOptions。 */
export interface PreparedCompletion {
  /** 服务端渠道与凭证，不能交给插件上下文或序列化给客户端。 */ channel: ProviderChannel;
  /** 适配后的实际厂商JSON，插件stage及报价读取同一最终内容。 */ body: Record<string, unknown>;
  /** 固定映射模型，仅用于协议路径/响应转换，不接受outbound修改。 */ model: string;
  /** 固定协议路径，未暴露为插件效果能力。 */ path: string;
  /** 固定客户端是否请求SSE。 */ stream: boolean;
}
/** 业务头效果只允许非身份/认证/连接字段；不直接透传客户端头。 */
export interface ProviderHeaders { /** 经过效果验证的业务头set。 */ set: Record<string, string>; /** 经过效果验证的业务头remove。 */ remove: string[] }
/** protectedBusinessHeaders与请求插件的保护边界一致，发送边界再次检查以防内部调用绕过。 */
const protectedBusinessHeaders = new Set(['authorization','proxy-authorization','cookie','set-cookie','host','content-length','content-type','connection','transfer-encoding','upgrade','trailer','te','x-api-key','api-key','x-goog-api-key','openai-organization','x-auth-session','new-api-user','x-forwarded-for','x-real-ip']);
/** @param name 服务端插件效果头名。 @returns 规范安全头名；非法/认证头在fetch前明确拒绝。 */
function businessHeader(name: string): string { if (!/^[!#$%&'*+.^_`|~\da-z-]+$/iu.test(name) || protectedBusinessHeaders.has(name.toLowerCase()) || /^(?:sec-|proxy-)/iu.test(name)) throw new ServiceUnavailableException('Upstream business header capability is invalid'); return name; }
/** @param patch 已合并的所有实例业务头。 @returns 发送前完整检查，避免合法单实例累加超限后在reserve之后失败。 */
function validateBusinessHeaders(patch?: ProviderHeaders): void { if (!patch) return; if (!patch.set || !Array.isArray(patch.remove) || Object.keys(patch.set).length + patch.remove.length > 64) throw new ServiceUnavailableException('Upstream business headers exceed limits'); for (const name of patch.remove) businessHeader(name); for (const [name, value] of Object.entries(patch.set)) { businessHeader(name); if (typeof value !== 'string' || value.length > 8192 || /[\r\n\0]/u.test(value)) throw new ServiceUnavailableException('Upstream business header value is invalid'); } }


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
    assertChatCapabilities(channel.type, prepared);
    try { validateBaseUrl(protocolBaseUrl(channel)); }
    catch { throw new ServiceUnavailableException('Upstream channel configuration is not ready'); }
    if(channel.type===24)geminiRequest(prepared);
  }

  /**
   * 把已映射且只注入一次系统提示的客户端体转换成真实厂商体，不执行渠道param override。
   * @param channel 服务端渠道快照。
   * @param body request阶段后的OpenAI体，调用方已applyChannelContext。
   * @returns 可供late ingress/outbound读取和修改的实际协议JSON，无网络/账务副作用。
   */
  prepare(channel: ProviderChannel, body: Record<string, unknown>): PreparedCompletion {
    assertChatCapabilities(channel.type, body);
    const payload = structuredClone(body); const stream = payload.stream === true;
    const model = channel.type === 24 ? String(payload.model).replace(/^models\//u, '') : String(payload.model);
    let wire = payload; let path: string;
    if (channel.type === 24) { if (payload.reasoning_effort !== undefined) { if (payload.reasoning_effort !== 'none') throw new NotImplementedException('This native reasoning effort is unsupported'); payload.thinking = { type: 'disabled' }; delete payload.reasoning_effort; } wire = geminiRequest(payload); path = '/models/' + encodeURIComponent(model) + (stream ? ':streamGenerateContent?alt=sse' : ':generateContent'); }
    else {
      if (channel.type === 26) { if (typeof payload.top_p === 'number' && payload.top_p >= 1) payload.top_p = 0.99; if (typeof payload.stop === 'string') payload.stop = [payload.stop]; if (payload.max_completion_tokens !== undefined) { payload.max_tokens = payload.max_completion_tokens; delete payload.max_completion_tokens; } delete payload.stream_options; }
      else if (stream) { const options = typeof payload.stream_options === 'object' && payload.stream_options !== null && !Array.isArray(payload.stream_options) ? payload.stream_options : {}; payload.stream_options = { ...options, include_usage: true }; }
      path = channel.type === 45 && model.startsWith('bot') && !protocolBaseUrl(channel).endsWith('/api/coding/v3') ? '/bots/chat/completions' : '/chat/completions';
    }
    return { channel, body: wire, model, path, stream };
  }

  /**
   * 原Go渠道覆盖位于outbound之后，应用一次并保留此前native JSON修改。
   * @param prepared 已适配且经过outbound的快照。
   * @returns 最后覆盖后的独立wire体；不重复模型/系统提示注入。
   */
  applyOverrides(prepared: PreparedCompletion): PreparedCompletion {
    const body = applyParameterOverrides(prepared.channel, prepared.body, prepared.channel.type === 24);
    // Zhipu原生兼容约束也覆盖root参数最终值；不删除任何文本或改写已固定最大输出。
    if (prepared.channel.type === 26) { if (typeof body.top_p === 'number' && body.top_p >= 1) body.top_p = 0.99; if (typeof body.stop === 'string') body.stop = [body.stop]; }
    return { ...prepared, body };
  }

  /**
   * 在reserve之前验证最终固定网络配置；不会把Gemini native体再转一次。
   * @param prepared egress之后实际将发送的厂商快照。
   * @returns 本地配置检查完成；没有网络副作用。
   */
  preflightPrepared(prepared: PreparedCompletion, headers?: ProviderHeaders): void { assertChatCapabilities(prepared.channel.type, prepared.body); validateBusinessHeaders(headers); try { validateBaseUrl(protocolBaseUrl(prepared.channel)); } catch { throw new ServiceUnavailableException('Upstream channel configuration is not ready'); } }

  /**
   * 只发送已经报价的实际厂商体，不重新映射/注入/覆盖；仅认证头来自宿主渠道。
   * @param prepared egress和预检完成后的真实wire快照。
   * @param signal 客户端取消/本地策略停止信号。
   * @param headers 可选受保护的业务头效果，不读取客户端认证头。
   * @returns 原始OpenAI或从Gemini原生转换的JSON/SSE响应，保留真实usage。
   */
  async completePrepared(prepared: PreparedCompletion, signal?: AbortSignal, headers?: ProviderHeaders): Promise<Response> {
    this.preflightPrepared(prepared, headers);
    const response = await this.request(prepared.channel, prepared.path, signal, prepared.body, headers);
    if (prepared.channel.type === 24) return prepared.stream ? geminiStream(response, prepared.model, prepared.channel.setting?.thinking_to_content === true) : geminiCompletion(response, prepared.model, prepared.channel.setting?.thinking_to_content === true);
    return response;
  }

  /**
   * 兼容渠道测试/其它原调用：上下文、原生转换与参数覆盖各执行一次。
   * @param channel 服务端渠道配置。
   * @param body 原OpenAI请求，不会原地修改。
   * @param signal 可选取消信号。
   * @returns 与原complete相同的实际厂商响应，没有自动重试。
   */
  async complete(channel: ProviderChannel, body: Record<string, unknown>, signal?: AbortSignal): Promise<Response> { return this.completePrepared(this.applyOverrides(this.prepare(channel, applyChannelContext(channel, body))), signal); }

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
   * @param patch 可选已验证业务头效果，保护头在发送前再次拒绝。
   * @returns 成功的原始响应，超时继续约束其响应体读取。
   * @throws UpstreamError HTTP 非成功、网络错误、取消或超时；无自动重试。
   */
  private async request(channel: ProviderChannel, path: string, signal?: AbortSignal, body?: Record<string, unknown>, patch?: ProviderHeaders): Promise<Response> {
    // baseUrl 只来自经过精确主机校验的渠道配置。
    const baseUrl = validateBaseUrl(protocolBaseUrl(channel));
    // configuredTimeout 以毫秒读取部署参数，非法值回退到 60 秒。
    const configuredTimeout = Number(process.env.UPSTREAM_TIMEOUT_MS ?? 60_000);
    // timeout 使用 Node 原生信号，无需手动定时器且持续覆盖流式响应读取。
    const timeout = AbortSignal.timeout(Number.isSafeInteger(configuredTimeout) && configuredTimeout > 0
      && configuredTimeout <= 2_147_483_647 ? configuredTimeout : 60_000);
    // combined 在客户端取消或上游超时中的任一条件发生时中断网络请求。
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    // headers由宿主凭证和已验证业务补丁组成；在fetch之前拒绝认证/连接头覆盖。
    const headers = new Headers({ ...(channel.type === 24 ? { 'x-goog-api-key': channel.key } : { Authorization: `Bearer ${channel.key}` }), ...((channel.type === 1 || channel.type === undefined) && channel.openai_organization ? { 'OpenAI-Organization': channel.openai_organization } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) });
    validateBusinessHeaders(patch);
    if (patch) {
      if (!patch.set || !Array.isArray(patch.remove) || Object.keys(patch.set).length + patch.remove.length > 64) throw new ServiceUnavailableException('Upstream business headers exceed limits');
      for (const name of patch.remove) headers.delete(businessHeader(name));
      for (const [name, value] of Object.entries(patch.set)) { if (typeof value !== 'string' || value.length > 8192 || /[\r\n\0]/u.test(value)) throw new ServiceUnavailableException('Upstream business header value is invalid'); headers.set(businessHeader(name), value); }
    }
    try {
      // response 仅使用这里构造的 Authorization/Content-Type，绝不转发管理请求头与 Cookie。
      const response = await fetch(`${baseUrl}${path}`, {
        method: body ? 'POST' : 'GET',
        headers,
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
