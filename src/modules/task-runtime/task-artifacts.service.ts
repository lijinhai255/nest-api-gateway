import { BadGatewayException, BadRequestException, ConflictException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import type { Request, Response } from 'express';
import { object, type Input } from '../../common/input.js';
import { PluginRegistryService } from '../plugins/plugin-registry.service.js';
import { TaskJobsService } from './task-jobs.service.js';

/** TaskArtifact是Go面板/通用API公开投影，content_url只指向当前网关，不返回供应商URL。 */
export interface TaskArtifact { /** 固定插件artifact键，绑定下载capability。 */ key: string; /** 真实文件种类。 */ type: string; /** 可选真实MIME。 */ mime_type?: string; /** 当前Nest公开入口的下载地址。 */ content_url: string }
/** 按Go形状呈现真实任务产物；旧任务仅呈现已存储预览，不创建job或重新请求生成。 */
@Injectable()
export class TaskArtifactsService {
 /** @param jobs 已完成授权的历史及加密固定源码。 @param registry 隔离执行器。 */
 constructor(private readonly jobs: TaskJobsService, private readonly registry: PluginRegistryService) {}
 /** @param taskId 原公共任务ID。 @param key 已校验的artifact键。 @returns 域隔离的32字节HMAC；主密钥不与Go共用。 */
 private signature(taskId: string, key: string): Buffer { const secret = process.env.ENCRYPTION_KEY; if (!secret || !/^[a-f0-9]{64}$/iu.test(secret)) throw new Error('Artifact signing key unavailable'); return createHmac('sha256', Buffer.from(secret, 'hex')).update(`nest.task-artifact.v1\0${taskId}\0${key}`).digest(); }
 /** @param access 外部不可信token。 @param taskId 路由任务ID。 @param key 路由artifact键。 @returns 仅规范43字符token与任务/产物绑定完全相同时true；不替代后续用户启用状态检查。 */
 verify(access: string, taskId: string, key: string): boolean { if (!/^[a-zA-Z0-9_-]{43}$/u.test(access) || !/^[a-zA-Z0-9_-]{1,128}$/u.test(key)) return false; const decoded = Buffer.from(access, 'base64url'); if (decoded.toString('base64url') !== access || decoded.length !== 32) return false; return timingSafeEqual(decoded, this.signature(taskId, key)); }
 /** @param taskId 已授权历史的公共ID。 @param key 已验证产物键。 @returns Go前端可识别的绝对content capability URL；部署地址缺失则明确失败。 */
 private url(taskId: string, key: string): string { const configured = process.env.TASK_PUBLIC_ADDRESS ?? process.env.PUBLIC_ORIGIN; if (!configured) throw new ServiceUnavailableException('Task public address is not configured'); let base: URL; try { base = new URL(configured); } catch { throw new ServiceUnavailableException('Task public address is invalid'); } if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) throw new ServiceUnavailableException('Task public address is invalid'); return `${base.href.replace(/\/+$/u, '')}/v1/tasks/${encodeURIComponent(taskId)}/artifacts/${encodeURIComponent(key)}/content?access=${this.signature(taskId, key).toString('base64url')}`; }
 /** @param row 已完成本人/admin鉴权的历史。 @returns 真实固定插件的产物清单；无产物为空，缺失执行源码明确503。 */
 async descriptors(row: Input): Promise<Input[]> {
  if (row.status !== 'SUCCESS') return [];
  // privateRaw来自服务端AES-GCM历史，Go空值/null视为零值；discarded对新job和历史同样生效。
  const privateRaw = row.private_data_ciphertext ? this.jobs.secrets.decrypt(String(row.private_data_ciphertext)) : ''; const decoded: unknown = privateRaw.trim() ? JSON.parse(privateRaw) : null; const privateData = decoded === null ? {} : object(decoded);
  if (privateData.result_discarded === true) return [];
  const pinned = await this.jobs.pinned(row);
  if (!pinned) { if (object(privateData.execution ?? {}).task_plugin) throw new ServiceUnavailableException('Artifact preview plugin is unavailable for this historical task'); return []; }
  if (!pinned.plugin.hooks.includes('listArtifacts')) return [];
  const output = await this.registry.engine.execute(pinned.plugin.source, { hook: 'listArtifacts', args: [this.jobs.pluginView(row)] }); if (!Array.isArray(output) || output.length > 64) throw new BadRequestException('Invalid task artifact projection');
  const seen = new Set<string>();
  return output.map((value) => { const item = object(value); if (typeof item.key !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/u.test(item.key) || seen.has(item.key) || !['video', 'audio', 'image', 'file'].includes(String(item.type)) || item.mimeType !== undefined && (typeof item.mimeType !== 'string' || item.mimeType.length > 255 || /[\r\n\0]/u.test(item.mimeType))) throw new BadRequestException('Invalid task artifact projection'); seen.add(item.key); return item; });
 }
 /** @param data 原Go历史array或JSON字符串。 @returns 只包含有audio_url条目的Go白名单，不执行任何旧生成任务。 */
 private legacyAudio(data: unknown): Input[] { if (typeof data === 'string') { try { data = JSON.parse(data); } catch { return []; } } if (!Array.isArray(data)) return []; return data.filter((clip) => clip && typeof clip === 'object' && !Array.isArray(clip) && typeof clip.audio_url === 'string' && clip.audio_url.trim()).map((clip: Input) => Object.fromEntries(['audio_url', 'clip_id', 'id', 'title', 'tags', 'duration', 'image_url', 'image_large_url', 'metadata'].filter((key) => clip[key] !== undefined).map((key) => [key, clip[key]]))); }
 /** @param row 已授权持久历史。 @param dashboard true附带真实Suno旧预览；false为通用API形状。 @returns Go产物JSON，不含上游签名URL/渠道凭证。 */
 async list(row: Input, dashboard: boolean): Promise<{ task_id: string; artifacts: TaskArtifact[]; legacy_audio_clips?: Input[] }> { const descriptors = await this.descriptors(row); return { task_id: String(row.task_id), artifacts: descriptors.map((item) => ({ key: String(item.key), type: String(item.type), ...(item.mimeType ? { mime_type: String(item.mimeType) } : {}), content_url: this.url(String(row.task_id), String(item.key)) })), ...(dashboard && row.status === 'SUCCESS' && row.platform === 'suno' ? { legacy_audio_clips: this.legacyAudio(row.data) } : {}) }; }
 /**
  * 执行固定源码的只读产物请求并有界转发字节；客户端断开立即中止出站，绝不改变任务账务。
  * @param row 已完成API Key或capability及用户状态授权的历史。
  * @param key 路由产物键，必须存在于当前固定源码清单。
  * @param req 仅取GET/HEAD和Range等4个安全缓存头，绝不转发认证或Cookie。
  * @param res 以流写入下载结果，超限或中断时销毁连接，不补写假成功JSON。
  * @returns 流完全结束；拒绝后由控制器过滤器输出去敏错误。
  */
 async download(row: Input, key: string, req: Request, res: Response): Promise<void> {
  if (row.status !== 'SUCCESS') throw new ConflictException('Task artifacts are not ready');
  if (!/^[a-zA-Z0-9_-]{1,128}$/u.test(key) || !['GET', 'HEAD'].includes(req.method)) throw new NotFoundException('Task or artifact not found');
  const artifact = (await this.descriptors(row)).find((item) => item.key === key); if (!artifact) throw new NotFoundException('Task or artifact not found');
  const pinned = await this.jobs.pinned(row); if (!pinned || !pinned.plugin.hooks.includes('buildContentRequest')) throw new ServiceUnavailableException('Artifact content plugin is unavailable');
  // clientHeaders只包含Go产物协议允许的4个只读缓存/范围字段；每个值限制8KiB且禁止控制字符。
  const clientHeaders: Record<string, string> = {}; for (const name of ['range', 'if-range', 'if-none-match', 'if-modified-since']) { const value = req.headers[name]; if (value === undefined) continue; if (typeof value !== 'string' || value.length > 8192 || /[\r\n\0]/u.test(value)) throw new BadRequestException('Invalid artifact client header'); clientHeaders[name] = value; }
  const descriptor = object(await this.registry.engine.execute(pinned.plugin.source, { hook: 'buildContentRequest', args: [{ ...this.jobs.pluginView(row), artifactKey: key, clientRequest: { method: req.method, headers: clientHeaders } }] }));
  if (Object.keys(descriptor).some((name) => !['url', 'method', 'credentialless'].includes(name)) || descriptor.method !== req.method || descriptor.credentialless !== true || typeof descriptor.url !== 'string' || descriptor.url.length > 8192) throw new ServiceUnavailableException('Artifact content capability is unsupported');
  let url: URL; try { url = new URL(descriptor.url); } catch { throw new ServiceUnavailableException('Artifact content address is invalid'); }
  // hosts为部署侧逐主机精确许可；不回退到任意供应商签名URL、不允许重定向扩大能力。
  const hosts = (process.env.TASK_ARTIFACT_ALLOWED_HOSTS ?? '').split(',').map((host) => host.trim().toLowerCase()).filter(Boolean);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash || !hosts.includes(url.hostname.toLowerCase())) throw new ServiceUnavailableException('Artifact content host is not enabled');
  // abort控制整个60秒下载生命周期；close在正常finish后不会误中止已完成响应。
  const abort = new AbortController(); const onClose = () => { if (!res.writableFinished) abort.abort(); }; req.once('aborted', onClose); res.once('close', onClose); const timeout = setTimeout(() => abort.abort(), 60000);
  let upstream: globalThis.Response | undefined;
  try {
   if (req.aborted || res.destroyed) { abort.abort(); return; }
   upstream = await fetch(url, { method: req.method, headers: clientHeaders, redirect: 'error', signal: abort.signal });
   if (!(upstream.ok || [304, 416].includes(upstream.status))) throw new BadGatewayException('Artifact provider download failed');
   // maxBytes限制单个下载256MiB，只计算字节不缓存整个文件；声明长度超限在写响应前拒绝。
   const maxBytes = 256 * 1024 * 1024; const contentLength = upstream.headers.get('content-length'); if (contentLength && (!/^\d+$/u.test(contentLength) || Number(contentLength) > maxBytes)) throw new BadGatewayException('Artifact exceeds download size limit');
   res.status(upstream.status); res.setHeader('Cache-Control', 'private, no-store'); res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'"); res.setHeader('Content-Type', typeof artifact.mimeType === 'string' && artifact.mimeType ? artifact.mimeType : 'application/octet-stream'); res.setHeader('Content-Disposition', `${artifact.type === 'file' ? 'attachment' : 'inline'}; filename="${key}"`);
   for (const name of ['content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']) { const value = upstream.headers.get(name); if (value && value.length <= 8192 && !/[\r\n\0]/u.test(value)) res.setHeader(name, value); }
   if (req.method === 'HEAD' || [204, 304].includes(upstream.status)) { await upstream.body?.cancel(); res.end(); return; }
   if (!upstream.body) throw new BadGatewayException('Artifact provider returned no content');
   let bytes = 0; const bound = new Transform({ transform(chunk: Buffer, _encoding, callback) { bytes += chunk.length; if (bytes > maxBytes) callback(new Error('Artifact download size limit')); else callback(null, chunk); } });
   await pipeline(Readable.fromWeb(upstream.body as ReadableStream<Uint8Array>), bound, res, { signal: abort.signal });
  } catch (error) { abort.abort(); if (res.headersSent || res.destroyed) { res.destroy(); return; } if (error instanceof BadGatewayException) throw error; throw new BadGatewayException('Artifact provider download could not be completed'); }
  finally { clearTimeout(timeout); req.removeListener('aborted', onClose); res.removeListener('close', onClose); await upstream?.body?.cancel().catch(() => undefined); }
 }
}
