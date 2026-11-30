import { Module } from '@nestjs/common';
import { HealthController } from './health.controller.js';

/** 将存活检查注册到 HTTP 入口。 */
@Module({ controllers: [HealthController] })
export class HealthModule {}
