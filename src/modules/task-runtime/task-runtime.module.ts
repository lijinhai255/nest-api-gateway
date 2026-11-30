import { Module } from '@nestjs/common';
import { PluginsModule } from '../plugins/plugins.module.js';
import { ApiKeysModule } from '../api-keys/api-keys.module.js';
import { ChannelsModule } from '../channels/channels.module.js';
import { PricingModule } from '../pricing/pricing.module.js';
import { BillingModule } from '../billing/billing.module.js';
import { TaskJobsService } from './task-jobs.service.js';
import { TaskHttpService } from './task-http.service.js';
import { TaskRuntimeController } from './task-runtime.controller.js';
import { AuthModule } from '../auth/auth.module.js';
import { TaskArtifactsService } from './task-artifacts.service.js';
import { TaskArtifactsController } from './task-artifacts.controller.js';
import { TaskWorkerService } from './task-worker.service.js';

/** 实际有界JSON任务宿主；readonly PricingPluginSource适配器由根应用全局提供，缺失即拒绝付费出站。 */
@Module({ imports: [AuthModule, PluginsModule, ApiKeysModule, ChannelsModule, PricingModule, BillingModule], controllers: [TaskRuntimeController, TaskArtifactsController], providers: [TaskJobsService, TaskHttpService, TaskArtifactsService, TaskWorkerService], exports: [TaskJobsService, TaskHttpService, TaskArtifactsService, TaskWorkerService] })
export class TaskRuntimeModule {}
