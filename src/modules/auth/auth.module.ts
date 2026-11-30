import {AccountLifecycleModule} from '../account-lifecycle/account-lifecycle.module.js';
import { Module } from '@nestjs/common';
import { AuditStorageModule } from '../audit-storage/audit-storage.module.js';
import { AuthorizationModule } from '../authorization/authorization.module.js';
import { CommonModule } from '../../common/common.module.js';
import { CriticalRateLimitService } from '../security/critical-rate-limit.service.js';
import { TwoFactorService } from '../security/two-factor.service.js';
import { TwoFactorController } from '../security/two-factor.controller.js';
import { DatabaseModule } from '../../infrastructure/database/database.module.js';
import { AuthController } from './auth.controller.js';
import { AccessTokensController } from '../security/access-tokens.controller.js';
import { AccessTokensService } from '../security/access-tokens.service.js';
import { SessionController } from '../security/session.controller.js';
import { AuthService } from './auth.service.js';
import { BillingModule } from '../billing/billing.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';

/** 管理端口令登录、服务器会话和单次敏感操作凭证；API Key 鉴权在 api-keys。 */
@Module({ imports: [AccountLifecycleModule, DatabaseModule, CommonModule, BillingModule, NotificationsModule, AuthorizationModule, AuditStorageModule], controllers: [AuthController, SessionController, AccessTokensController, TwoFactorController], providers: [AuthService, AccessTokensService, TwoFactorService, CriticalRateLimitService], exports: [AuthService, NotificationsModule] })
export class AuthModule {}
