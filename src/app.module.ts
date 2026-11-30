import { OAuthModule } from './modules/oauth/oauth.module.js';
import {AuditReaderModule} from './modules/audit-reader/audit-reader.module.js';
import { KeyUsageModule } from './modules/key-usage/key-usage.module.js';
import { RecoveryModule } from './modules/recovery/recovery.module.js';
import { SettingsModule } from './modules/settings/settings.module.js';
import { TaskRuntimeModule } from './modules/task-runtime/task-runtime.module.js';
import { RuntimePluginSourceModule } from './modules/pricing/runtime-plugin-source.module.js';
import { WalletModule } from './modules/wallet/wallet.module.js';
import { Module } from '@nestjs/common';
import { AppConfigModule } from './config/app-config.module.js';
import { UsersModule } from './modules/users/users.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { ApiKeysModule } from './modules/api-keys/api-keys.module.js';
import { ChannelsModule } from './modules/channels/channels.module.js';
import { ModelsModule } from './modules/models/models.module.js';
import { ProvidersModule } from './modules/providers/providers.module.js';
import { RelayModule } from './modules/relay/relay.module.js';
import { BillingModule } from './modules/billing/billing.module.js';
import { UsageModule } from './modules/usage/usage.module.js';
import { TasksApiModule } from './modules/tasks/tasks-api.module.js';
import { HealthModule } from './modules/health/health.module.js';
import { StatusModule } from './modules/status/status.controller.js';
import { CommonModule } from './common/common.module.js';
import { ObservabilityModule } from './modules/observability/observability.module.js';
import { CatalogModule } from './modules/catalog/catalog.module.js';
import { PluginsModule } from './modules/plugins/plugins.module.js';
import { RequestProcessingModule } from './modules/request-processing/request-processing.module.js';
import { PricingModule } from './modules/pricing/pricing.module.js';

/** 装配 HTTP API 使用的业务模块，供 main.ts 启动。 */
@Module({
  imports: [AppConfigModule, CommonModule, AuthModule, AuditReaderModule, OAuthModule, RecoveryModule, SettingsModule, RuntimePluginSourceModule, TaskRuntimeModule, ModelsModule, WalletModule, UsersModule, ApiKeysModule, KeyUsageModule, ChannelsModule, ProvidersModule, RelayModule, BillingModule, UsageModule, TasksApiModule, HealthModule, ObservabilityModule, CatalogModule, PricingModule, PluginsModule, RequestProcessingModule, StatusModule],
})
export class AppModule {}
