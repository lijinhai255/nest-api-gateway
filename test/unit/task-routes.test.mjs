import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { Module, UnauthorizedException } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
const root = process.env.PLUGINS_TEST_DIST ?? '../../dist';
const { TaskArtifactsController } = await import(`${root}/modules/task-runtime/task-artifacts.controller.js`);
const { TaskRuntimeController } = await import(`${root}/modules/task-runtime/task-runtime.controller.js`);
const { TaskArtifactsService } = await import(`${root}/modules/task-runtime/task-artifacts.service.js`);
const { TaskJobsService } = await import(`${root}/modules/task-runtime/task-jobs.service.js`);
const { AuthService } = await import(`${root}/modules/auth/auth.service.js`);
const { ApiKeysService } = await import(`${root}/modules/api-keys/api-keys.service.js`);
const { PluginEngineService } = await import(`${root}/modules/plugins/runtime/plugin-engine.service.js`);
/** 真Nest路由装配验证GET/HEAD分别存在，匿名失败，API Key本人ID不能被查询参数替换。 */
test('artifact GET HEAD and authenticated dashboard routes are actually registered', async () => {
 const calls = []; const identity = async (req) => { if (!req.headers.authorization) throw new UnauthorizedException('Authentication required'); return { user: { id: 7, role: 1 } }; };
 class FixtureModule {} Module({ controllers: [TaskArtifactsController], providers: [{ provide: AuthService, useValue: { requireBrowserUser: identity } }, { provide: ApiKeysService, useValue: { authenticate: identity } }, { provide: TaskJobsService, useValue: { task: async (taskId, owner, admin) => { calls.push({ taskId, owner, admin }); return { task_id: taskId }; } } }, { provide: TaskArtifactsService, useValue: { list: async (row) => ({ task_id: row.task_id, artifacts: [] }), download: async (row, key, req, res) => res.status(200).end(req.method === 'HEAD' ? undefined : 'zip') } }] })(FixtureModule);
 const app = await NestFactory.create(FixtureModule, { logger: false }); await app.listen(0, '127.0.0.1');
 try { const base = await app.getUrl(); assert.equal((await fetch(base + '/v1/tasks/test/artifacts')).status, 401); for (const method of ['GET', 'HEAD']) { const response = await fetch(base + '/v1/tasks/test/artifacts/file/content?user_id=999', { method, headers: { Authorization: 'Bearer fixture' } }); assert.equal(response.status, 200, method + ' content route'); assert.equal(await response.text(), method === 'HEAD' ? '' : 'zip'); } const dashboard = await fetch(base + '/api/task/test/artifacts', { headers: { Authorization: 'Bearer fixture' } }); assert.deepEqual(await dashboard.json(), { success: true, message: '', data: { task_id: 'test', artifacts: [] } }); assert.ok(calls.every((call) => call.owner === 7 && !call.admin)); }
 finally { await app.close(); }
});
/** 未传幂等键且提交不确定时，调用方仍要取得宿主UUID和公开任务ID，才能查询原任务而不是重扣。 */
test('unknown submission exposes recovery identifiers before returning its error', async () => {
 const source = await readFile(new URL('../../src/modules/plugins/builtin/seed3d/plugin.js', import.meta.url), 'utf8'); const engine = new PluginEngineService(); const plugin = { source, ...await engine.inspect(source) };
 const id = '12345678-1234-1234-1234-123456789abc'; const task = { task_id: 'task_pending', status: 'UNKNOWN' };
 class FixtureModule {} Module({ controllers: [TaskRuntimeController], providers: [{ provide: ApiKeysService, useValue: { authenticate: async () => ({ user: { id: 1, group: 'default' }, keyId: 1, group: 'default' }), assertModel: ApiKeysService.prototype.assertModel } }, { provide: TaskJobsService, useValue: { registry: { effective: async () => plugin, engine }, supports: () => true, decode: async () => ({ model: 'fixture', body: {}, action: 'fixture' }), requestId: () => id, enqueue: async () => task, processOne: async () => undefined, task: async () => task } }] })(FixtureModule);
 const app = await NestFactory.create(FixtureModule, { logger: false }); await app.listen(0, '127.0.0.1');
 try { const response = await fetch((await app.getUrl()) + '/v1/tasks/seed3d', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer fixture' }, body: '{"model":"fixture"}' }); assert.equal(response.status, 502); assert.equal(response.headers.get('x-request-id'), id); assert.equal(response.headers.get('x-task-id'), task.task_id); const native = await fetch((await app.getUrl()) + '/seed3d/v1/tasks', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer fixture' }, body: '{"model":"fixture"}' }); assert.equal(native.status, 502); assert.deepEqual(await native.json(), { error: { code: 'server_error', message: 'Task request failed' } }); }
 finally { await app.close(); }
});
