import { Module } from '@nestjs/common';

/** 共享任务状态与业务规则；API 提交入口和 Worker 均依赖此模块。 */
@Module({})
export class TasksModule {}
