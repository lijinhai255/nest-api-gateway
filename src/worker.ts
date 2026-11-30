import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import { WorkerModule } from './worker.module.js';

/**
 * 初始化独立 Worker 依赖容器并注册优雅关闭钩子，不创建 HTTP 监听器。
 * @returns 显式启用消费者则保持进程；默认只验证初始化并关闭。
 * @throws Worker 所需依赖初始化失败时拒绝启动。
 */
async function bootstrapWorker(): Promise<void> {
  // app 是后台任务进程的依赖容器，只装配 Worker 所需的业务模块。
  const app = await NestFactory.createApplicationContext(WorkerModule);
  app.enableShutdownHooks();
  if (process.env.TASK_WORKER_ENABLED === 'true') {
    Logger.log('Worker module graph initialized; durable task consumers are running.', 'Bootstrap');
    return;
  }
  Logger.log('Worker module graph initialized; task consumers are disabled.', 'Bootstrap');
  // 默认验证模式关闭数据库连接；实际消费者只由显式启用的独立Worker运行。
  await app.close();
}

// error 来自 Worker 初始化；报告失败后设置非零退出码。
void bootstrapWorker().catch((error: unknown) => {
  console.error('Task worker startup failed:', error);
  process.exitCode = 1;
});
