import { AuthorizationPolicyEntity } from '../../../modules/authorization/authorization.entities.js';
import { AuditLogEntity, AuditImportReceiptEntity } from '../../../modules/audit-storage/audit.entities.js';
import { OAuthFlowEntity, OAuthIdentityClaimEntity } from '../../../modules/oauth/oauth.entities.js';
import { ManualQuotaAdjustmentEntity } from '../../../modules/billing/manual-quota.entity.js';
import { SystemSetupEntity } from '../../../modules/auth/setup-state.js';
import { RootBootstrapReceiptEntity } from '../../../modules/billing/root-bootstrap.entity.js';
import { AccountCreationReceiptEntity } from '../../../modules/billing/account-creation.entity.js';
import { AccountVerificationEntity } from '../../../modules/recovery/recovery.entities.js';
import { UserEntity, SessionEntity, ProofEntity, ThrottleEntity, SettingEntity } from './identity.entities.js';
import { ChannelEntity } from './channel.entities.js';
import { ApiKeyEntity } from './key.entities.js';
import { ModelPriceEntity, LedgerEntity, UsageLogEntity } from './billing.entities.js';
import { GoImportEntity, GoSourceEntity, GoQuotaEntity, GoPerformanceEntity } from './source.entities.js';
import { catalogEntities } from './catalog.entities.js';
import { SecurityAuditEventEntity } from '../../../modules/security/security-audit.entity.js';
import { AccessTokenEntity } from '../../../modules/security/access-token.entity.js';
import { TwoFactorEntity, TwoFactorBackupCodeEntity, AuthFlowEntity } from '../../../modules/security/two-factor.entities.js';
import { RedemptionEntity, WalletTopUpEntity, WalletTransactionEntity } from './wallet.entities.js';
import { PluginJobEntity } from '../../../modules/task-runtime/task-jobs.entity.js';
import { pluginEntities } from '../../../modules/plugins/plugins.entities.js';

export { AuditLogEntity, AuditImportReceiptEntity, AuthorizationPolicyEntity, OAuthFlowEntity, OAuthIdentityClaimEntity, ManualQuotaAdjustmentEntity, SystemSetupEntity, RootBootstrapReceiptEntity, AccountCreationReceiptEntity, UserEntity, SessionEntity, ProofEntity, ThrottleEntity, SettingEntity, ChannelEntity, ApiKeyEntity, ModelPriceEntity, LedgerEntity, UsageLogEntity };
export type { UserRow } from './identity.entities.js';
export type { ChannelRow } from './channel.entities.js';
export type { ApiKeyRow } from './key.entities.js';
/** gatewayEntities 是唯一 DataSource 的明确实体清单；不包含 ORM 自己创建的迁移表。 */
export const gatewayEntities = [AuditLogEntity, AuditImportReceiptEntity, AuthorizationPolicyEntity, OAuthFlowEntity, OAuthIdentityClaimEntity, ManualQuotaAdjustmentEntity, SystemSetupEntity, RootBootstrapReceiptEntity, UserEntity, SessionEntity, ProofEntity, ThrottleEntity, SettingEntity, ChannelEntity, ApiKeyEntity, ModelPriceEntity, LedgerEntity, UsageLogEntity, GoImportEntity, GoSourceEntity, GoQuotaEntity, GoPerformanceEntity, ...catalogEntities, SecurityAuditEventEntity, AccessTokenEntity, TwoFactorEntity, TwoFactorBackupCodeEntity, AuthFlowEntity, ...pluginEntities, AccountCreationReceiptEntity, PluginJobEntity, AccountVerificationEntity, RedemptionEntity, WalletTopUpEntity, WalletTransactionEntity];
