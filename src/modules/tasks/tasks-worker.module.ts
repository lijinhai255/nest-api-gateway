import { Module } from '@nestjs/common';
import { TasksModule } from './tasks.module.js';

/** 装配提交、轮询、回调处理和最终结算的队列消费者。 */
@Module({ imports: [TasksModule] })
export class TasksWorkerModule {}
