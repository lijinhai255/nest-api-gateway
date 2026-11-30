import { Controller, Get, Head, NotFoundException, Param, Req, Res, UseFilters } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { ApiErrorFilter } from '../../common/api-error.filter.js';
import type { Input } from '../../common/input.js';
import { AuthService } from '../auth/auth.service.js';
import { ApiKeysService } from '../api-keys/api-keys.service.js';
import { TaskArtifactsService } from './task-artifacts.service.js';
import { TaskJobsService } from './task-jobs.service.js';

/** artifactSchema对应Go实际产物字段；不会宣称上游签名URL或任意插件已有宿主。 */
const artifactSchema = { type: 'object' as const, required: ['task_id', 'artifacts'], properties: { task_id: { type: 'string' as const }, artifacts: { type: 'array' as const, items: { type: 'object' as const, required: ['key', 'type', 'content_url'], properties: { key: { type: 'string' as const }, type: { type: 'string' as const, enum: ['video', 'audio', 'image', 'file'] }, mime_type: { type: 'string' as const }, content_url: { type: 'string' as const, format: 'uri' } } } }, legacy_audio_clips: { type: 'array' as const, items: { type: 'object' as const, additionalProperties: true } } } };
/** 面板产物经用户会话授权；内容支持严格绑定capability并实时验证原所有者启用状态。 */
@ApiTags('Task artifacts') @UseFilters(ApiErrorFilter) @Controller()
export class TaskArtifactsController {
 /** @param auth 会话授权。 @param keys API Key所有者授权。 @param jobs 私密历史读取。 @param artifacts 产物清单和只读下载。 */
 constructor(private readonly auth: AuthService, private readonly keys: ApiKeysService, private readonly jobs: TaskJobsService, private readonly artifacts: TaskArtifactsService) {}
 /** @param req 面板会话。 @param taskId 原Go公共ID。 @param res 设置禁止缓存。 @returns Go成功信封，管理员可按原版查看跨用户结果。 */
 @Get('api/task/:taskId/artifacts') @ApiBearerAuth('session') @ApiOperation({ summary: 'Read stored task artifacts; administrator may inspect other users' })
 @ApiOkResponse({ schema: { type: 'object', required: ['success', 'message', 'data'], properties: { success: { type: 'boolean', enum: [true] }, message: { type: 'string' }, data: artifactSchema } } })
 async dashboard(@Req() req: Request, @Param('taskId') taskId: string, @Res({ passthrough: true }) res: Response) { const identity = await this.auth.requireBrowserUser(req); const row = await this.jobs.task(taskId, identity.user.id, identity.user.role >= 10); res.setHeader('Cache-Control', 'private, no-store'); return { success: true, message: '', data: await this.artifacts.list(row, true) }; }
 /** @param req API Key。 @param taskId 当前本人任务。 @param res 设置禁止缓存。 @returns 原Go通用产物清单。 */
 @Get('v1/tasks/:taskId/artifacts') @ApiBearerAuth('api-key') @ApiOperation({ summary: 'Read the API key owner task artifact list' }) @ApiOkResponse({ schema: artifactSchema })
 async list(@Req() req: Request, @Param('taskId') taskId: string, @Res({ passthrough: true }) res: Response) { const identity = await this.keys.authenticate(req, ''); res.setHeader('Cache-Control', 'private, no-store'); return this.artifacts.list(await this.jobs.task(taskId, identity.user.id), false); }
 /** @param req API Key或产物专用access查询参数。 @param taskId 路由任务。 @param key 路由产物。 @returns 已授权历史；capability不允许禁用所有者或重复公共ID。 */
 private async authorized(req: Request, taskId: string, key: string): Promise<Input> { const access = req.query.access; if (access !== undefined) { if (typeof access !== 'string' || !this.artifacts.verify(access, taskId, key)) throw new NotFoundException({ code: 'artifact_not_found', message: 'Task or artifact not found' }); const rows = (await this.jobs.database.query('SELECT t.* FROM task_history t JOIN users u ON u.id=t.user_id WHERE t.task_id=$1 AND u.status=1 AND u.deleted_at IS NULL ORDER BY t.id LIMIT 2', [taskId])).rows; if (rows.length !== 1) throw new NotFoundException({ code: 'artifact_not_found', message: 'Task or artifact not found' }); return rows[0]!; } const identity = await this.keys.authenticate(req, ''); return this.jobs.task(taskId, identity.user.id); }
 /** @param req API Key或严格路由capability。 @param taskId 公共任务ID。 @param key 产物键。 @param res 有界下载流。 @returns HEAD同样走真实权限/源站逻辑，不下载完整文件。 */
 @Get('v1/tasks/:taskId/artifacts/:key/content') @ApiOperation({ summary: 'Stream allowlisted artifact content with an API key or route-bound access capability' }) @ApiOkResponse({ description: 'Original read-only binary content; Range and conditional requests supported', content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } } })
 @ApiQuery({ name: 'access', required: false, description: 'Route-bound capability from the authenticated artifact list; owner must remain enabled', schema: { type: 'string', pattern: '^[A-Za-z0-9_-]{43}$' } })
 async content(@Req() req: Request, @Param('taskId') taskId: string, @Param('key') key: string, @Res() res: Response): Promise<void> { res.setHeader('Cache-Control', 'private, no-store'); try { const row = await this.authorized(req, taskId, key); await this.artifacts.download(row, key, req, res); } catch (error) { if (req.query.access !== undefined && !res.headersSent) throw new NotFoundException({ code: 'artifact_not_found', message: 'Task or artifact not found' }); throw error; } }
 /** @param req HEAD与GET相同鉴权，下载服务将方法传给源站。 @param taskId 公共任务。 @param key 产物键。 @param res 只返回真实源站头部。 @returns 不读取文件体。 */
 @Head('v1/tasks/:taskId/artifacts/:key/content') @ApiOperation({ summary: 'Read actual upstream artifact headers using the same content authorization' }) @ApiOkResponse({ description: 'Actual content metadata without body' })
 @ApiQuery({ name: 'access', required: false, schema: { type: 'string', pattern: '^[A-Za-z0-9_-]{43}$' } })
 async head(@Req() req: Request, @Param('taskId') taskId: string, @Param('key') key: string, @Res() res: Response): Promise<void> { return this.content(req, taskId, key, res); }
}
