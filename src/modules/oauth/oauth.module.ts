import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../../infrastructure/database/database.module.js';
import { CommonModule } from '../../common/common.module.js';
import { BillingModule } from '../billing/billing.module.js';
import { CriticalRateLimitService } from '../security/critical-rate-limit.service.js';
import { GITHUB_OAUTH_TRANSPORT, type GithubTransport } from './oauth.types.js';
import { GithubClient } from './github.client.js';
import { OAuthFlowStore } from './oauth-flow.store.js';
import { GithubOAuthService } from './github-oauth.service.js';
import { OAuthController } from './oauth.controller.js';
import { GithubBindingController } from './github-binding.controller.js';
/** 固定真实transport；OAuthModule不要求Auth反向导入，避免循环装配。 */
const transport: GithubTransport = { request: (url, init) => fetch(url, init) };
/** Root显式导入后才公开GitHub；生产实体与公开能力仍由Root独立接线。 */
@Module({ imports: [AuthModule, DatabaseModule, CommonModule, BillingModule], controllers: [OAuthController, GithubBindingController], providers: [{ provide: GITHUB_OAUTH_TRANSPORT, useValue: transport }, GithubClient, OAuthFlowStore, GithubOAuthService, CriticalRateLimitService], exports: [GithubOAuthService] })
export class OAuthModule {
}
