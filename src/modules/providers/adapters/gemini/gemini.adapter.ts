import { randomUUID } from 'node:crypto';
import { UpstreamError } from '../../provider.errors.js';

/** Gemini原生响应对象，只在适配器内部处理并转换为OpenAI协议。 */
type NativeDocument = Record<string, unknown>;

/**
 * 将纯文本OpenAI消息和采样选项转换为Gemini原生请求。
 * @param body 已经过渠道配置转换的OpenAI请求。
 * @returns contents/systemInstruction/generationConfig组成的原生请求体。
 * @throws UpstreamError 消息结构不合法时不发出网络请求。
 */
export function geminiRequest(body: Record<string, unknown>): NativeDocument {
  // system 与contents分别保存系统指令和用户/模型对话，避免把system当成user发送。
  const system: { text: string }[] = [];
  const contents: { role: string; parts: { text: string }[] }[] = [];
  if (!Array.isArray(body.messages)) throw new UpstreamError(502);
  for (const entry of body.messages) {
    // message 来自Relay文本消息白名单，原生协议只接受字符串content。
    const message = entry as Record<string, unknown>;
    if (!message || typeof message.content !== 'string') throw new UpstreamError(502);
    if (message.role === 'system' || message.role === 'developer') system.push({ text: message.content });
    else contents.push({ role: message.role === 'assistant' ? 'model' : 'user', parts: [{ text: message.content }] });
  }
  // generationConfig 仅包含当前纯文本API已支持且有原生等价项的参数。
  const generationConfig: NativeDocument = {};
  for (const [openai, native] of [['temperature', 'temperature'], ['top_p', 'topP'], ['top_k', 'topK'], ['frequency_penalty', 'frequencyPenalty'], ['presence_penalty', 'presencePenalty'], ['seed', 'seed']] as const) if (body[openai] !== undefined) generationConfig[native] = body[openai];
  if (body.max_tokens !== undefined || body.max_completion_tokens !== undefined) generationConfig.maxOutputTokens = body.max_completion_tokens ?? body.max_tokens;
  if (body.stop !== undefined) generationConfig.stopSequences = typeof body.stop === 'string' ? [body.stop] : body.stop;
  if (body.thinking && typeof body.thinking === 'object' && (body.thinking as NativeDocument).type === 'disabled') generationConfig.thinkingConfig = { thinkingBudget: 0 };
  return { contents, ...(system.length ? { systemInstruction: { parts: system } } : {}), ...(Object.keys(generationConfig).length ? { generationConfig } : {}) };
}

/**
 * 只映射完整原生usage，推理token计入输出，缺少元数据时返回undefined以保留对账语义。
 * @param value Gemini原生usageMetadata。
 * @returns OpenAI token用量，缺失/不一致/非安全整数时不猜测费用。
 */
function usageFrom(value: unknown): NativeDocument | undefined {
  if (!value || typeof value !== 'object') return undefined;
  // metadata/prompt/output 都来自厂商计数，不根据文本长度进行虚构估计。
  const metadata = value as NativeDocument;
  const prompt = metadata.promptTokenCount;
  const candidates = metadata.candidatesTokenCount;
  const thoughts = metadata.thoughtsTokenCount ?? 0;
  if (!Number.isSafeInteger(prompt) || Number(prompt) < 0 || !Number.isSafeInteger(candidates) || Number(candidates) < 0 || !Number.isSafeInteger(thoughts) || Number(thoughts) < 0) return undefined;
  const output = Number(candidates) + Number(thoughts);
  if (!Number.isSafeInteger(output) || !Number.isSafeInteger(Number(prompt) + output)) return undefined;
  return { prompt_tokens: prompt, completion_tokens: output, total_tokens: Number(prompt) + output, completion_tokens_details: { reasoning_tokens: thoughts }, ...(Number.isSafeInteger(metadata.cachedContentTokenCount) ? { prompt_tokens_details: { cached_tokens: metadata.cachedContentTokenCount } } : {}) };
}

/**
 * 将厂商结束标记转换为OpenAI结束原因。
 * @param reason Gemini finishReason。
 * @returns OpenAI stop/length/content_filter；未结束返回null。
 */
function finishReason(reason: unknown): string | null {
  if (!reason || reason === 'FINISH_REASON_UNSPECIFIED') return null;
  return reason === 'STOP' ? 'stop' : reason === 'MAX_TOKENS' ? 'length' : 'content_filter';
}

/**
 * 转换一个Gemini候选内容，区分正常输出与思考文本。
 * @param candidate 原生候选对象。
 * @param thinkingToContent true时思考文本进入content，false时进入reasoning_content。
 * @returns OpenAI消息/增量字段。
 */
function messageFrom(candidate: NativeDocument, thinkingToContent: boolean): NativeDocument {
  // content/reasoning 只收集文本parts，禁止将工具/二进制响应伪装为文本。
  let content = '';
  let reasoning = '';
  const nativeContent = candidate.content as NativeDocument | undefined;
  for (const part of (nativeContent?.parts ?? []) as NativeDocument[]) {
    if (typeof part.text !== 'string') continue;
    if (part.thought === true && !thinkingToContent) reasoning += part.text; else content += part.text;
  }
  return { ...(content ? { content } : {}), ...(reasoning ? { reasoning_content: reasoning } : {}) };
}

/**
 * 有界读取非流式厂商响应，避免原生转换前无限缓冲。
 * @param response 已获得的成功HTTP响应。
 * @param maximum 本次允许的字节数，默认2MiB。
 * @returns 解析后的JSON对象。
 * @throws UpstreamError 响应过大、非JSON对象、网络中断或原生错误响应。
 */
