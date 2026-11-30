import { BadRequestException } from '@nestjs/common';
import type { Request } from 'express';
import type { PermissionMatrix } from '../authorization/authorization.types.js';
import { permissionCatalog, ADMIN_BASELINE_ACTIONS } from '../authorization/permission.catalog.js';

/** Go AccessTokenResource 的显示字典，权限仍按每次真实用户角色和具体请求执行。 */
interface Resource {
  /** personal/admin/system 分组。 */ group: string;
  /** Go resource 字符串。 */ resource: string;
  /** 前端现有翻译键。 */ label_key: string;
  /** 最低角色，不自动提升用户的后端权限。 */ minRole: number;
  /** 当前声明的 action 名称。 */ actions: string[];
}
/** 静态目录来自 Go service/access_token_scope.go 和 authz 资源；不包含令牌或私密配置。 */
const resources: Resource[] = [
  { group: 'personal', resource: 'profile', label_key: 'Profile', minRole: 1, actions: ['read', 'write'] },
  { group: 'personal', resource: 'api_key', label_key: 'API keys', minRole: 1, actions: ['read', 'write', 'reveal'] },
  { group: 'personal', resource: 'usage', label_key: 'Usage', minRole: 1, actions: ['read'] },
  { group: 'personal', resource: 'wallet', label_key: 'Wallet', minRole: 1, actions: ['read', 'write'] },
  { group: 'personal', resource: 'account_security', label_key: 'Account security', minRole: 1, actions: ['read', 'write'] },
  { group: 'admin', resource: 'user', label_key: 'Users', minRole: 10, actions: ['read', 'write'] },
  { group: 'admin', resource: 'billing', label_key: 'Billing management', minRole: 10, actions: ['read', 'write'] },
  { group: 'admin', resource: 'model', label_key: 'Models', minRole: 10, actions: ['read', 'write'] },
  { group: 'admin', resource: 'deployment', label_key: 'Deployments', minRole: 10, actions: ['read', 'write'] },
  { group: 'admin', resource: 'log', label_key: 'Logs', minRole: 10, actions: ['read'] },
  { group: 'admin', resource: 'redemption', label_key: 'Redemption codes', minRole: 10, actions: ['read', 'write'] },
  { group: 'admin', resource: 'group', label_key: 'Groups', minRole: 10, actions: ['read', 'write'] },
  { group: 'system', resource: 'option', label_key: 'System settings', minRole: 100, actions: ['read', 'write'] },
  { group: 'system', resource: 'plugin', label_key: 'Task plugins', minRole: 100, actions: ['read', 'write'] },
  { group: 'system', resource: 'ops', label_key: 'Operations', minRole: 100, actions: ['read', 'write'] },
];

/** 来源Go目录的真实翻译键；不把敏感action统一伪装为普通Edit。 */
const actionLabels: Record<string, { label_key: string; description_key: string }> = {
  "profile:read": {
    "label_key": "View",
    "description_key": "View your profile, groups, and available models."
  },
  "profile:write": {
    "label_key": "Edit",
    "description_key": "Change your display name and personal settings."
  },
  "api_key:read": {
    "label_key": "View",
    "description_key": "View API keys and their settings without the full key."
  },
  "api_key:write": {
    "label_key": "Edit",
    "description_key": "Create, edit, and delete API keys."
  },
  "api_key:reveal": {
    "label_key": "Reveal full keys",
    "description_key": "View complete API keys."
  },
  "usage:read": {
    "label_key": "View",
    "description_key": "View your usage logs, statistics, tasks, and audit logs."
  },
  "wallet:read": {
    "label_key": "View",
    "description_key": "View balance, top-up records, subscriptions, and referral information."
  },
  "wallet:write": {
    "label_key": "Edit",
    "description_key": "Top up, pay for subscriptions, check in, and transfer referral rewards."
  },
  "account_security:read": {
    "label_key": "View",
    "description_key": "View Passkey, two-factor, and sign-in binding status."
  },
  "account_security:write": {
    "label_key": "Edit",
    "description_key": "Includes changes that require security verification, such as password, two-factor settings, and account deletion."
  },
  "user:read": {
    "label_key": "View",
    "description_key": "View users, their sign-in bindings, and permission settings."
  },
  "user:write": {
    "label_key": "Edit",
    "description_key": "Create, edit, disable, and delete users, and reset their security settings."
  },
  "billing:read": {
    "label_key": "View",
    "description_key": "View all top-up records, subscription plans, and user subscriptions."
  },
  "billing:write": {
    "label_key": "Edit",
    "description_key": "Complete top-up orders and manage subscription plans and user subscriptions."
  },
  "model:read": {
    "label_key": "View",
    "description_key": "View models and vendors, and preview upstream sync."
  },
  "model:write": {
    "label_key": "Edit",
    "description_key": "Edit models and vendors, and sync them from upstream."
  },
  "deployment:read": {
    "label_key": "View",
    "description_key": "View deployments and price estimates."
  },
  "deployment:write": {
    "label_key": "Edit",
    "description_key": "Create, edit, and delete deployments, and test connections."
  },
  "log:read": {
    "label_key": "View",
    "description_key": "View all users' usage logs, statistics, and tasks."
  },
  "redemption:read": {
    "label_key": "View",
    "description_key": "View redemption codes."
  },
  "redemption:write": {
    "label_key": "Edit",
    "description_key": "Create, edit, and delete redemption codes."
  },
  "group:read": {
    "label_key": "View",
    "description_key": "View groups and prefill groups."
  },
  "group:write": {
    "label_key": "Edit",
    "description_key": "Create, edit, and delete prefill groups."
  },
  "option:read": {
    "label_key": "View",
    "description_key": "View system settings, custom OAuth providers, and price sync sources."
  },
  "option:write": {
    "label_key": "Edit",
    "description_key": "Change system settings and custom OAuth providers, and sync prices."
  },
  "plugin:read": {
    "label_key": "View",
    "description_key": "View installed task plugins and their settings."
  },
  "plugin:write": {
    "label_key": "Edit",
    "description_key": "Install, configure, test, and remove task plugins."
  },
  "ops:read": {
    "label_key": "View",
    "description_key": "View performance, system tasks, and system information."
  },
  "ops:write": {
    "label_key": "Edit",
    "description_key": "Run and manage maintenance tasks and performance settings."
  },
  "channel:read": {
    "label_key": "Read channels",
    "description_key": "View channel lists and details without secrets."
  },
  "channel:operate": {
    "label_key": "Operate channels",
    "description_key": "Test channels, refresh balances, and enable/disable individual, batch, or tagged channels."
  },
  "channel:write": {
    "label_key": "Edit channel routing",
    "description_key": "Edit non-sensitive settings such as models, groups, and routing rules."
  },
  "channel:sensitive_write": {
    "label_key": "Edit sensitive channel settings",
    "description_key": "Create channels or edit keys, base URLs, and overrides."
  },
  "channel:secret_view": {
    "label_key": "View channel secrets",
    "description_key": "Reserved for viewing complete channel keys after secure verification."
  },
  "audit:read": {
    "label_key": "View other accounts' audit logs",
    "description_key": "View audit records from user and admin roles. Root records are always excluded."
  },
  "task_plugin:bind": {
    "label_key": "Bind task plugins",
    "description_key": "List registered task plugins and bind them when creating or editing task plugin channels."
  }
};

