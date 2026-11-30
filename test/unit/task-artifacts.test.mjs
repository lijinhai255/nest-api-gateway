import 'reflect-metadata';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import express from 'express';
import test from 'node:test';
const compiledRoot = process.env.PLUGINS_TEST_DIST ?? '../../dist';
const { PluginEngineService } = await import(`${compiledRoot}/modules/plugins/runtime/plugin-engine.service.js`);
let TaskArtifactsService;
try { ({ TaskArtifactsService } = await import(`${compiledRoot}/modules/task-runtime/task-artifacts.service.js`)); } catch (error) { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; }
/** Seed3D原始源码应真实投影ZIP，浏览器只看网关capability，不暴露带签名的上游URL。 */
test('pinned Seed3D artifacts expose a route bound capability and original ZIP type', async () => {
 assert.equal(typeof TaskArtifactsService, 'function', 'artifact host is implemented');
 const source = await readFile(new URL('../../src/modules/plugins/builtin/seed3d/plugin.js', import.meta.url), 'utf8'); const engine = new PluginEngineService(); const inspection = await engine.inspect(source);
 const previousOrigin = process.env.PUBLIC_ORIGIN; const previousKey = process.env.ENCRYPTION_KEY; process.env.PUBLIC_ORIGIN = 'https://nest.example/prefix'; process.env.ENCRYPTION_KEY = 'ab'.repeat(32);
 try {
  const jobs = { secrets: { decrypt: () => '{"result_discarded":true}' }, pinned: async () => ({ plugin: { source, ...inspection } }), pluginView: (row) => row };
  const artifacts = new TaskArtifactsService(jobs, { engine }); const row = { task_id: 'task_public', status: 'SUCCESS', platform: 'seed3d', data: { content: { file_url: 'https://private.invalid/result.zip?signature=secret' } } };
  const value = await artifacts.list(row, false); assert.equal(value.artifacts[0].type, 'file'); assert.equal(value.artifacts[0].mime_type, 'application/zip'); assert.ok(!JSON.stringify(value).includes('signature=secret'));
  const url = new URL(value.artifacts[0].content_url); assert.equal(url.pathname, '/prefix/v1/tasks/task_public/artifacts/file/content'); const access = url.searchParams.get('access'); assert.match(access, /^[a-zA-Z0-9_-]{43}$/u); assert.equal(artifacts.verify(access, 'task_public', 'file'), true); assert.equal(artifacts.verify(access, 'task_other', 'file'), false); assert.equal(artifacts.verify(access, 'task_public', 'video'), false); assert.equal(artifacts.verify(access + 'x', 'task_public', 'file'), false);
  assert.deepEqual(await artifacts.list({ ...row, status: 'IN_PROGRESS' }, false), { task_id: 'task_public', artifacts: [] }); assert.deepEqual(await artifacts.list({ ...row, private_data_ciphertext: 'discarded-fixture' }, false), { task_id: 'task_public', artifacts: [] });
 } finally { if (previousOrigin === undefined) delete process.env.PUBLIC_ORIGIN; else process.env.PUBLIC_ORIGIN = previousOrigin; if (previousKey === undefined) delete process.env.ENCRYPTION_KEY; else process.env.ENCRYPTION_KEY = previousKey; }
});
/** 历史Suno真实数组/JSON字符串只投影Go允许的预览字段；不执行旧任务。 */
test('legacy Suno dashboard preview exposes only Go clip fields without scheduling', async () => {
 assert.equal(typeof TaskArtifactsService, 'function', 'artifact host is implemented');
 const artifacts = new TaskArtifactsService({ pinned: async () => undefined }, {}); const clips = [{ audio_url: 'https://cdn.invalid/audio.mp3', title: 'historical', private_key: 'must-not-escape', metadata: { tags: 'sample' } }, { title: 'no audio' }];
 for (const data of [clips, JSON.stringify(clips)]) { const value = await artifacts.list({ task_id: 'old', platform: 'suno', status: 'SUCCESS', data }, true); assert.deepEqual(value.legacy_audio_clips, [{ audio_url: clips[0].audio_url, title: 'historical', metadata: { tags: 'sample' } }]); assert.deepEqual(value.artifacts, []); }
 assert.equal((await artifacts.list({ task_id: 'old', platform: 'suno', status: 'SUCCESS', data: clips }, false)).legacy_audio_clips, undefined);
});
/** 下载使用真实HTTP流与Range，只读能力不能跟随跳转、携带上游密钥或访问未许可host。 */
test('artifact download streams an allowlisted original source request without credentials', async () => {
 assert.equal(typeof TaskArtifactsService?.prototype.download, 'function', 'artifact streaming host is implemented');
 const source = await readFile(new URL('../../src/modules/plugins/builtin/seed3d/plugin.js', import.meta.url), 'utf8'); const engine = new PluginEngineService(); const inspection = await engine.inspect(source); let calls = 0;
 const provider = createServer((req, res) => { calls++; assert.equal(req.headers.authorization, undefined); assert.equal(req.headers.cookie, undefined); assert.equal(req.headers.range, 'bytes=0-2'); res.writeHead(206, { 'content-type': 'application/zip', 'content-range': 'bytes 0-2/6' }); res.end('zip'); }); await new Promise((resolve) => provider.listen(0, '127.0.0.1', resolve));
 const previous = process.env.TASK_ARTIFACT_ALLOWED_HOSTS; process.env.TASK_ARTIFACT_ALLOWED_HOSTS = '127.0.0.1';
 const row = { task_id: 'task_public', status: 'SUCCESS', data: { content: { file_url: `http://127.0.0.1:${provider.address().port}/result.zip` } } }; const artifacts = new TaskArtifactsService({ pinned: async () => ({ plugin: { source, ...inspection } }), pluginView: (task) => task }, { engine });
 const app = express(); app.get('/content', (req, res, next) => { artifacts.download(row, 'file', req, res).catch(next); }); app.use((error, req, res, next) => { if (res.headersSent) return res.destroy(); res.status(error.getStatus?.() ?? 500).end('rejected'); }); const server = app.listen(0, '127.0.0.1'); await new Promise((resolve) => server.on('listening', resolve));
 try { const response = await fetch(`http://127.0.0.1:${server.address().port}/content`, { headers: { Range: 'bytes=0-2', Cookie: 'session=private', Authorization: 'Bearer private' } }); assert.equal(response.status, 206); assert.equal(response.headers.get('content-security-policy'), "sandbox; default-src 'none'"); assert.equal(response.headers.get('content-range'), 'bytes 0-2/6'); assert.equal(await response.text(), 'zip'); assert.equal(calls, 1); process.env.TASK_ARTIFACT_ALLOWED_HOSTS = 'other.invalid'; const rejected = await fetch(`http://127.0.0.1:${server.address().port}/content`); assert.equal(rejected.status, 503); assert.equal(calls, 1); }
 finally { if (previous === undefined) delete process.env.TASK_ARTIFACT_ALLOWED_HOSTS; else process.env.TASK_ARTIFACT_ALLOWED_HOSTS = previous; await Promise.all([new Promise((resolve) => server.close(resolve)), new Promise((resolve) => provider.close(resolve))]); }
});