export async function readNativeJson(response: Response, maximum = 2 * 1024 * 1024): Promise<NativeDocument> {
  // reader/chunks/size 保持有界缓冲，并沿用出站fetch的超时与取消信号。
  const reader = response.body?.getReader();
  if (!reader) throw new UpstreamError(502);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > maximum) { await reader.cancel(); throw new UpstreamError(502); }
      chunks.push(chunk.value);
    }
    const document: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!document || typeof document !== 'object' || Array.isArray(document) || 'error' in document) throw new UpstreamError(502);
    return document as NativeDocument;
  } catch (error) { if (error instanceof UpstreamError) throw error; throw new UpstreamError(502); }
  finally { reader.releaseLock(); }
}

/**
 * 将原生Gemini普通响应转换为OpenAI completion，仅附带真实存在的usage。
 * @param response Gemini成功HTTP响应。
 * @param model 请求映射后的上游模型名。
 * @param thinkingToContent 可选思考文本展示设置，默认false。
 * @returns 可供现有Relay直接转发和计费的Response。
 */
export async function geminiCompletion(response: Response, model: string, thinkingToContent = false): Promise<Response> {
  // document 是有界的原生响应；没有候选时仅允许厂商明确的安全拦截。
  const document = await readNativeJson(response);
  const candidates = Array.isArray(document.candidates) ? document.candidates as NativeDocument[] : [];
  if (!candidates.length && !(document.promptFeedback as NativeDocument | undefined)?.blockReason) throw new UpstreamError(502);
  const usage = usageFrom(document.usageMetadata);
  return Response.json({ id: typeof document.responseId === 'string' ? document.responseId : `chatcmpl-${randomUUID()}`, object: 'chat.completion', created: Math.floor(Date.now() / 1000), model,
    choices: candidates.length ? candidates.map((candidate, index) => ({ index: candidate.index ?? index, message: { role: 'assistant', content: '', ...messageFrom(candidate, thinkingToContent) }, finish_reason: finishReason(candidate.finishReason) })) : [{ index: 0, message: { role: 'assistant', content: '' }, finish_reason: 'content_filter' }], ...(usage ? { usage } : {}) });
}

/**
 * 将原生SSE逐事件转换为OpenAI流；保留背压、取消、真实usage和中断语义。
 * @param response Gemini streamGenerateContent成功响应。
 * @param model 映射后的厂商模型名。
 * @param thinkingToContent 是否把思考文本合入content，默认false。
 * @returns OpenAI SSE Response；没有finishReason的截断流不会伪造[DONE]。
 */
export function geminiStream(response: Response, model: string, thinkingToContent = false): Response {
  if (!response.body) throw new UpstreamError(502);
  // id/created 固定在整个流生命周期内；decoder/buffer/dataLines 处理跨网络块和多行SSE。
  const id = `chatcmpl-${randomUUID()}`;
  const created = Math.floor(Date.now() / 1000);
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = '';
  let dataLines: string[] = [];
  let finished = false;
  let latestUsage: NativeDocument | undefined;
  /** 将单条原生事件转换为OpenAI帧；错误只使用去敏异常。 */
  const emit = (controller: TransformStreamDefaultController<Uint8Array>) => {
    if (!dataLines.length) return;
    const json = dataLines.join('\n'); dataLines = [];
    if (json === '[DONE]') return;
    // document 解析失败时只抛通用错误，SyntaxError本身可能携带厂商响应原文。
    let document: NativeDocument;
    try { document = JSON.parse(json) as NativeDocument; } catch { throw new UpstreamError(502); }
    if (!document || typeof document !== 'object' || Array.isArray(document) || document.error) throw new UpstreamError(502);
    const candidates = Array.isArray(document.candidates) ? document.candidates as NativeDocument[] : [];
    const choices = candidates.map((candidate, index) => {
      const reason = finishReason(candidate.finishReason); if (reason) finished = true;
      return { index: candidate.index ?? index, delta: messageFrom(candidate, thinkingToContent), finish_reason: reason };
    });
    // 新增正文/思考token使早期计数失效；同帧有效usage随后可成为覆盖全部内容的新候选。
    if (choices.some(choice => Object.values(choice.delta).some(value => typeof value === 'string' && value.length > 0))) latestUsage = undefined;
    // 厂商显式提供的非法最新计数也必须替换旧候选，不能在flush时把旧usage重排到新内容之后。
    if (document.usageMetadata !== undefined && document.usageMetadata !== null) latestUsage = usageFrom(document.usageMetadata);
    if (choices.length) controller.enqueue(encoder.encode(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model, choices })}\n\n`));
  };
  /** 按SSE空行边界取事件，单个未完成事件最多2MiB。 */
  const consume = (controller: TransformStreamDefaultController<Uint8Array>) => {
    if (buffer.length > 2 * 1024 * 1024) throw new UpstreamError(502);
    while (buffer.includes('\n')) {
      const index = buffer.indexOf('\n'); const line = buffer.slice(0, index).replace(/\r$/u, ''); buffer = buffer.slice(index + 1);
      if (!line) emit(controller); else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
      if (dataLines.length > 1024 || dataLines.reduce((size, line) => size + line.length, 0) > 2 * 1024 * 1024) throw new UpstreamError(502);
    }
  };
  // transform 以pipeThrough连接原始fetch流，消费者取消会传播到上游网络。
  const transform = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) { buffer += decoder.decode(chunk, { stream: true }); consume(controller); },
    flush(controller) {
      buffer += decoder.decode(); if (buffer) buffer += '\n'; consume(controller); emit(controller);
      if (latestUsage) controller.enqueue(encoder.encode(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model, choices: [], usage: latestUsage })}\n\n`));
      if (finished) controller.enqueue(encoder.encode('data: [DONE]\n\n'));
    },
  });
  return new Response(response.body.pipeThrough(transform), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}