/**
 * 按Go请求契约规范令牌名称，先trim再按Unicode字符限制。
 * @param value 请求JSON中的name，不做类型强制转换。
 * @returns 1–64字符的去除首尾空白名称。
 * @throws 非字符串/空白/超长时返回400，且调用方不得消费proof。
 */
export function normalizeAccessTokenName(value: unknown): string {
  if (typeof value !== 'string') throw new BadRequestException({ code: 'ACCESS_TOKEN_NAME_INVALID', message: 'Access token name must be 1 to 64 characters.' });
  const name = value.trim();
  if (!name || [...name].length > 64) throw new BadRequestException({ code: 'ACCESS_TOKEN_NAME_INVALID', message: 'Access token name must be 1 to 64 characters.' });
  return name;
}

/** @param value 外部 scope 数组；返回去重排序名称，拒绝空数组和未知格式。 */
export function normalizeScopeNames(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 128 || value.some((scope) => typeof scope !== 'string' || !scope.trim() || scope.trim().length > 64)) throw new BadRequestException({ code: 'ACCESS_TOKEN_SCOPE_INVALID', message: 'Select at least one valid permission.' });
  return [...new Set(value.map((scope: string) => scope.trim()))].sort();
}

/**
 * 按Go静态minRole加当前authz矩阵构造可授予目录，不把动态动作当成额外路由scope。
 * @param role 服务器当前用户角色。
 * @param matrix 当前规则有效矩阵；生产调用必须传入，省略只提供纯函数的Go默认baseline。
 * @returns 原Go分组/资源顺序；不可授动作、空资源与空组被省略，每次返回独立对象。
 */
export function accessTokenCatalog(role: number, matrix?: PermissionMatrix) {
  // dynamic是Go注册目录，Admin按当前matrix逐action过滤；Root保留来源fast-allow。
  const dynamic = role < 10 ? [] : permissionCatalog().map((resource) => ({
    resource: resource.resource, label_key: resource.label_key,
    actions: resource.actions.filter(({action}) => role >= 100 || (matrix ? matrix[resource.resource]?.[action] === true : resource.resource === 'channel' && ADMIN_BASELINE_ACTIONS.includes(action))),
  })).filter((resource) => resource.actions.length > 0);
  return ['personal', 'admin', 'system'].map((group) => ({ group, resources: [
    ...resources.filter((resource) => resource.group === group && role >= resource.minRole).map((resource) => ({ resource: resource.resource, label_key: resource.label_key, actions: resource.actions.map((action) => ({ action, ...actionLabels[`${resource.resource}:${action}`]! })) })),
    ...(group === 'admin' ? dynamic : []),
  ] })).filter((group) => group.resources.length > 0);
}

/** @returns 完整静态资源后接authz注册资源的标签字典；撤权不丢失历史grant说明。 */
export function accessTokenScopeDictionary() {
  return [...resources.map((resource) => ({resource: resource.resource, label_key: resource.label_key, actions: resource.actions.map((action) => ({action, ...actionLabels[`${resource.resource}:${action}`]!}))})), ...permissionCatalog()];
}

/**
 * 根据本次真实目录规范grant；原token的stored scopes不由此函数改写。
 * @param value 外部scope数组。
 * @param role 当前授予者真实角色。
 * @param matrix 同次真实规则矩阵；纯函数省略时仅用默认baseline。
 * @returns 去重、排序且当前均可授予的精确scope，无通配符。
 * @throws 顺序与Go相同：逐规范scope区分未知Invalid和已知不可授Forbidden。
 */
