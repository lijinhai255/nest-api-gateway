import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../infrastructure/database/database.module.js';
import { BillingService } from './billing.service.js';

/** 价格、额度预留、扣费流水、结算与退额；金额使用整数最小单位或精确十进制。 */
@Module({ imports: [DatabaseModule], providers: [BillingService], exports: [BillingService] })
export class BillingModule {}
