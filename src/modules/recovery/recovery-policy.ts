import { HttpException, NotImplementedException } from '@nestjs/common';
import { defaultRegistrationTokenSupported } from './default-registration-token.js';

/** defaultDomains来自Go common/constants.go，只在未保存域名清单时使用。 */
const defaultDomains = 'gmail.com,163.com,126.com,qq.com,outlook.com,hotmail.com,icloud.com,yahoo.com,foxmail.com';

/** @param code 对外稳定业务码；@param message Go英语翻译键；@returns 总是抛出Go HTTP200业务失败，不泄露配置/验证码。 */
export function recoveryError(code: string, message: string): never { throw new HttpException({ success: false, code, message }, 200); }

/** @param input 外部邮箱或proof上下文；@returns Go NormalizeEmail的去首尾空格小写结果，不擅自去别名/加号。 */
export function normalizeEmail(input: unknown): string { return typeof input === 'string' ? input.trim().toLowerCase() : ''; }

/**
 * 注册发信与绑定共享Go邮箱50字符、域名白名单及别名规则。
 * @param input 请求中的原始邮箱，拒绝显示名/多地址/控制字符。
 * @param options 从readGoOptions读取的管理员策略；未保存时使用Go缺省。
 * @returns 规范化唯一邮箱；不移除点号或+标签。
 * @throws Go业务失败：无效地址或管理员限制。
 */
export function validateAccountEmail(input: unknown, options: Record<string, string>): string {
 // email/local/domain用于同一规范地址的长度、语法和策略判断，不把原始输入放进错误。
 const email = normalizeEmail(input); const parts = email.split('@'); const local = parts[0] ?? ''; const domain = parts[1] ?? '';
 if (!email || [...email].length > 50 || parts.length !== 2 || local.length > 64 || !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/iu.test(local) || local.startsWith('.') || local.endsWith('.') || local.includes('..') || !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z](?:[a-z0-9-]*[a-z0-9])?$/iu.test(domain)) recoveryError('ACCOUNT_EMAIL_INVALID', 'Please enter a valid email address');
 if (options.EmailDomainRestrictionEnabled === 'true' && !(options.EmailDomainWhitelist ?? defaultDomains).split(',').includes(domain) || options.EmailAliasRestrictionEnabled === 'true' && /[+.]/u.test(local)) recoveryError('ACCOUNT_EMAIL_RESTRICTED', "This email address is not allowed by the administrator's email policy.");
 return email;
}

/**
 * 判断本轮注册的真实开关和未装配副作用；不直接授予额度或创建API Key。
 * @param options 当前加密Go选项；注册/口令注册缺省true、邮箱验证缺省false。
 * @param generateDefaultToken Go环境GENERATE_DEFAULT_TOKEN的解析结果。
 * @param allowBillingRewards 默认false保留未装配调用的501；仅同事务已接Billing的注册入口显式传true。
 * @param allowDefaultToken 默认false保留未装配调用的501；真实同事务默认Key宿主接入后才显式true。
 * @returns 邮箱验证是否必须执行；其余客户端role/status/quota不得作为注册权限。
 * @throws 禁止注册为Go业务失败；未接Billing的非零奖励、默认Token、未装配Turnstile为501，不能静默忽略。
 */
export function registrationPolicy(options: Record<string, string>, generateDefaultToken: boolean, allowBillingRewards = false, allowDefaultToken = false): { verifyEmail: boolean } {
 if ((options.RegisterEnabled ?? 'true') !== 'true') recoveryError('REGISTRATION_DISABLED', 'New user registration has been disabled by administrator');
 if ((options.PasswordRegisterEnabled ?? 'true') !== 'true') recoveryError('PASSWORD_REGISTRATION_DISABLED', 'Password registration has been disabled by administrator, please use third-party account verification');
 if (!allowBillingRewards) for (const key of ['QuotaForNewUser', 'QuotaForInviter', 'QuotaForInvitee']) if (options[key] !== undefined && !/^0+$/u.test(options[key])) throw new NotImplementedException('Registration quota rewards require the Billing registration integration');
 if (generateDefaultToken && (!allowDefaultToken || !defaultRegistrationTokenSupported(options, true))) throw new NotImplementedException('Automatic default-token group routing is not implemented for this registration');
 if (options.TurnstileCheckEnabled === 'true') throw new NotImplementedException('Registration Turnstile verification is not implemented');
 return { verifyEmail: options.EmailVerificationEnabled === 'true' };
}
