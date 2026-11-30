import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import { WorkerModule } from './worker.module.js';

/**
 * 初始化独立 Worker 依赖容器并注册优雅关闭钩子，不创建 HTTP 监听器。
 * @returns 模块初始化完成后兑现；当前没有队列连接，进程随后自然退出。
 * @throws Worker 所需依赖初始化失败时拒绝启动。
 */
async function bootstrapWorker(): Promise<void> {
  // app 是后台任务进程的依赖容器，只装配 Worker 所需的业务模块。
  const app = await NestFactory.createApplicationContext(WorkerModule);
  app.enableShutdownHooks();
  Logger.log('Worker module graph initialized; no queue processors are registered yet.', 'Bootstrap');
  // 当前没有消费者，显式关闭数据库连接，使初始化验证结束后不保留空闲连接池。
  await app.close();
}

// error 来自 Worker 初始化；报告失败后设置非零退出码。
void bootstrapWorker().catch((error: unknown) => {
  console.error('Task worker startup failed:', error);
  process.exitCode = 1;
});