export function normalizeTokenScopes(value: unknown, role: number, matrix?: PermissionMatrix): string[] {
  // scopes冻结外部输入；known完整标签，grantable仅本次当前用户能力，三者不可混用。
  const scopes = normalizeScopeNames(value);
  const known = new Set(accessTokenScopeDictionary().flatMap((resource) => resource.actions.map((action) => `${resource.resource}:${action.action}`)));
  const grantable = new Set(accessTokenCatalog(role, matrix).flatMap((group) => group.resources.flatMap((resource) => resource.actions.map((action) => `${resource.resource}:${action.action}`))));
  for (const scope of scopes) {
    if (grantable.has(scope)) continue;
    if (!known.has(scope)) throw new BadRequestException({ code: 'ACCESS_TOKEN_SCOPE_INVALID', message: 'Select at least one valid permission.' });
    throw new BadRequestException({ code: 'ACCESS_TOKEN_SCOPE_FORBIDDEN', message: 'You cannot grant one or more of these permissions.' });
  }
  return scopes;
}

/** 路由规则：session永远拒绝PAT；any只免scope检查，控制器仍独立授权。 */
export type AccessTokenRouteRule = { kind: 'scope'; scope: string } | { kind: 'session' | 'any' };

/** 源自 QuantumNous/new-api 的静态路由权限与channel声明，独立保存后运行不依赖Go目录。 */
const declaredRoutes: Record<string, AccessTokenRouteRule> = {
  // 全站审计Reader由Root同期接线；这里只声明Go精确静态scope，不放开其它Audit动作。
  "GET /api/audit": {kind: 'scope', scope: 'audit:read'},
  "GET /api/task_plugin_options": { kind: 'scope', scope: 'task_plugin:bind' },
  "GET /api/models": {
    "kind": "scope",
    "scope": "profile:read"
  },
  "GET /api/status/test": {
    "kind": "scope",
    "scope": "log:read"
  },
  "POST /api/oauth/email/bind/start": {
    "kind": "scope",
    "scope": "account_security:write"
  },
  "POST /api/oauth/email/bind/resend": {
    "kind": "scope",
    "scope": "account_security:write"
  },
  "POST /api/oauth/email/bind": {
    "kind": "scope",
    "scope": "account_security:write"
  },
  "POST /api/oauth/wechat/bind": {
    "kind": "scope",
    "scope": "account_security:write"
  },
  "GET /api/user/self/groups": {
    "kind": "scope",
    "scope": "profile:read"
  },
  "GET /api/user/self": {
    "kind": "scope",
    "scope": "profile:read"
  },
  "GET /api/user/models": {
    "kind": "scope",
    "scope": "profile:read"
  },
  "PUT /api/user/self": {
    "kind": "scope",
    "scope": "profile:write"
  },
  "DELETE /api/user/self": {
    "kind": "scope",
    "scope": "account_security:write"
  },
  "GET /api/user/passkey": {
    "kind": "scope",
    "scope": "account_security:read"
  },
  "POST /api/user/passkey/register/begin": {
    "kind": "scope",
    "scope": "account_security:write"
  },
  "POST /api/user/passkey/register/finish": {
    "kind": "scope",
    "scope": "account_security:write"
  },
  "DELETE /api/user/passkey": {
    "kind": "scope",
    "scope": "account_security:write"
  },
  "GET /api/user/aff": {
    "kind": "scope",
    "scope": "wallet:read"
  },
  "GET /api/user/topup/info": {
    "kind": "scope",
    "scope": "wallet:read"
  },
  "GET /api/user/topup/self": {
    "kind": "scope",
    "scope": "wallet:read"
  },
  "POST /api/user/topup": {
    "kind": "scope",
    "scope": "wallet:write"
  },
  "POST /api/user/pay": {
    "kind": "scope",
    "scope": "wallet:write"
  },
  "POST /api/user/amount": {
    "kind": "scope",
    "scope": "wallet:read"
  },
  "POST /api/user/stripe/pay": {
    "kind": "scope",
    "scope": "wallet:write"
  },
  "POST /api/user/stripe/amount": {
    "kind": "scope",
    "scope": "wallet:read"
  },
  "POST /api/user/creem/pay": {
    "kind": "scope",
    "scope": "wallet:write"
  },
  "POST /api/user/waffo/amount": {
    "kind": "scope",
    "scope": "wallet:read"
  },
  "POST /api/user/waffo/pay": {
    "kind": "scope",
    "scope": "wallet:write"
  },
  "POST /api/user/waffo-pancake/amount": {
    "kind": "scope",
    "scope": "wallet:read"
  },
  "POST /api/user/waffo-pancake/pay": {
    "kind": "scope",
    "scope": "wallet:write"
  },
  "POST /api/user/aff_transfer": {
    "kind": "scope",
    "scope": "wallet:write"
  },
  "PUT /api/user/setting": {
    "kind": "scope",
    "scope": "profile:write"
  },
  "GET /api/user/2fa/status": {
    "kind": "scope",
    "scope": "account_security:read"
  },
  "POST /api/user/2fa/setup": {
    "kind": "scope",
    "scope": "account_security:write"
  },
  "POST /api/user/2fa/enable": {
    "kind": "scope",
    "scope": "account_security:write"
  },
  "POST /api/user/2fa/disable": {
    "kind": "scope",
    "scope": "account_security:write"
  },
  "POST /api/user/2fa/backup_codes": {
    "kind": "scope",
    "scope": "account_security:write"
  },
  "GET /api/user/checkin": {
    "kind": "scope",
    "scope": "wallet:read"
  },
  "POST /api/user/checkin": {
    "kind": "scope",
    "scope": "wallet:write"
  },
  "GET /api/user/oauth/bindings": {
    "kind": "scope",
    "scope": "account_security:read"
  },
  "DELETE /api/user/oauth/bindings/:provider_id": {
    "kind": "scope",
    "scope": "account_security:write"
  },
  "GET /api/user/": {
    "kind": "scope",
    "scope": "user:read"
  },
  "GET /api/user/topup": {
    "kind": "scope",
    "scope": "billing:read"
  },
  "POST /api/user/topup/complete": {
    "kind": "scope",
    "scope": "billing:write"
  },
  "GET /api/user/search": {
    "kind": "scope",
    "scope": "user:read"
  },
  "GET /api/user/:id/oauth/bindings": {
    "kind": "scope",
    "scope": "user:read"
  },
  "DELETE /api/user/:id/oauth/bindings/:provider_id": {
    "kind": "scope",
    "scope": "user:write"
  },
  "DELETE /api/user/:id/bindings/:binding_type": {
    "kind": "scope",
    "scope": "user:write"
  },
  "GET /api/user/:id": {
    "kind": "scope",
    "scope": "user:read"
  },
  "POST /api/user/": {
    "kind": "scope",
    "scope": "user:write"
  },
  "POST /api/user/manage": {
    "kind": "scope",
    "scope": "user:write"
  },
  "PUT /api/user/": {
    "kind": "scope",
    "scope": "user:write"
  },
  "DELETE /api/user/:id": {
    "kind": "scope",
    "scope": "user:write"
  },
  "DELETE /api/user/:id/reset_passkey": {
    "kind": "scope",
    "scope": "user:write"
  },
  "GET /api/user/2fa/stats": {
    "kind": "scope",
    "scope": "user:read"
  },
  "DELETE /api/user/:id/2fa": {
    "kind": "scope",
    "scope": "user:write"
  },
  "GET /api/subscription/plans": {
    "kind": "scope",
    "scope": "wallet:read"
  },
  "GET /api/subscription/self": {
    "kind": "scope",
    "scope": "wallet:read"
  },
  "PUT /api/subscription/self/preference": {
    "kind": "scope",
    "scope": "wallet:write"
  },
  "POST /api/subscription/balance/pay": {
    "kind": "scope",
    "scope": "wallet:write"
  },
  "POST /api/subscription/epay/pay": {
    "kind": "scope",
    "scope": "wallet:write"
  },
  "POST /api/subscription/stripe/pay": {
    "kind": "scope",
    "scope": "wallet:write"
  },
  "POST /api/subscription/creem/pay": {
    "kind": "scope",
    "scope": "wallet:write"
  },
  "POST /api/subscription/waffo-pancake/pay": {
    "kind": "scope",
    "scope": "wallet:write"
  },
  "GET /api/subscription/admin/plans": {
    "kind": "scope",
    "scope": "billing:read"
  },
  "POST /api/subscription/admin/plans": {
    "kind": "scope",
    "scope": "billing:write"
  },
  "PUT /api/subscription/admin/plans/:id": {
    "kind": "scope",
    "scope": "billing:write"
  },
  "PATCH /api/subscription/admin/plans/:id": {
    "kind": "scope",
    "scope": "billing:write"
  },
  "POST /api/subscription/admin/bind": {
    "kind": "scope",
    "scope": "billing:write"
  },
  "POST /api/subscription/admin/plans/:id/subscriptions/reset": {
    "kind": "scope",
    "scope": "billing:write"
  },
  "GET /api/subscription/admin/users/:id/subscriptions": {
    "kind": "scope",
    "scope": "billing:read"
  },
  "POST /api/subscription/admin/users/:id/subscriptions": {
    "kind": "scope",
    "scope": "billing:write"
  },
  "POST /api/subscription/admin/users/:id/subscriptions/reset": {
    "kind": "scope",
    "scope": "billing:write"
  },
  "POST /api/subscription/admin/user_subscriptions/:id/invalidate": {
    "kind": "scope",
    "scope": "billing:write"
  },
  "DELETE /api/subscription/admin/user_subscriptions/:id": {
    "kind": "scope",
    "scope": "billing:write"
  },
  "GET /api/option/": {
    "kind": "scope",
    "scope": "option:read"
  },
  "GET /api/option/request_policy": {
    "kind": "scope",
    "scope": "option:read"
  },
  "PATCH /api/option/request_policy": {
    "kind": "scope",
    "scope": "option:write"
  },
  "PUT /api/option/": {
    "kind": "scope",
    "scope": "option:write"
  },
  "PUT /api/option/passkey/domains": {
    "kind": "scope",
    "scope": "option:write"
  },
  "GET /api/option/model_pricing": {
    "kind": "scope",
    "scope": "option:read"
  },
  "GET /api/option/model_pricing/issues": {
    "kind": "scope",
    "scope": "option:read"
  },
  "PATCH /api/option/model_pricing": {
    "kind": "scope",
    "scope": "option:write"
  },
  "POST /api/option/model_pricing/convert": {
    "kind": "scope",
    "scope": "option:read"
  },
  "POST /api/option/model_pricing/preview": {
    "kind": "scope",
    "scope": "option:read"
  },
  "GET /api/option/channel_affinity_cache": {
    "kind": "scope",
    "scope": "option:read"
  },
  "DELETE /api/option/channel_affinity_cache": {
    "kind": "scope",
    "scope": "option:write"
  },
  "POST /api/option/rest_model_ratio": {
    "kind": "scope",
    "scope": "option:write"
  },
  "GET /api/option/waffo-pancake/catalog": {
    "kind": "scope",
    "scope": "option:read"
  },
  "POST /api/option/waffo-pancake/pair": {
    "kind": "scope",
    "scope": "option:write"
  },
  "POST /api/option/waffo-pancake/save": {
    "kind": "scope",
    "scope": "option:write"
  },
  "POST /api/option/waffo-pancake/subscription-product": {
    "kind": "scope",
    "scope": "option:write"
  },
  "GET /api/option/waffo-pancake/subscription-product-options": {
    "kind": "scope",
    "scope": "option:read"
  },
  "POST /api/custom-oauth-provider/discovery": {
    "kind": "scope",
    "scope": "option:write"
  },
  "GET /api/custom-oauth-provider/": {
    "kind": "scope",
    "scope": "option:read"
  },
  "GET /api/custom-oauth-provider/:id": {
    "kind": "scope",
    "scope": "option:read"
  },
  "POST /api/custom-oauth-provider/": {
    "kind": "scope",
    "scope": "option:write"
  },
  "PUT /api/custom-oauth-provider/:id": {
    "kind": "scope",
    "scope": "option:write"
  },
  "DELETE /api/custom-oauth-provider/:id": {
    "kind": "scope",
    "scope": "option:write"
  },
  "GET /api/ratio_sync/channels": {
    "kind": "scope",
    "scope": "option:read"
  },
  "POST /api/ratio_sync/fetch": {
    "kind": "scope",
    "scope": "option:write"
  },
  "GET /api/performance/stats": {
    "kind": "scope",
    "scope": "ops:read"
  },
  "DELETE /api/performance/disk_cache": {
    "kind": "scope",
    "scope": "ops:write"
  },
  "POST /api/performance/reset_stats": {
    "kind": "scope",
    "scope": "ops:write"
  },
  "POST /api/performance/gc": {
    "kind": "scope",
    "scope": "ops:write"
  },
  "GET /api/performance/logs": {
    "kind": "scope",
    "scope": "ops:read"
  },
  "DELETE /api/performance/logs": {
    "kind": "scope",
    "scope": "ops:write"
  },
  "POST /api/system-task/log-cleanup": {
    "kind": "scope",
    "scope": "ops:write"
  },
  "GET /api/system-task/list": {
    "kind": "scope",
    "scope": "ops:read"
  },
  "DELETE /api/system-task/history": {
    "kind": "scope",
    "scope": "ops:write"
  },
  "GET /api/system-task/current": {
    "kind": "scope",
    "scope": "ops:read"
  },
  "GET /api/system-task/:task_id": {
    "kind": "scope",
    "scope": "ops:read"
  },
  "GET /api/system-info/instances": {
    "kind": "scope",
    "scope": "ops:read"
  },
  "GET /api/system-info/sync": {
    "kind": "scope",
    "scope": "ops:read"
  },
  "DELETE /api/system-info/stale-instances": {
    "kind": "scope",
    "scope": "ops:write"
  },
  "DELETE /api/system-info/instances/:node_name": {
    "kind": "scope",
    "scope": "ops:write"
  },
  "GET /api/plugin/task": {
    "kind": "scope",
    "scope": "plugin:read"
  },
  "POST /api/plugin/task": {
    "kind": "scope",
    "scope": "plugin:write"
  },
  "PUT /api/plugin/task": {
    "kind": "scope",
    "scope": "plugin:write"
  },
  "GET /api/plugin/task/runtime/status": {
    "kind": "scope",
    "scope": "plugin:read"
  },
  "GET /api/plugin/task/marketplace/sources": {
    "kind": "scope",
    "scope": "plugin:read"
  },
  "PUT /api/plugin/task/marketplace/sources": {
    "kind": "scope",
    "scope": "plugin:write"
  },
  "GET /api/plugin/task/:key": {
    "kind": "scope",
    "scope": "plugin:read"
  },
  "GET /api/plugin/task/:key/icon": {
    "kind": "scope",
    "scope": "plugin:read"
  },
  "GET /api/plugin/task/:key/versions": {
    "kind": "scope",
    "scope": "plugin:read"
  },
  "POST /api/plugin/task/:key/activate": {
    "kind": "scope",
    "scope": "plugin:write"
  },
  "POST /api/plugin/task/:key/status": {
    "kind": "scope",
    "scope": "plugin:write"
  },
  "POST /api/plugin/task/:key/dryrun": {
    "kind": "scope",
    "scope": "plugin:write"
  },
  "DELETE /api/plugin/task/:key/versions/:version": {
    "kind": "scope",
    "scope": "plugin:write"
  },
  "PUT /api/request_plugin/instances": {
    "kind": "scope",
    "scope": "plugin:write"
  },
  "POST /api/request_plugin/dry_run": {
    "kind": "scope",
    "scope": "plugin:write"
  },
  "GET /api/authz/catalog": {
    "kind": "scope",
    "scope": "user:read"
  },
  "GET /api/token/": {
    "kind": "scope",
    "scope": "api_key:read"
  },
  "GET /api/token/search": {
    "kind": "scope",
    "scope": "api_key:read"
  },
  "GET /api/token/auto-groups": {
    "kind": "scope",
    "scope": "api_key:read"
  },
  "GET /api/token/:id": {
    "kind": "scope",
    "scope": "api_key:read"
  },
  "POST /api/token/:id/key": {
    "kind": "scope",
    "scope": "api_key:reveal"
  },
  "POST /api/token/": {
    "kind": "scope",
    "scope": "api_key:write"
  },
  "PUT /api/token/": {
    "kind": "scope",
    "scope": "api_key:write"
  },
  "DELETE /api/token/:id": {
    "kind": "scope",
    "scope": "api_key:write"
  },
  "POST /api/token/batch": {
    "kind": "scope",
    "scope": "api_key:write"
  },
  "POST /api/token/batch/keys": {
    "kind": "scope",
    "scope": "api_key:reveal"
  },
  "GET /api/redemption/": {
    "kind": "scope",
    "scope": "redemption:read"
  },
  "GET /api/redemption/search": {
    "kind": "scope",
    "scope": "redemption:read"
  },
  "GET /api/redemption/:id": {
    "kind": "scope",
    "scope": "redemption:read"
  },
  "POST /api/redemption/": {
    "kind": "scope",
    "scope": "redemption:write"
  },
  "POST /api/redemption/batch": {
    "kind": "scope",
    "scope": "redemption:write"
  },
  "PUT /api/redemption/": {
    "kind": "scope",
    "scope": "redemption:write"
  },
  "DELETE /api/redemption/invalid": {
    "kind": "scope",
    "scope": "redemption:write"
  },
  "DELETE /api/redemption/:id": {
    "kind": "scope",
    "scope": "redemption:write"
  },
  "GET /api/audit/self": {
    "kind": "scope",
    "scope": "usage:read"
  },
  "GET /api/log/": {
    "kind": "scope",
    "scope": "log:read"
  },
  "GET /api/log/stat": {
    "kind": "scope",
    "scope": "log:read"
  },
  "GET /api/log/self/stat": {
    "kind": "scope",
    "scope": "usage:read"
  },
  "GET /api/log/channel_affinity_usage_cache": {
    "kind": "scope",
    "scope": "log:read"
  },
  "GET /api/log/search": {
    "kind": "scope",
    "scope": "log:read"
  },
  "GET /api/log/self": {
    "kind": "scope",
    "scope": "usage:read"
  },
  "GET /api/log/self/search": {
    "kind": "scope",
    "scope": "usage:read"
  },
  "GET /api/log/export": {
    "kind": "scope",
    "scope": "log:read"
  },
  "GET /api/log/self/export": {
    "kind": "scope",
    "scope": "usage:read"
  },
  "GET /api/data/": {
    "kind": "scope",
    "scope": "log:read"
  },
  "GET /api/data/perf-metrics/summary": {
    "kind": "scope",
    "scope": "log:read"
  },
  "GET /api/data/users": {
    "kind": "scope",
    "scope": "log:read"
  },
  "GET /api/data/self": {
    "kind": "scope",
    "scope": "usage:read"
  },
  "GET /api/data/flow": {
    "kind": "scope",
    "scope": "log:read"
  },
  "GET /api/data/flow/self": {
    "kind": "scope",
    "scope": "usage:read"
  },
  "GET /api/group/": {
    "kind": "scope",
    "scope": "group:read"
  },
  "GET /api/prefill_group/": {
    "kind": "scope",
    "scope": "group:read"
  },
  "POST /api/prefill_group/": {
    "kind": "scope",
    "scope": "group:write"
  },
  "PUT /api/prefill_group/": {
    "kind": "scope",
    "scope": "group:write"
  },
  "DELETE /api/prefill_group/:id": {
    "kind": "scope",
    "scope": "group:write"
  },
  "GET /api/mj/self": {
    "kind": "scope",
    "scope": "usage:read"
  },
  "GET /api/mj/": {
    "kind": "scope",
    "scope": "log:read"
  },
  "GET /api/task/self": {
    "kind": "scope",
    "scope": "usage:read"
  },
  "GET /api/task": {
    "kind": "scope",
    "scope": "log:read"
  },
  "GET /api/task/:task_id/artifacts": {
    "kind": "scope",
    "scope": "usage:read"
  },
  "POST /api/vendors/operations/preview": {
    "kind": "scope",
    "scope": "model:read"
  },
  "POST /api/vendors/operations": {
    "kind": "scope",
    "scope": "model:write"
  },
  "GET /api/vendors/": {
    "kind": "scope",
    "scope": "model:read"
  },
  "GET /api/vendors/search": {
    "kind": "scope",
    "scope": "model:read"
  },
  "GET /api/vendors/:id": {
    "kind": "scope",
    "scope": "model:read"
  },
  "POST /api/vendors/": {
    "kind": "scope",
    "scope": "model:write"
  },
  "PUT /api/vendors/": {
    "kind": "scope",
    "scope": "model:write"
  },
  "DELETE /api/vendors/:id": {
    "kind": "scope",
    "scope": "model:write"
  },
  "GET /api/models/sync_upstream/preview": {
    "kind": "scope",
    "scope": "model:read"
  },
  "POST /api/models/sync_upstream": {
    "kind": "scope",
    "scope": "model:write"
  },
  "POST /api/models/delete": {
    "kind": "scope",
    "scope": "model:write"
  },
  "GET /api/models/missing": {
    "kind": "scope",
    "scope": "model:read"
  },
  "GET /api/models/square_usage": {
    "kind": "scope",
    "scope": "log:read"
  },
  "GET /api/models/": {
    "kind": "scope",
    "scope": "model:read"
  },
  "GET /api/models/search": {
    "kind": "scope",
    "scope": "model:read"
  },
  "GET /api/models/:id": {
    "kind": "scope",
    "scope": "model:read"
  },
  "POST /api/models/": {
    "kind": "scope",
    "scope": "model:write"
  },
  "PUT /api/models/": {
    "kind": "scope",
    "scope": "model:write"
  },
  "DELETE /api/models/:id": {
    "kind": "scope",
    "scope": "model:write"
  },
  "GET /api/deployments/settings": {
    "kind": "scope",
    "scope": "deployment:read"
  },
  "POST /api/deployments/settings/test-connection": {
    "kind": "scope",
    "scope": "deployment:write"
  },
  "GET /api/deployments/": {
    "kind": "scope",
    "scope": "deployment:read"
  },
  "GET /api/deployments/search": {
    "kind": "scope",
    "scope": "deployment:read"
  },
  "POST /api/deployments/test-connection": {
    "kind": "scope",
    "scope": "deployment:write"
  },
  "GET /api/deployments/hardware-types": {
    "kind": "scope",
    "scope": "deployment:read"
  },
  "GET /api/deployments/locations": {
    "kind": "scope",
    "scope": "deployment:read"
  },
  "GET /api/deployments/available-replicas": {
    "kind": "scope",
    "scope": "deployment:read"
  },
  "POST /api/deployments/price-estimation": {
    "kind": "scope",
    "scope": "deployment:read"
  },
  "GET /api/deployments/check-name": {
    "kind": "scope",
    "scope": "deployment:read"
  },
  "POST /api/deployments/": {
    "kind": "scope",
    "scope": "deployment:write"
  },
  "GET /api/deployments/:id": {
    "kind": "scope",
    "scope": "deployment:read"
  },
  "GET /api/deployments/:id/logs": {
    "kind": "scope",
    "scope": "deployment:read"
  },
  "GET /api/deployments/:id/containers": {
    "kind": "scope",
    "scope": "deployment:read"
  },
  "GET /api/deployments/:id/containers/:container_id": {
    "kind": "scope",
    "scope": "deployment:read"
  },
  "PUT /api/deployments/:id": {
    "kind": "scope",
    "scope": "deployment:write"
  },
  "PUT /api/deployments/:id/name": {
    "kind": "scope",
    "scope": "deployment:write"
  },
  "POST /api/deployments/:id/extend": {
    "kind": "scope",
    "scope": "deployment:write"
  },
  "DELETE /api/deployments/:id": {
    "kind": "scope",
    "scope": "deployment:write"
  },
  "GET /api/pricing": {
    "kind": "any"
  },
  "GET /api/perf-metrics/summary": {
    "kind": "any"
  },
  "GET /api/perf-metrics": {
    "kind": "any"
  },
  "GET /api/rankings": {
    "kind": "any"
  },
  "POST /api/oauth/state": {
    "kind": "session"
  },
  "POST /api/oauth/telegram/bind/start": {
    "kind": "session"
  },
  "GET /api/oauth/:provider": {
    "kind": "session"
  },
  "GET /api/verify/methods": {
    "kind": "any"
  },
  "POST /api/verify": {
    "kind": "any"
  },
  "GET /api/user/sessions": {
    "kind": "session"
  },
  "DELETE /api/user/sessions/:sid": {
    "kind": "session"
  },
  "POST /api/user/sessions/revoke-others": {
    "kind": "session"
  },
  "GET /api/user/access_tokens": {
    "kind": "session"
  },
  "GET /api/user/access_tokens/catalog": {
    "kind": "session"
  },
  "GET /api/user/access_tokens/scopes": {
    "kind": "session"
  },
  "POST /api/user/access_tokens": {
    "kind": "session"
  },
  "PATCH /api/user/access_tokens/:id": {
    "kind": "session"
  },
  "DELETE /api/user/access_tokens/:id": {
    "kind": "session"
  },
  "DELETE /api/user/access_tokens/legacy": {
    "kind": "session"
  },
  "POST /api/user/passkey/verify/begin": {
    "kind": "any"
  },
  "POST /api/user/passkey/verify/finish": {
    "kind": "any"
  },
  "POST /api/option/payment_compliance": {
    "kind": "session"
  },
  "POST /pg/chat/completions": {
    "kind": "session"
  },
  "GET /api/channel/priority/order": {
    "kind": "scope",
    "scope": "channel:read"
  },
  "POST /api/channel/priority/reorder": {
    "kind": "scope",
    "scope": "channel:write"
  },
  "GET /api/channel/": {
    "kind": "scope",
    "scope": "channel:read"
  },
  "GET /api/channel/search": {
    "kind": "scope",
    "scope": "channel:read"
  },
  "GET /api/channel/models": {
    "kind": "scope",
    "scope": "channel:read"
  },
  "GET /api/channel/default_base_urls": {
    "kind": "scope",
    "scope": "channel:read"
  },
  "GET /api/channel/models_enabled": {
    "kind": "scope",
    "scope": "channel:read"
  },
  "GET /api/channel/ops": {
    "kind": "scope",
    "scope": "channel:read"
  },
  "GET /api/channel/:id": {
    "kind": "scope",
    "scope": "channel:read"
  },
  "GET /api/channel/test": {
    "kind": "scope",
    "scope": "channel:operate"
  },
  "GET /api/channel/test/:id": {
    "kind": "scope",
    "scope": "channel:operate"
  },
  "GET /api/channel/update_balance": {
    "kind": "scope",
    "scope": "channel:operate"
  },
  "GET /api/channel/update_balance/:id": {
    "kind": "scope",
    "scope": "channel:operate"
  },
  "GET /api/channel/update_balance/task/:task_id": {
    "kind": "scope",
    "scope": "channel:operate"
  },
  "POST /api/channel/": {
    "kind": "scope",
    "scope": "channel:sensitive_write"
  },
  "PUT /api/channel/": {
    "kind": "scope",
    "scope": "channel:write"
  },
  "POST /api/channel/status/batch": {
    "kind": "scope",
    "scope": "channel:operate"
  },
  "POST /api/channel/:id/status": {
    "kind": "scope",
    "scope": "channel:operate"
  },
  "DELETE /api/channel/disabled": {
    "kind": "scope",
    "scope": "channel:sensitive_write"
  },
  "POST /api/channel/tag/disabled": {
    "kind": "scope",
    "scope": "channel:operate"
  },
  "POST /api/channel/tag/enabled": {
    "kind": "scope",
    "scope": "channel:operate"
  },
  "PUT /api/channel/tag": {
    "kind": "scope",
    "scope": "channel:write"
  },
  "DELETE /api/channel/:id": {
    "kind": "scope",
    "scope": "channel:sensitive_write"
  },
  "POST /api/channel/batch": {
    "kind": "scope",
    "scope": "channel:sensitive_write"
  },
  "POST /api/channel/fix": {
    "kind": "scope",
    "scope": "channel:operate"
  },
  "GET /api/channel/fetch_models/:id": {
    "kind": "scope",
    "scope": "channel:operate"
  },
  "GET /api/channel/:id/vllm/status": {
    "kind": "scope",
    "scope": "channel:read"
  },
  "GET /api/channel/:id/sglang/status": {
    "kind": "scope",
    "scope": "channel:read"
  },
  "POST /api/channel/fetch_models": {
    "kind": "scope",
    "scope": "channel:sensitive_write"
  },
  "POST /api/channel/:id/codex/refresh": {
    "kind": "scope",
    "scope": "channel:sensitive_write"
  },
  "POST /api/channel/:id/plugin_login": {
    "kind": "scope",
    "scope": "channel:sensitive_write"
  },
  "POST /api/channel/:id/plugin_login/continue": {
    "kind": "scope",
    "scope": "channel:sensitive_write"
  },
  "POST /api/channel/plugin_login/callback": {
    "kind": "scope",
    "scope": "channel:sensitive_write"
  },
  "GET /api/channel/:id/plugin_credentials": {
    "kind": "scope",
    "scope": "channel:read"
  },
  "GET /api/channel/:id/codex/usage": {
    "kind": "scope",
    "scope": "channel:read"
  },
  "GET /api/channel/:id/codex/usage/reset-credits": {
    "kind": "scope",
    "scope": "channel:read"
  },
  "POST /api/channel/:id/codex/usage/reset": {
    "kind": "scope",
    "scope": "channel:operate"
  },
  "POST /api/channel/ollama/pull": {
    "kind": "scope",
    "scope": "channel:sensitive_write"
  },
  "POST /api/channel/ollama/pull/stream": {
    "kind": "scope",
    "scope": "channel:sensitive_write"
  },
  "DELETE /api/channel/ollama/delete": {
    "kind": "scope",
    "scope": "channel:sensitive_write"
  },
  "GET /api/channel/ollama/version/:id": {
    "kind": "scope",
    "scope": "channel:sensitive_write"
  },
  "POST /api/channel/batch/tag": {
    "kind": "scope",
    "scope": "channel:write"
  },
  "GET /api/channel/tag/models": {
    "kind": "scope",
    "scope": "channel:read"
  },
  "POST /api/channel/copy/:id": {
    "kind": "scope",
    "scope": "channel:sensitive_write"
  },
  "POST /api/channel/multi_key/manage": {
    "kind": "scope",
    "scope": "channel:operate"
  },
  "POST /api/channel/upstream_updates/apply": {
    "kind": "scope",
    "scope": "channel:write"
  },
  "POST /api/channel/upstream_updates/apply_all": {
    "kind": "scope",
    "scope": "channel:write"
  },
  "POST /api/channel/upstream_updates/detect": {
    "kind": "scope",
    "scope": "channel:operate"
  },
  "POST /api/channel/upstream_updates/detect_all": {
    "kind": "scope",
    "scope": "channel:operate"
  },
  "POST /api/channel/:id/key": {
    "kind": "scope",
    "scope": "channel:secret_view"
  },
  "GET /api/token/policy-models": {
    "kind": "scope",
    "scope": "api_key:read"
  },
  "PUT /api/gateway/prices/:model": {
    "kind": "scope",
    "scope": "option:write"
  }
};

