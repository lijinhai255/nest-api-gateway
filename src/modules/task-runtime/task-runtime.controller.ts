import { BadGatewayException, BadRequestException, Body, Controller, Get, HttpCode, HttpException, Param, Post, Req, Res, ServiceUnavailableException, UseFilters } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiHeader, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { ApiKeysService } from '../api-keys/api-keys.service.js';
import { ApiErrorFilter } from '../../common/api-error.filter.js';
import { object, string, type Input } from '../../common/input.js';
import { TaskJobsService } from './task-jobs.service.js';
import type { PluginVersion } from '../plugins/plugin.types.js';

/** 真实任务API只接受用户API Key；面板Bearer不能绕过模型/组/额度授权。 */
@ApiTags('Durable task runtime') @ApiBearerAuth('api-key') @UseFilters(ApiErrorFilter) @Controller()
export class TaskRuntimeController {
 /** routePlugins固定当前原生请求的error renderer，后续插件升级不能替换已固定的呈现源码。 */ private readonly routePlugins = new WeakMap<Request, PluginVersion>();
 /** @param keys 真实API Key及组/模型授权。 @param jobs 固定源码、报价、预留及一次性提交。 */
 constructor(private readonly keys: ApiKeysService, private readonly jobs: TaskJobsService) {}
 /**
  * 通用与Seed3D原生提交共用可信解码/授权；先durable预留，再尝试一次提交，断开不取消已接受任务。
  * @param req API Key请求，幂等UUID由宿主校验。
  * @param body 未信任JSON。
  * @param key 规范插件。
  * @param res 响应头在提交前写入恢复UUID，入队后写入公开任务ID。
  * @returns 已确认受理后的真实任务，失败绝不假成功。
  */
 private async submit(req: Request, body: unknown, key: string, res: Response): Promise<Input> {
  // 先验证凭证/IP；路由模型以原始插件decoder结果为准，不能先相信客户端model。
  const input = object(body); const identity = await this.keys.authenticate(req, '');
  const plugin = await this.jobs.registry.effective(key); if (!plugin || !this.jobs.supports(plugin)) throw new BadRequestException('Task plugin is not executable'); this.routePlugins.set(req, plugin); const decoded = await this.jobs.decode(plugin, input);
  this.keys.assertModel(identity, decoded.model);
  const requestIdHeader = req.headers['idempotency-key']; if (Array.isArray(requestIdHeader)) throw new BadRequestException('Invalid idempotency key');
  const requestId = this.jobs.requestId(requestIdHeader); res.setHeader('X-Request-ID', requestId); const task = await this.jobs.enqueue({ requestId, pluginKey: key, model: decoded.model, body: decoded.body, action: decoded.action, path: req.path }, { userId: identity.user.id, keyId: identity.keyId, group: identity.group, userGroup: identity.user.group, logIdentity: { source_username: identity.user.username, source_token_name: identity.keyName } });
  res.setHeader('X-Task-ID', String(task.task_id)); await this.jobs.processOne(requestId); const current = await this.jobs.task(String(task.task_id), identity.user.id);
  if (current.status === 'UNKNOWN') throw new BadGatewayException('Task submission could not be confirmed; query the same task or use the same idempotency key');
  if (current.status === 'FAILURE') throw new BadGatewayException('Task provider rejected the submission');
  const state = (await this.jobs.database.query('SELECT state FROM plugin_jobs WHERE request_id=$1', [requestId])).rows[0]?.state; if (state === 'submitting' || state === 'queued') throw new ServiceUnavailableException('Task submission is already processing; query using the same idempotency key');
  return current;
 }
 /**
  * 原生错误使用真实native.error导出和Go状态分类，不把管理端E信封塞入厂商协议。
  * @param req 原生路径，只给renderer路径/方法/参数，不给认证头。
  * @param res 保留真实失败HTTP状态及提交恢复响应头。
  * @param work 已授权提交或查询；异常先去敏，再调用固定renderer。
  * @returns 成功原生值或原生错误JSON；renderer缺失/失败时使用Go TaskError安全回退。
  */
 private async nativeResponse(req: Request, res: Response, work: () => Promise<unknown>): Promise<unknown> {
  try { return await work(); } catch (error) {
   const status = error instanceof HttpException ? error.getStatus() : 500;
   const codes: Record<number, string> = { 400: 'invalid_request', 401: 'authentication_error', 403: 'permission_denied', 404: 'task_not_found', 409: 'request_conflict', 429: 'rate_limit_exceeded' };
   const defaults: Record<number, string> = { 400: 'Invalid request', 401: 'Authentication failed', 403: 'Access denied', 404: 'Task not found', 409: 'Request conflict', 429: 'Too many requests' };
   const details = error instanceof HttpException ? error.getResponse() : undefined; const detail = typeof details === 'string' ? details : details && typeof details === 'object' && 'message' in details ? details.message : undefined;
   const code = codes[status] ?? (status < 500 ? 'invalid_request' : 'server_error'); const message = status < 500 && typeof detail === 'string' && detail ? detail : defaults[status] ?? (status < 500 ? 'Invalid request' : 'Task request failed');
   res.status(status);
   const plugin = this.routePlugins.get(req) ?? await this.jobs.registry.effective('seed3d').catch(() => undefined);
   if (plugin?.members.native?.includes('error')) { try { return await this.jobs.registry.engine.execute(plugin.source, { hook: 'native', member: 'error', args: [{ path: req.path, method: req.method, params: req.params }, { code, message, httpStatus: status, retryable: status >= 500 || status === 429, requestId: String(res.getHeader('X-Request-ID') ?? '') }] }); } catch { /* 原生renderer故障不允许泄露原异常或改为成功状态。 */ } }
   return { code, message, data: null };
  } finally { this.routePlugins.delete(req); }
 }
 /** @param req API Key。 @param key 插件键。 @param body 真实厂商JSON。 @param res 提交恢复标识响应头。 @returns Go通用任务创建形状。 */
 @Post('v1/tasks/:key') @HttpCode(200) @ApiOperation({ summary: 'Reserve, persist and submit a supported task once; explicit UUID idempotency' })
 @ApiHeader({ name: 'Idempotency-Key', required: false, description: 'Optional UUID; the same owner and payload reuse the original durable task without another POST', schema: { type: 'string', format: 'uuid' } })
 @ApiBody({ schema: { type: 'object', required: ['model', 'content'], properties: { model: { type: 'string' }, content: { type: 'array', minItems: 1, maxItems: 16, items: { type: 'object', additionalProperties: true } } } } })
 @ApiOkResponse({ schema: { type: 'object', required: ['id', 'task_id', 'status', 'model', 'created_at'], properties: { id: { type: 'string' }, task_id: { type: 'string' }, status: { type: 'string', enum: ['queued'] }, model: { type: 'string' }, created_at: { type: 'integer' } } } })
 async genericSubmit(@Req() req: Request, @Param('key') key: string, @Body() body: unknown, @Res({ passthrough: true }) res: Response) { const task = await this.submit(req, body, key, res); return { id: task.task_id, task_id: task.task_id, status: 'queued', model: string(object(body), 'model'), created_at: Number(task.created_at) }; }
 /** @param req API Key。 @param taskId 当前本人任务。 @returns Go公共状态，不含data/所有者/原厂商ID。 */
 @Get('v1/tasks/:taskId') @ApiOperation({ summary: 'Read the API key owner task status without polling or charging again' })
 @ApiOkResponse({ schema: { type: 'object', required: ['task_id', 'platform', 'status', 'progress', 'fail_reason', 'created_at', 'finished_at'], properties: { task_id: { type: 'string' }, platform: { type: 'string' }, status: { type: 'string' }, progress: { type: 'string' }, fail_reason: { type: 'string' }, created_at: { type: 'integer' }, finished_at: { type: 'integer' } } } })
 async get(@Req() req: Request, @Param('taskId') taskId: string) { const identity = await this.keys.authenticate(req, ''); return this.jobs.view(await this.jobs.task(taskId, identity.user.id)); }
 /** @param req API Key。 @param body 原始Seed3D JSON。 @param res 提交恢复标识响应头。 @returns 原始Go native.taskCreated真实呈现。 */
 @Post('seed3d/v1/tasks') @HttpCode(200) @ApiOperation({ summary: 'Go Seed3D native JSON task submission using the original plugin renderer' })
 @ApiHeader({ name: 'Idempotency-Key', required: false, schema: { type: 'string', format: 'uuid' } })
 @ApiBody({ schema: { type: 'object', required: ['model', 'content'], properties: { model: { type: 'string', enum: ['doubao-seed3d-2-0-260328'] }, content: { type: 'array', minItems: 1, maxItems: 16, items: { type: 'object', additionalProperties: true } }, seed: {}, fileformat: {}, subdivisionlevel: {} } } })
 @ApiOkResponse({ schema: { type: 'object', required: ['id'], properties: { id: { type: 'string', description: 'Public gateway task ID; original provider ID is replaced' } }, additionalProperties: true } })
 async nativeSubmit(@Req() req: Request, @Body() body: unknown, @Res({ passthrough: true }) res: Response) { return this.nativeResponse(req, res, async () => this.jobs.native(await this.submit(req, body, 'seed3d', res), 'taskCreated')); }
 /** @param req API Key。 @param taskId 本人公开任务ID。 @param res 原生协议状态与错误呈现。 @returns 原始native.taskStatus呈现。 */
 @Get('seed3d/v1/tasks/:taskId') @ApiOperation({ summary: 'Go Seed3D native task status using the pinned original source' })
 @ApiOkResponse({ schema: { type: 'object', required: ['id'], properties: { id: { type: 'string' }, status: { type: 'string' } }, additionalProperties: true } })
 async nativeStatus(@Req() req: Request, @Param('taskId') taskId: string, @Res({ passthrough: true }) res: Response) { return this.nativeResponse(req, res, async () => { const identity = await this.keys.authenticate(req, ''); const task = await this.jobs.task(taskId, identity.user.id); const pinned = await this.jobs.pinned(task); if (pinned) this.routePlugins.set(req, pinned.plugin); return this.jobs.native(task, 'taskStatus'); }); }
}
