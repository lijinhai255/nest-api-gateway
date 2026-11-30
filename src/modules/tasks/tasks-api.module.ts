import { Module } from '@nestjs/common';
import { TasksModule } from './tasks.module.js';

/** 装配提交、查询、结果和回调接口；不在 HTTP 进程执行轮询循环。 */
@Module({ imports: [TasksModule] })
export class TasksApiModule {}
