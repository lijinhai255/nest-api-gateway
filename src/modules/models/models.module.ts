import { SettingsModule } from '../settings/settings.module.js';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { ModelsService } from './models.service.js';
import { ModelsController } from './models.controller.js';
import { CommonModule } from '../../common/common.module.js';
import { PricingModule } from '../pricing/pricing.module.js';

/** 对外模型目录、模型别名、能力标识，以及客户端模型名到上游模型名的映射。 */
@Module({ imports: [SettingsModule, AuthModule, CommonModule, PricingModule], controllers: [ModelsController], providers: [ModelsService], exports: [ModelsService] })
export class ModelsModule {}
