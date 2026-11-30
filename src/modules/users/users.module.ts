import {AccountLifecycleModule} from '../account-lifecycle/account-lifecycle.module.js';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { UsersController } from './users.controller.js';
import { UsersService } from './users.service.js';
import { CommonModule } from '../../common/common.module.js';
import { AuthorizationModule } from '../authorization/authorization.module.js';
import { BillingModule } from '../billing/billing.module.js';
import { AuditStorageModule } from '../audit-storage/audit-storage.module.js';

/** Admin/Root普通用户管理；复用Auth身份/proof、U0角色/策略锁和Billing唯一资金宿主。 */
@Module({ imports: [AccountLifecycleModule, AuthModule, CommonModule, BillingModule, AuthorizationModule, AuditStorageModule], controllers: [UsersController], providers: [UsersService] })
export class UsersModule {}
