import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { ProvidersModule } from '../providers/providers.module.js';
import { CommonModule } from '../../common/common.module.js';
import { ChannelService } from './channel.service.js';
import { ChannelsController } from './channels.controller.js';
import { ChannelOperationsService } from './channel-operations.service.js';

/** 上游渠道、凭证引用、模型支持范围、分组、优先级、权重与健康状态。 */
@Module({ imports: [AuthModule, ProvidersModule, CommonModule], controllers: [ChannelsController], providers: [ChannelService, ChannelOperationsService], exports: [ChannelService] })
export class ChannelsModule {}
