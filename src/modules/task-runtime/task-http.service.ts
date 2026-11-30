import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { object, type Input } from '../../common/input.js';
import type { ObservedResponse, TaskChannel } from './task-runtime.types.js';

/** TaskRequestFailure保留是否可能已发送，不能仅凭网络异常自动退额/重发POST。 */
export class TaskRequestFailure extends Error {
 /** @param dispatched true表示已进入fetch，不能证明未接受。 @param status 可选完整响应HTTP状态。 */
 constructor(readonly dispatched: boolean, readonly status?: number) { super('Task provider request could not be confirmed'); }
}
/** 任务JSON出站读取，不自动重试；请求URL必须同固定渠道origin且命中部署主机白名单。 */
@Injectable()
export class TaskHttpService {
 /**
  * 校验插件构造的请求；只提供JSON submit/query，不假装支持multipart/SSE。
  * @param descriptor 实际buildSubmitRequest/buildQueryRequest结果。
  * @param channel 提交时固定渠道。
  * @param poll true强制只读GET，false强制POST。
  * @returns 可直接用于单次出站的URL/方法/头/JSON文本。
  */
 validate(descriptor: unknown, channel: TaskChannel, poll: boolean): { url: URL; method: string; headers: Record<string, string>; body?: string } {
  const row = object(descriptor); if (Object.keys(row).some((key) => !['url', 'method', 'headers', 'body', 'responseType', 'action'].includes(key))) throw new TaskRequestFailure(false); if (row.method !== undefined && row.method !== (poll ? 'GET' : 'POST') || typeof row.url !== 'string' || row.url.length > 8192) throw new TaskRequestFailure(false);
  let url: URL; let base: URL; try { url = new URL(row.url); base = new URL(channel.baseUrl); } catch { throw new TaskRequestFailure(false); }
  const hosts = (process.env.CHANNEL_ALLOWED_HOSTS ?? 'api.openai.com,generativelanguage.googleapis.com,open.bigmodel.cn,api.z.ai,api.kimi.com,ark.cn-beijing.volces.com').split(',').map((host) => host.trim().toLowerCase());
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash || base.username || base.password || base.hash || base.search || url.origin !== base.origin || !hosts.includes(url.hostname.toLowerCase()) || row.responseType && row.responseType !== 'json') throw new TaskRequestFailure(false);
  const headers: Record<string, string> = {}; if (row.headers !== undefined) for (const [name, value] of Object.entries(object(row.headers))) { if (!/^[!#$%&'*+.^_`|~\da-z-]+$/iu.test(name) || typeof value !== 'string' || /[\r\n\0]/u.test(value) || value.length > 8192 || ['host', 'content-length', 'connection', 'transfer-encoding', 'cookie', 'proxy-authorization'].includes(name.toLowerCase()) || /^(?:proxy-|sec-)/iu.test(name)) throw new TaskRequestFailure(false); headers[name] = value; }
  if (Object.keys(headers).length > 64) throw new TaskRequestFailure(false);
  const body = row.body === undefined ? undefined : JSON.stringify(row.body); if (body && Buffer.byteLength(body) > 2 * 1024 * 1024 || poll && body !== undefined) throw new TaskRequestFailure(false);
  if (!poll && !Object.keys(headers).some((key) => key.toLowerCase() === 'content-type')) headers['Content-Type'] = 'application/json';
  return { url, method: poll ? 'GET' : 'POST', headers, ...(body === undefined ? {} : { body }) };
 }
 /**
  * 单次HTTP调用，重定向和不完整/超量/非JSON响应不算可信终态。
  * @param request 经validate得到的JSON请求。
  * @param requestId 宿主UUID，只作上游去重/诊断请求头，不信任客户端头。
  * @returns 完整原始响应与hash；异常保留已分派状态。
  */
 async send(request: ReturnType<TaskHttpService['validate']>, requestId: string): Promise<ObservedResponse> {
  let response: Response;
  try { response = await fetch(request.url, { method: request.method, headers: { ...request.headers, 'X-Request-ID': requestId }, ...(request.body === undefined ? {} : { body: request.body }), redirect: 'error', signal: AbortSignal.timeout(10000) }); } catch { throw new TaskRequestFailure(true); }
  if (!response.body || /^text\/event-stream(?:;|$)/iu.test(response.headers.get('content-type') ?? '')) { await response.body?.cancel(); throw new TaskRequestFailure(true, response.status); }
  const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let bytes = 0;
  try { while (true) { const chunk = await reader.read(); if (chunk.done) break; bytes += chunk.value.length; if (bytes > 2 * 1024 * 1024) throw new Error('Provider response limit'); chunks.push(chunk.value); } const buffer = Buffer.concat(chunks); const body: unknown = JSON.parse(buffer.toString('utf8')); return { status: response.status, headers: Object.fromEntries(response.headers), body, responseHash: createHash('sha256').update(buffer).digest('hex') }; }
  catch { throw new TaskRequestFailure(true, response.status); }
  finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
 }
}
