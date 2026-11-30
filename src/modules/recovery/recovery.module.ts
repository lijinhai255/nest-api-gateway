import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../../infrastructure/database/database.module.js';
import { CommonModule } from '../../common/common.module.js';
import { CriticalRateLimitService } from '../security/critical-rate-limit.service.js';
import { AccountMailService } from '../notifications/account-mail.service.js';
import { RecoveryService } from './recovery.service.js';
import { RecoveryController } from './recovery.controller.js';
import { EmailBindingService } from './email-binding.service.js';
import { EmailBindingController } from './email-binding.controller.js';
import { BillingModule } from '../billing/billing.module.js';

/** 根协调者显式装配后才公开注册/恢复；唯一数据库与当前加密选项，不创建独立邮件配置。 */
@Module({ imports: [AuthModule, DatabaseModule, CommonModule, BillingModule], controllers: [RecoveryController, EmailBindingController], providers: [RecoveryService, EmailBindingService, AccountMailService, CriticalRateLimitService], exports: [RecoveryService, AccountMailService] })
export class RecoveryModule {}
