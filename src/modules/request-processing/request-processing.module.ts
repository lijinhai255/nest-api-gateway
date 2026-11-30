import { Module } from '@nestjs/common';
import {ChannelsModule} from '../channels/channels.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { PluginsModule } from '../plugins/plugins.module.js';
import { ConfigValidationService } from './config-validation.service.js';
import { RequestProcessingService } from './request-processing.service.js';
import { RequestProcessingController } from './request-processing.controller.js';

/** 实例设置和有序stage；Relay可以导入本模块复用prepare，不创建循环任务依赖。 */
@Module({ imports: [AuthModule, PluginsModule, ChannelsModule], controllers: [RequestProcessingController], providers: [ConfigValidationService, RequestProcessingService], exports: [RequestProcessingService] })
export class RequestProcessingModule {}
