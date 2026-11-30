import { Module } from '@nestjs/common';
import { CommonModule } from '../../common/common.module.js';
import { DatabaseModule } from '../../infrastructure/database/database.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { PricingService } from './pricing.service.js';
import { PricingController } from './pricing.controller.js';

/** 管理价格HTTP与纯计价服务；真实插件元数据由root可选token适配，避免执行层循环依赖。 */
@Module({imports:[DatabaseModule,CommonModule,AuthModule],controllers:[PricingController],providers:[PricingService],exports:[PricingService]})
export class PricingModule {}
