import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

// listener 临时申请本机空闲端口，避免与已有开发服务冲突。
const listener = net.createServer();
await new Promise((resolve) => listener.listen(0, '127.0.0.1', resolve));
// port 来自操作系统分配，随后交给待验证的 API 进程使用。
const port = listener.address().port;
await new Promise((resolve) => listener.close(resolve));

// app 使用当前 Node 可执行文件启动已编译 API，仅监听回环地址。
const app = spawn(process.execPath, ['dist/main.js'], {
  env: { ...process.env, HOST: '127.0.0.1', PORT: String(port) },
  stdio: ['ignore', 'pipe', 'pipe'],
});
// logs 收集启动诊断，只有验证失败时才用于断言消息。
let logs = '';
// chunk 是 API 子进程输出的诊断片段，追加到启动日志。
app.stdout.on('data', (chunk) => { logs += chunk; });
app.stderr.on('data', (chunk) => { logs += chunk; });
try {
  // response 保存实际存活请求的响应，服务启动前可能尚未取得。
  let response;
  // 首次迁移与21份隔离插件编译需要冷启动时间；最多120秒，每轮仍只等待200毫秒。
  const startupDeadline = Date.now() + 120000;
  while (Date.now() < startupDeadline) {
    if (app.exitCode !== null) throw new Error(logs);
    try {
      response = await fetch(`http://127.0.0.1:${port}/health/live`, {
        signal: AbortSignal.timeout(500),
      });
      if (response.ok) break;
    } catch {
      // 服务尚未开始监听时短暂等待；超出轮数后交由响应断言报告失败。
    }
    await delay(200);
  }
  assert.equal(response?.status, 200, logs);
  assert.deepEqual(await response.json(), { status: 'ok', service: 'gateway-api' });
  console.log('PASS: API bootstrap and GET /health/live');

  // specResponse 验证实际 HTTP 暴露的 OpenAPI；specification 是前端/Python 可共享的契约。
  const specResponse = await fetch(`http://127.0.0.1:${port}/docs-json`);
  assert.equal(specResponse.status, 200);
  const specification = await specResponse.json();
  assert.ok(specification.paths['/health/live'].get.responses['200']);
  assert.ok(specification.paths['/v1/chat/completions'].post.security.some((entry) => entry['api-key']));
  // docsResponse 检查交互文档页面随服务一起交付，无需独立第三方站点。
  const docsResponse = await fetch(`http://127.0.0.1:${port}/docs`);
  assert.match(await docsResponse.text(), /Swagger UI/);
  console.log('PASS: live Swagger UI and OpenAPI contract');

  // unauthorized 验证模型接口真实执行鉴权，匿名调用不会被当作演示成功。
  const unauthorized = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'unconfigured', messages: [{ role: 'user', content: 'hello' }] }),
  });
  assert.equal(unauthorized.status, 401);
  assert.ok((await unauthorized.json()).error);
  console.log('PASS: relay rejects unauthenticated requests with OpenAI error format');
} finally {
  app.kill('SIGTERM');
  await new Promise((resolve) => {
    if (app.exitCode !== null || app.signalCode !== null) return resolve();
    // timeout 是本次启动验证的关闭期限，5 秒后仅强制结束自己启动的子进程。
    const timeout = setTimeout(() => { app.kill('SIGKILL'); resolve(); }, 5000);
    app.once('exit', () => { clearTimeout(timeout); resolve(); });
  });
}

// worker 是独立 Worker 入口的执行结果；当前没有消费者，初始化后应退出。
const worker = spawnSync(process.execPath, ['dist/worker.js'], {
  encoding: 'utf8', timeout: 60000,
});
assert.equal(worker.status, 0, worker.stderr);
assert.match(worker.stdout, /Worker module graph initialized/);
console.log('PASS: standalone Worker container initializes and exits cleanly');

// invalidPort 使用无效环境配置验证入口能拒绝启动并返回非零退出码。
const invalidPort = spawnSync(process.execPath, ['dist/main.js'], {
  env: { ...process.env, PORT: 'invalid' }, encoding: 'utf8', timeout: 15000,
});
assert.equal(invalidPort.status, 1);
assert.match(invalidPort.stderr, /PORT must be an integer/);
console.log('PASS: invalid HTTP port is rejected');
