import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { ApiKeysModule } from '../api-keys/api-keys.module.js';
import { ChannelsModule } from '../channels/channels.module.js';
import { ProvidersModule } from '../providers/providers.module.js';
import { ModelsModule } from '../models/models.module.js';
import { BillingModule } from '../billing/billing.module.js';
import { RelayService } from './relay.service.js';
import { RelayController } from './relay.controller.js';
import { ObservabilityModule } from '../observability/observability.module.js';
import { PricingModule } from '../pricing/pricing.module.js';
import { RequestProcessingModule } from '../request-processing/request-processing.module.js';
import { ToolPricingPolicyService } from './tool-pricing-policy.service.js';

/** 同步与流式请求编排：鉴权上下文、选渠道、参数转换、调用上游、返回结果与结算。 */
@Module({ imports: [AuthModule, ApiKeysModule, ChannelsModule, ProvidersModule, ModelsModule, BillingModule, ObservabilityModule, PricingModule, RequestProcessingModule], controllers: [RelayController], providers: [RelayService, ToolPricingPolicyService] })
export class RelayModule {}