/** 预编译路由匹配器，静态路径优先，防止search/catalog被:id吞掉。 */
const routeRules = Object.entries(declaredRoutes).map(([key, rule]) => {
  const separator = key.indexOf(' ');
  const method = key.slice(0, separator);
  const path = key.slice(separator + 1).replace(/\/+$/u, '');
  const segments = path.split('/');
  const literalCount = segments.filter((segment) => !segment.startsWith(':')).length;
  const pattern = new RegExp('^' + segments.map((segment) => segment.startsWith(':') ? '[^/]+' : segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('/') + '/?$');
  return { method, pattern, rule, literalCount, length: path.length };
}).sort((left, right) => right.literalCount - left.literalCount || right.length - left.length);

/**
 * 查询实际请求需要的scope；未知受保护路由返回undefined，调用方必须拒绝。
 * @param req Express真实method/path，不读取请求体中的假路由或用户角色。
 * @returns 静态声明的scope/session/any规则。
 */
export function accessTokenRouteRule(req: Pick<Request, 'method' | 'path'>): AccessTokenRouteRule | undefined {
  // Go按完整route key区分参考目录(UserAuth/profile:read)与元数据(AdminAuth/model:read)。
  // 只覆盖这两个精确GET；其余路由仍沿既有trailing别名匹配，不全局改变normalize规则。
  if (req.method === 'GET' && (req.path === '/api/models' || req.path === '/api/models/')) return declaredRoutes[`GET ${req.path}`];
  return routeRules.find((entry) => entry.method === req.method && entry.pattern.test(req.path))?.rule;
}
