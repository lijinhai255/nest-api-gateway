import {Module}from'@nestjs/common';
import {CommonModule}from'../../common/common.module.js';
import {DatabaseModule}from'../../infrastructure/database/database.module.js';
import {AuthModule}from'../auth/auth.module.js';
import {BillingModule}from'../billing/billing.module.js';
import {RedemptionsModule}from'../redemptions/redemptions.module.js';
import {CriticalRateLimitService}from'../security/critical-rate-limit.service.js';
import {WalletService}from'./wallet.service.js';
import {WalletController}from'./wallet.controller.js';
/** 钱包与兑换管理完整14路由，复用Auth/Billing，支付宿主不在本模块声明可用。 */
@Module({imports:[CommonModule,DatabaseModule,AuthModule,BillingModule,RedemptionsModule],providers:[WalletService,CriticalRateLimitService],controllers:[WalletController],exports:[WalletService]})
export class WalletModule{}
