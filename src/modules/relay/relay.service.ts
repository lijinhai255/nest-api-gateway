import { Injectable, HttpException, BadRequestException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { once } from 'node:events';
import { AuthService } from '../auth/auth.service.js';
import { ApiKeysService } from '../api-keys/api-keys.service.js';
import { ChannelService } from '../channels/channel.service.js';
import { ProviderService, UpstreamError } from '../providers/provider.service.js';
import { ModelsService } from '../models/models.service.js';
import { BillingService, type TokenUsage } from '../billing/billing.service.js';
import { parseChat } from './chat.input.js';
import { PerformanceService } from '../observability/performance.service.js';
import { PricingService } from '../pricing/pricing.service.js';
import { validatedUsage } from '../pricing/pricing.engine.js';
import { applyChannelContext } from '../providers/provider.options.js';
import { RequestProcessingService } from '../request-processing/request-processing.service.js';
import { checkedStage, validateWireRequest, RequestPolicyError } from './request-policy.js';
import { nonstreamReply, OpenAIReplyStream } from './reply-adapter.js';
import { readSseFrames } from './sse-reader.js';
import { ToolStreamState, validateCompletionTools } from './completion-protocol.js';
import { ToolPricingPolicyService } from './tool-pricing-policy.service.js';

/**
 * 只接受上游完整、受界限约束的 token 数，不把缺失值补零。
 * @param value 上游 JSON 或 SSE 中的 usage 字段。
 * @returns 有效用量；缺失或非法返回 undefined，交由账务保留预算。
 */
function readUsage(value: unknown): TokenUsage | undefined {
  try { return validatedUsage(value); }
  catch { return undefined; }
}

/**
 * 固定Go Header.Get语义的入场头：每个名称只取第一值并trim，不使用出站业务补丁。
 * @param req 原HTTP请求；真实Node请求优先使用headersDistinct，合成边界回退headers。
 * @returns 只在本请求内使用的冻结标量，不持久化原头值；价格编译器仍拒绝敏感凭证路径。
 */
function freezeBillingHeaders(req:Request):Record<string,string>{
  // original来自原始头多值视图；pairs只保留有首值的名称，避免默认空值伪造字段存在性。
  const original=req.headersDistinct??req.headers;const pairs:[string,string][]=[];
  for(const [name,value]of Object.entries(original)){const first=Array.isArray(value)?value[0]:value;if(typeof first==='string')pairs.push([name.trim().toLowerCase(),first.trim()]);}
  return Object.fromEntries(pairs);
}

/** 同步/SSE 请求的唯一编排入口，严格隔离会话与 API Key，先预留再调用。 */
@Injectable()
export class RelayService {
  /**
   * 注入认证、渠道、协议、模型费率与账务服务。
   * @param auth Playground 的管理会话认证。
   * @param keys SDK 的 API Key 认证。
   * @param channels 模型路由及渠道状态。
   * @param providers 受白名单限制的出站请求。
   * @param models 模型收费规则。
   * @param billing 预算预留和幂等结算。
   * @param performance 只记录真实上游观测，不修改财务。
   * @param pricing Go十进制/缓存/按次费率及出站前价格快照。
   * @param processing 真实固定实例/源码计划，所有适用hook在出站前检查。
   * @param toolPricing 未迁移自定义函数按次收费时的真实配置准入，不能缺省伪装成免费。
   */
  constructor(private readonly auth: AuthService, private readonly keys: ApiKeysService, private readonly channels: ChannelService, private readonly providers: ProviderService, private readonly models: ModelsService, private readonly billing: BillingService, private readonly performance: PerformanceService, private readonly pricing: PricingService, private readonly processing: RequestProcessingService, private readonly toolPricing: ToolPricingPolicyService) {}

  /**
   * 处理完整聊天调用；取消传播到上游，所有结束路径都执行一次幂等账务收尾。
   * @param req HTTP 请求，含 body 和对应端点的凭证。
   * @param response 写入原始 OpenAI JSON/SSE 的响应，不使用管理端信封。
   * @param playground true 使用管理会话，false 只允许 sk- API Key。
   * @returns 响应结束后完成；协议失败按 HTTP 或流内错误反馈。
   */
  async handle(req: Request, response: Response, playground: boolean): Promise<void> {
    // cancellation 在首个异步鉴权之前建立，覆盖等待数据库预留期间的客户端断开。
    const cancellation = new AbortController();
    const onClose = () => { if (!response.writableEnded) cancellation.abort(); };
    response.on('close', onClose);
    if (response.destroyed) cancellation.abort();
    try { await this.dispatch(req, response, playground, cancellation); }
    finally { response.off('close', onClose); cancellation.abort(); }
  }

  /**
   * 在已建立的取消范围中完成授权、预算与上游处理。
   * @param req 原始聊天请求。
   * @param response 下游响应。
   * @param playground 是否采用管理会话鉴权。
   * @param cancellation 从入口即监听客户端断开的取消控制器。
   * @returns 调用与账务收尾完成后兑现。
   */
  private async dispatch(req: Request, response: Response, playground: boolean, cancellation: AbortController): Promise<void> {
    // parsed 先约束输入与最大输出，identity 决定真实付费用户及可用组。
    let parsed = parseChat(req.body);
    // originalOutputBudget固定客户端已授权最大输出；任何插件重写均不能扩大预留边界。
    const originalOutputBudget = parsed.outputBudget;
    // incomingBody只在初始校验通过后复制原JSON，保留缺省字段/group存在性；报价头在首个await前冻结。
    const incomingBody:Record<string,unknown>=structuredClone(req.body);
    const admissionHeaders=freezeBillingHeaders(req);
    const session = playground ? await this.auth.requireUser(req) : undefined;
    const identity = session ? { ...session, keyId: undefined, group: parsed.group ?? session.user.group } : await this.keys.authenticate(req, parsed.model);
    await this.models.assertGroup(identity.user.group, identity.group);
    // plan固定本请求配置/源码；早期ingress只取得用户/组上下文，绝不接触渠道认证。
    const plan = await this.processing.prepare({ format: 'openai', path: req.path, model: parsed.model, group: identity.group, body: incomingBody, user: { id: identity.user.id, username: identity.user.username } });
    const ingress = checkedStage(await plan.run('ingress'));
    // Go仅early ingress回写BodyStorage；后续映射/转换/late/outbound不能改变表达式param事实。
    const billingBody=structuredClone(ingress.body);
    parsed = parseChat(ingress.body);
    if (parsed.outputBudget > originalOutputBudget) throw new BadRequestException('Request plugins cannot increase the output token limit');
    // prepared 只在内存复现渠道系统提示词/参数转换，不调用上游；预算必须包含注入文本。
    const channel = await this.channels.select(parsed.model, identity.group);
    // mapped只注入一次模型/系统上下文；request阶段读取已映射客户端体，然后才转换原生JSON。
    const mapped = applyChannelContext(channel, parsed.body);
    const bound = channel.setting?.request_plugins ?? [];
    if (!Array.isArray(bound) || bound.some((id) => typeof id !== 'string')) throw new BadRequestException('Invalid channel request plugin bindings');
    const pluginChannel = { id: channel.id, type: channel.type ?? 1, bound: bound as string[], upstreamModel: String(mapped.model) };
    const requested = checkedStage(await plan.run('request', mapped, pluginChannel));
    if (requested.reasoning_effort !== undefined) requested.body.reasoning_effort = requested.reasoning_effort;
    let prepared = this.providers.prepare(channel, requested.body);
    const late = checkedStage(await plan.run('ingress', prepared.body, pluginChannel, true));
    const outbound = checkedStage(await plan.run('outbound', late.body, pluginChannel));
    prepared = this.providers.applyOverrides({ ...prepared, body: outbound.body });
    const egress = checkedStage(await plan.run('egress', prepared.body, pluginChannel));
    prepared = { ...prepared, body: egress.body };
    // replies只固定真实匹配实例，不在出站前执行回复hook；Config视图故障仍能在预留前发现。
    const replies = plan.replySession(pluginChannel,cancellation.signal);
    this.providers.preflightPrepared(prepared, egress.headers);
    const { promptBudget, outputBudget } = validateWireRequest(prepared, originalOutputBudget);
    // 自定义工具按次费尚未迁移，正价配置在任何OpenAI预留/出站前拒绝，覆盖未声明的返回调用名。
    await this.toolPricing.assertSupported(channel.type);
    // token预算仍覆盖最终wire，表达式事实单独固定Go early-ingress输入；持久快照不保存正文/认证头。
    const snapshot = await this.pricing.snapshot(parsed.model, identity.group, identity.user.group);
    const quote = this.pricing.quote(snapshot, { promptTokens: promptBudget, maxOutputTokens: outputBudget, request: { body: billingBody, headers: admissionHeaders } });
    if (cancellation.signal.aborted) return;
    const reservation = await this.billing.reserve({ userId: identity.user.id, keyId: identity.keyId, channelId: channel.id, model: parsed.model, amount: quote.amount, priceSnapshot: quote.snapshot, groupName: identity.group, stream: parsed.body.stream === true, logIdentity: { source_username: identity.user.username, source_token_name: 'keyName' in identity ? identity.keyName : '' } });
    if (cancellation.signal.aborted) {
      // 上游尚未调用，等待预留期间的断开可以明确全额退回，不产生未知费用。
      await this.billing.finalize(reservation.requestId, 'failure', undefined, 0);
      await this.performance.recordPerformance(reservation.requestId, { outcome: 'ignored', group: identity.group }).catch(() => undefined);
      replies.finish();
      await replies.close();
      await this.processing.record(reservation.requestId, plan).catch(() => undefined);
      return;
    }
    // started 记录实际开始准备上游调用的时刻，用于用量耗时展示。
    const started = Date.now();
    response.setHeader('X-Request-Id', reservation.requestId);
    // usage 完整读到之前保持 undefined；upstreamStarted 区分出站前/后的不确定失败。
    let usage: TokenUsage | undefined;
    // usageConfirmed 只有完整 JSON 或 SSE 终态验证后才为 true，中途候选 usage 不能触发结算。
    let usageConfirmed = false;
    // firstContentAt只在实际内容帧出现时赋值，usage/心跳帧不能伪造首token。
    let firstContentAt: number | undefined;
    // upstreamCompletedAt冻结网络结束时刻，数据库结算时间不计入生成耗时。
    let upstreamCompletedAt: number | undefined;
    // streamStarted表示已进入合法SSE响应；即使文本全在hold，也应以SSE策略错误结束。
    let streamStarted = false;
    try {
      // upstream 只向白名单渠道发起一次调用，不因连接中断自动重试。
      const upstream = await this.providers.completePrepared(prepared, cancellation.signal, egress.headers);
      if (!upstream.body) throw new Error('Missing upstream response body');
      // reader 是持续受 Provider 超时信号约束的网络流。
      const reader = upstream.body.getReader();
      try {
        if (parsed.body.stream === true) {
          if (!upstream.headers.get('content-type')?.includes('text/event-stream')) throw new Error('Expected upstream SSE');
          streamStarted = true;
          response.status(200).set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' });
          // 解析器独立限制真实UTF8帧/总量；取消或尾部非法均不能完成物理EOF证明。
          const streamReplies = new OpenAIReplyStream(replies, () => cancellation.abort());
          // toolState只验证SDK拼接身份/真实终态，原始工具碎片不被替换或执行。
          const toolState = new ToolStreamState();
          let completed = false;
          for await (const frame of readSseFrames(reader,cancellation.signal)) {
            const data = frame.split(/\r?\n/u).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n');
            if (completed && data) throw new Error('Unexpected data after upstream terminal frame');
            if (data === '[DONE]') completed = true;
            else {
              let event: Record<string, unknown> | undefined;
              if (data) {
                // event 是一帧 JSON；usage 只能从结构正确的完整对象中提取。
                event = JSON.parse(data) as Record<string, unknown>;
                if (event.error) throw new Error('Upstream stream error');
                toolState.observe(event);
                // hasContent识别新增生成内容；只有更晚的有效usage才能覆盖这些token，角色/停止元数据不算新内容。
                const hasContent = Array.isArray(event.choices) && event.choices.some((choice: unknown) => {
                  if (!choice || typeof choice !== 'object') return false;
                  const delta = (choice as { delta?: Record<string, unknown> }).delta;
                  return !!delta && Object.entries(delta).some(([key,value])=>key!=='role' && value!==null && value!==undefined && value!=='' && (typeof value!=='object'||Object.keys(value).length>0));
                });
                if(hasContent)usage=undefined;
                // 非空usage代表新候选；非法值清除旧候选，不能沿用早期或新增内容之前的计数。
                if (event.usage !== undefined && event.usage !== null) usage = readUsage(event.usage);
                if (firstContentAt === undefined && hasContent) firstContentAt = Date.now();
              }
              for (const safeFrame of await streamReplies.frame(frame, event)) if (!response.write(safeFrame)) await once(response, 'drain', { signal: cancellation.signal });
            }
          }
          if (!completed || !usage) throw new Error('Incomplete upstream stream or missing usage');
          toolState.finalize();
          usageConfirmed = true;
          upstreamCompletedAt = Date.now();
          // 此时才做EOF final检查；即使策略停止，原始可信usage已固定，catch仍真实扣费。
          for (const safeFrame of await streamReplies.finalize()) if (!response.write(safeFrame)) await once(response, 'drain', { signal: cancellation.signal });
          // settled 在确认用量后才允许向客户端发 [DONE]，不会伪装成功却漏记账。
          const settled = await this.billing.finalize(reservation.requestId, 'success', usage, Date.now() - started);
          if (settled.state !== 'settled') throw new Error('Usage exceeds reserved budget');
          await this.performance.recordPerformance(reservation.requestId, { outcome: 'success', group: identity.group, ...(firstContentAt === undefined ? {} : { ttftMs: Math.max(0, firstContentAt - started), generationMs: Math.max(0, upstreamCompletedAt - firstContentAt) }) }).catch(() => undefined);
          response.end('data: [DONE]\n\n');
        } else {
          // chunks/total 限制同步响应为 2 MiB，不对未知长度使用无界 response.json。
          const chunks: Uint8Array[] = [];
          let total = 0;
          while (true) {
            const chunk = await reader.read();
            if (chunk.done) break;
            total += chunk.value.byteLength;
            if (total > 2 * 1024 * 1024) throw new Error('Upstream response limit exceeded');
            chunks.push(chunk.value);
          }
          // body 仅作必要协议校验，成功后原结构返回，不包装管理端信封。
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
          if (!Array.isArray(body.choices)) throw new Error('Invalid upstream completion');
          validateCompletionTools(body);
          usage = readUsage(body.usage);
          if (!usage) throw new Error('Missing upstream token usage');
          usageConfirmed = true;
          upstreamCompletedAt = Date.now();
          // delivered只改公开文本；上游完整usage先固定，策略拒绝也不能借机退款。
          const delivered = await nonstreamReply(body, replies);
          const settled = await this.billing.finalize(reservation.requestId, 'success', usage, Date.now() - started);
          if (settled.state !== 'settled') throw new Error('Usage exceeds reserved budget');
          await this.performance.recordPerformance(reservation.requestId, { outcome: 'success', group: identity.group, generationMs: Math.max(0, upstreamCompletedAt - started) }).catch(() => undefined);
          response.status(200).json(delivered);
        }
      } finally {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
    } catch (error) {
      if (error instanceof RequestPolicyError) cancellation.abort();
      // 只有明确收到上游失败 HTTP 才退额；超时/断流无用量保留预算，防止取消逃费。
      const knownFailure = error instanceof UpstreamError && error.responseReceived;
      await this.billing.finalize(reservation.requestId, usageConfirmed ? 'success' : knownFailure ? 'failure' : 'uncertain', usageConfirmed ? usage : undefined, Date.now() - started);
      // 客户端取消及本地预算拒绝不算厂商故障；完整观测一旦写入不能被catch覆盖。
      await this.performance.recordPerformance(reservation.requestId, { outcome: error instanceof RequestPolicyError || cancellation.signal.aborted || usageConfirmed ? 'ignored' : 'failure', group: identity.group, ...(firstContentAt === undefined ? {} : { ttftMs: Math.max(0, firstContentAt - started) }) }).catch(() => undefined);
      if (error instanceof UpstreamError && error.responseReceived) await this.channels.recordFailure(channel.id, error.status);
      if (!response.destroyed && (response.headersSent || streamStarted && error instanceof RequestPolicyError)) { if (!response.headersSent) response.status(200).set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform' }); const detail = error instanceof RequestPolicyError ? { message: String((error.getResponse() as { message: string }).message), type: 'request_plugin_error', code: error.code } : { message: 'Upstream stream incomplete; see usage log for reservation state', type: 'gateway_error' }; response.end(`data: ${JSON.stringify({ error: detail })}\n\n`); }
      else if (!response.destroyed) { if (error instanceof RequestPolicyError) throw error; throw new HttpException(error instanceof UpstreamError && error.status === 504 ? 'Upstream request timed out' : 'Upstream request failed or usage could not be confirmed', error instanceof UpstreamError && error.status === 504 ? 504 : 502); }
    } finally { replies.finish(); await replies.close(); await this.processing.record(reservation.requestId,plan).catch(()=>undefined); }
  }
}
