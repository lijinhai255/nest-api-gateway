import { RuntimePluginSourceModule } from './modules/pricing/runtime-plugin-source.module.js';
import { TaskRuntimeModule } from './modules/task-runtime/task-runtime.module.js';
import { Injectable,Logger,Module,type OnApplicationShutdown } from '@nestjs/common';
import { AppConfigModule } from './config/app-config.module.js';
import { TasksWorkerModule } from './modules/tasks/tasks-worker.module.js';
import { ProvidersModule } from './modules/providers/providers.module.js';
import { ChannelsModule } from './modules/channels/channels.module.js';
import { BillingModule } from './modules/billing/billing.module.js';
import { UsageModule } from './modules/usage/usage.module.js';

/** 在Nest销毁各模块资源后记录去敏关闭结果，供运维确认消费者与连接池已退出。 */
@Injectable()
class WorkerLifecycleService implements OnApplicationShutdown {
  /** @returns 全部module destroy/dispose之后记录完成，不输出任务或数据库内容。 */
  onApplicationShutdown():void { Logger.log('Worker database and task consumers closed.', 'Bootstrap'); }
}

/** 装配后台任务需要的共享模块，供 worker.ts 启动。 */
@Module({ imports: [AppConfigModule, RuntimePluginSourceModule, TaskRuntimeModule, TasksWorkerModule, ProvidersModule, ChannelsModule, BillingModule, UsageModule], providers:[WorkerLifecycleService] })
export class WorkerModule {}
