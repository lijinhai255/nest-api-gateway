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
import { applyChannelOptions } from '../providers/provider.options.js';

/**
 * 只接受上游完整、受界限约束的 token 数，不把缺失值补零。
 * @param value 上游 JSON 或 SSE 中的 usage 字段。
 * @returns 有效用量；缺失或非法返回 undefined，交由账务保留预算。
 */
function readUsage(value: unknown): TokenUsage | undefined {
  try { return validatedUsage(value); }
  catch { return undefined; }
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
   */
  constructor(private readonly auth: AuthService, private readonly keys: ApiKeysService, private readonly channels: ChannelService, private readonly providers: ProviderService, private readonly models: ModelsService, private readonly billing: BillingService, private readonly performance: PerformanceService, private readonly pricing: PricingService) {}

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
    const parsed = parseChat(req.body);
    const session = playground ? await this.auth.requireUser(req) : undefined;
    const identity = session ? { ...session, keyId: undefined, group: parsed.group ?? session.user.group } : await this.keys.authenticate(req, parsed.model);
    await this.models.assertGroup(identity.user.group, identity.group);
    // prepared 只在内存复现渠道系统提示词/参数转换，不调用上游；预算必须包含注入文本。
    const channel = await this.channels.select(parsed.model, identity.group);
    const prepared = applyChannelOptions(channel, parsed.body);
    this.providers.preflight(channel,prepared);
    const promptBudget = Buffer.byteLength(JSON.stringify(prepared.messages ?? []), 'utf8') + (Array.isArray(prepared.messages) ? prepared.messages.length : 0) * 32 + 64;
    if (promptBudget > 64 * 1024) throw new BadRequestException('Transformed text input exceeds 64 KiB budget');
    // quote冻结价格、用户组倍率及表达式必要上下文；不保存完整提示词/认证头。
    const snapshot = await this.pricing.snapshot(parsed.model, identity.group, identity.user.group);
    const quote = this.pricing.quote(snapshot, { promptTokens: promptBudget, maxOutputTokens: parsed.outputBudget, request: { body: prepared, headers: Object.fromEntries(Object.entries(req.headers).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) } });
    if (cancellation.signal.aborted) return;
    const reservation = await this.billing.reserve({ userId: identity.user.id, keyId: identity.keyId, channelId: channel.id, model: parsed.model, amount: quote.amount, priceSnapshot: quote.snapshot, groupName: identity.group, stream: parsed.body.stream === true });
    if (cancellation.signal.aborted) {
      // 上游尚未调用，等待预留期间的断开可以明确全额退回，不产生未知费用。
      await this.billing.finalize(reservation.requestId, 'failure', undefined, 0);
      await this.performance.recordPerformance(reservation.requestId, { outcome: 'ignored', group: identity.group }).catch(() => undefined);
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
    try {
      // upstream 只向白名单渠道发起一次调用，不因连接中断自动重试。
      const upstream = await this.providers.complete(channel, parsed.body, cancellation.signal);
      if (!upstream.body) throw new Error('Missing upstream response body');
      // reader 是持续受 Provider 超时信号约束的网络流。
      const reader = upstream.body.getReader();
      try {
        if (parsed.body.stream === true) {
          if (!upstream.headers.get('content-type')?.includes('text/event-stream')) throw new Error('Expected upstream SSE');
          response.status(200).set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' });
          // decoder/pending 保留跨字节块 UTF-8 和跨块 SSE 帧，不缓冲完整生成结果。
          const decoder = new TextDecoder();
          let pending = '';
          let total = 0;
          let completed = false;
          while (true) {
            // chunk 为一次上游读取，最多累计 16 MiB，单帧最多 1 MiB。
            const chunk = await reader.read();
            if (chunk.done) break;
            total += chunk.value.byteLength;
            if (total > 16 * 1024 * 1024) throw new Error('Upstream response limit exceeded');
            pending += decoder.decode(chunk.value, { stream: true });
            if (pending.length > 1024 * 1024) throw new Error('Upstream SSE frame limit exceeded');
            // boundary 匹配完整空行，兼容 LF 与 CRLF。
            let boundary = /\r?\n\r?\n/u.exec(pending);
            while (boundary) {
              // frame/data 仅抽取 SSE data 行；其他行按协议原样保留。
              const frame = pending.slice(0, boundary.index);
              pending = pending.slice(boundary.index + boundary[0].length);
              const data = frame.split(/\r?\n/u).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n');
              if (completed && data) throw new Error('Unexpected data after upstream terminal frame');
              if (data === '[DONE]') completed = true;
              else {
                if (data) {
                  // event 是一帧 JSON；usage 只能从结构正确的完整对象中提取。
                  const event = JSON.parse(data) as Record<string, unknown>;
                  if (event.error) throw new Error('Upstream stream error');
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
                if (!response.write(`${frame}\n\n`)) await once(response, 'drain', { signal: cancellation.signal });
              }
              boundary = /\r?\n\r?\n/u.exec(pending);
            }
          }
          pending += decoder.decode();
          if (!completed || pending.trim() || !usage) throw new Error('Incomplete upstream stream or missing usage');
          usageConfirmed = true;
          upstreamCompletedAt = Date.now();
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
          usage = readUsage(body.usage);
          if (!usage) throw new Error('Missing upstream token usage');
          usageConfirmed = true;
          upstreamCompletedAt = Date.now();
          const settled = await this.billing.finalize(reservation.requestId, 'success', usage, Date.now() - started);
          if (settled.state !== 'settled') throw new Error('Usage exceeds reserved budget');
          await this.performance.recordPerformance(reservation.requestId, { outcome: 'success', group: identity.group, generationMs: Math.max(0, upstreamCompletedAt - started) }).catch(() => undefined);
          response.status(200).json(body);
        }
      } finally {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
    } catch (error) {
      // 只有明确收到上游失败 HTTP 才退额；超时/断流无用量保留预算，防止取消逃费。
      const knownFailure = error instanceof UpstreamError && error.responseReceived;
      await this.billing.finalize(reservation.requestId, usageConfirmed ? 'success' : knownFailure ? 'failure' : 'uncertain', usageConfirmed ? usage : undefined, Date.now() - started);
      // 客户端取消及本地预算拒绝不算厂商故障；完整观测一旦写入不能被catch覆盖。
      await this.performance.recordPerformance(reservation.requestId, { outcome: cancellation.signal.aborted || usageConfirmed ? 'ignored' : 'failure', group: identity.group, ...(firstContentAt === undefined ? {} : { ttftMs: Math.max(0, firstContentAt - started) }) }).catch(() => undefined);
      if (error instanceof UpstreamError) await this.channels.recordFailure(channel.id, error.status);
      if (!response.destroyed && response.headersSent) response.end(`data: ${JSON.stringify({ error: { message: 'Upstream stream incomplete; see usage log for reservation state', type: 'gateway_error' } })}\n\n`);
      else if (!response.destroyed) throw new HttpException(error instanceof UpstreamError && error.status === 504 ? 'Upstream request timed out' : 'Upstream request failed or usage could not be confirmed', error instanceof UpstreamError && error.status === 504 ? 504 : 502);
    }
  }
}
