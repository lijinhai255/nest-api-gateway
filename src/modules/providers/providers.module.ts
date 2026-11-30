import { Module } from '@nestjs/common';
import { ProviderService } from './provider.service.js';

/** 厂商协议适配与适配器注册；不承担用户额度和渠道数据库管理。 */
@Module({ providers: [ProviderService], exports: [ProviderService] })
export class ProvidersModule {}
