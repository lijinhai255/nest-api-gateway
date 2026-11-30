import { SettingsModule } from '../settings/settings.module.js';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { ObservabilityController } from './observability.controller.js';
import { PerformanceService } from './performance.service.js';
import { SystemInfoService } from './system-info.service.js';

/** 性能查询和真实单节点信息；root统一装配，不在此注册虚拟队列或Redis同步。 */
@Module({ imports: [AuthModule, SettingsModule], controllers: [ObservabilityController], providers: [PerformanceService, SystemInfoService], exports: [PerformanceService] })
export class ObservabilityModule {}
