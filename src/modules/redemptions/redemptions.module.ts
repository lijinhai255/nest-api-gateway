import {Module}from'@nestjs/common';
import {DatabaseModule}from'../../infrastructure/database/database.module.js';
import {CommonModule}from'../../common/common.module.js';
import {AuthModule}from'../auth/auth.module.js';
import {RedemptionsService}from'./redemptions.service.js';
import {RedemptionsController}from'./redemptions.controller.js';
/** 只管理兑换凭证；钱包实际加款由Billing事务承担。 */
@Module({imports:[DatabaseModule,CommonModule,AuthModule],providers:[RedemptionsService],controllers:[RedemptionsController],exports:[RedemptionsService]})
export class RedemptionsModule{}
