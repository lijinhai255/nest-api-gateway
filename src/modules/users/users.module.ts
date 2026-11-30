import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { UsersController } from './users.controller.js';
import { UsersService } from './users.service.js';
import { CommonModule } from '../../common/common.module.js';
import { BillingModule } from '../billing/billing.module.js';

/** root 普通用户管理；复用 AuthModule 身份、口令与单次操作授权。 */
@Module({ imports: [AuthModule, CommonModule, BillingModule], controllers: [UsersController], providers: [UsersService] })
export class UsersModule {}
