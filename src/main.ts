import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { AppModule } from './app.module.js';
import { setupOpenApi } from './openapi.js';
import { ValidationPipe } from '@nestjs/common';
import { ApiErrorFilter } from './common/api-error.filter.js';
import { configureTrustedProxies } from './common/trusted-proxies.js';

/**
 * 创建 HTTP API 进程并监听配置地址；启用进程信号触发的优雅关闭。
 * @returns HTTP 监听完成后兑现，后续由 Nest 的生命周期管理进程。
 * @throws 端口无效、依赖初始化失败或端口监听失败时拒绝启动。
 */
async function bootstrap(): Promise<void> {
  // app保存原始JSON供schema数字精度核对；Nest默认JSON解析/100KiB上限保持不变，业务仍读取req.body。
  const app = await NestFactory.create(AppModule, { rawBody: true });
  // config 读取环境文件或启动参数中的监听地址与端口。
  const config = app.get(ConfigService);
  // port 是 HTTP 监听端口，省略配置时为 3100。
  const port = Number(config.get<string>('PORT') ?? '3100');
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535');
  }
  configureTrustedProxies(app.getHttpAdapter().getInstance(),config.get<string>('TRUSTED_PROXIES'));
  app.enableShutdownHooks();
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.useGlobalFilters(new ApiErrorFilter());
  setupOpenApi(app);
  await app.listen(port, config.get<string>('HOST') ?? '127.0.0.1');
}

// error 来自启动阶段；报告失败后设置非零退出码。
void bootstrap().catch((error: unknown) => {
  console.error('Gateway API startup failed:', error);
  process.exitCode = 1;
});
