import { HttpException } from '@nestjs/common';
/** 唯一首片provider允许的三种仪式；不将验证提升为登录。 */
export type OAuthIntent = 'login' | 'bind' | 'verify';
/** 仅服务器主认证完成后可创建，不能从请求body接受。 */
export interface PrimaryLoginFacts {
    /** 原始主认证方式，二次验证和刷新后仍保留。 */ method: 'password' | 'github';
    /** 旧GitHub用户名绑定的受信延迟迁移，必须在真实MFA完成后落盘。 */ pendingGithubMigration?: {
        legacyId: string; /** 永久数字subject。 */
        subject: string;
    };
}
/** GitHub返回且已验证的账户资料；subject始终为精确十进制int64字符串。 */
export interface GithubProfile {
    /** GitHub永久数字ID，与可变login分开。 */ subject: string;
    /** GitHub可变登录名，用于新用户名和旧绑定候选。 */ login: string;
    /** 公开显示名，空值回退login。 */ displayName: string;
    /** 公开联系邮箱，不能作为已有账户的验证证据。 */ email: string;
}
/** 生产实现只用fetch；测试注入本地协议fixture，不开放可配置目的URL。 */
export interface GithubTransport {
    /** @param url 客户端固定官方地址。 @param init 已去除重定向/有界取消配置。 @returns 原始HTTP响应；不打印敏感内容。 */
    request(url: URL, init: RequestInit): Promise<Response>;
}
/** 测试可覆盖的transport标识；不是可通过HTTP更换的provider。 */
export const GITHUB_OAUTH_TRANSPORT = Symbol('GITHUB_OAUTH_TRANSPORT');
/** @param code 固定业务错误码。 @param message 固定公开文案。 @param status 身份边界HTTP状态，Go业务错误缺省200。 @throws 始终抛去敏信封。 */
export function oauthError(code: string, message: string, status = 200): never { throw new HttpException({ success: false, code, message }, status); }
