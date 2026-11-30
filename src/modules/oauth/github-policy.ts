import { oauthHash } from './oauth-flow.store.js';
import { oauthError } from './oauth.types.js';
/** @param options 服务端解密Go配置。 @returns 字面开关与必需凭证均真实存在才可执行，不公开secret。 */
export function githubConfigured(options: Record<string, string>): boolean { return options.GitHubOAuthEnabled === 'true' && Boolean(options.GitHubClientId) && Boolean(options.GitHubClientSecret); }
/** @param options 发起/完成配置。 @returns 轮换凭证/Origin后的旧flow失效指纹。 */
export function githubConfigurationFingerprint(options: Record<string, string>): string { return oauthHash('config', JSON.stringify([options.GitHubOAuthEnabled, options.GitHubClientId, options.GitHubClientSecret, process.env.PUBLIC_ORIGIN])); }
/** @param options 当前锁内配置。 @param fingerprint 原配置指纹。 @returns 可执行；禁用/已变配置均不出站。 */
export function assertGithubConfiguration(options: Record<string, string>, fingerprint: string): void { if (!githubConfigured(options))
    oauthError('OAUTH_PROVIDER_DISABLED', 'GitHub login and registration has not been enabled by administrator'); if (githubConfigurationFingerprint(options) !== fingerprint)
    oauthError('OAUTH_CONFIGURATION_CHANGED', 'GitHub OAuth settings changed. Please start again.'); }
