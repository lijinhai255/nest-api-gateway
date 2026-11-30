import { Module } from '@nestjs/common';
import { AppConfigModule } from './config/app-config.module.js';
import { TasksWorkerModule } from './modules/tasks/tasks-worker.module.js';
import { ProvidersModule } from './modules/providers/providers.module.js';
import { ChannelsModule } from './modules/channels/channels.module.js';
import { BillingModule } from './modules/billing/billing.module.js';
import { UsageModule } from './modules/usage/usage.module.js';

/** 装配后台任务需要的共享模块，供 worker.ts 启动。 */
@Module({ imports: [AppConfigModule, TasksWorkerModule, ProvidersModule, ChannelsModule, BillingModule, UsageModule] })
export class WorkerModule {}
