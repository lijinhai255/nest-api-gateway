import { Inject, Injectable } from '@nestjs/common';
import { GITHUB_OAUTH_TRANSPORT, oauthError, type GithubProfile, type GithubTransport } from './oauth.types.js';
/** 官方响应上限64KiB，不允许恶意body占用无限内存或被记录。 */
const responseLimit = 65536;
/** 单次官方HTTP请求20秒，与源超时一致。 */
const requestTimeout = 20000;
/** 固定地址的GitHub OAuth App客户端，不持有/落盘用户token。 */
@Injectable()
export class GithubClient {
    /** @param transport 生产fetch或测试专用transport，不来自用户输入。 */
    constructor(
    @Inject(GITHUB_OAUTH_TRANSPORT)
    private readonly transport: GithubTransport) { }
    /**
     * 完整读取有界成功响应；取消/网络/解码失败均不暴露原body或凭证。
     * @param url 固定官方地址。 @param init token请求所需方法与业务头。 @param signal 当前HTTP取消信号。
     * @returns 有界响应JSON文本；任何失败不会记录原始异常。
     */
    private async text(url: string, init: RequestInit, signal?: AbortSignal): Promise<string> {
        // bounded合并调用者取消与单请求绝对时限，读取body也在同一时限内。
        const bounded = signal ? AbortSignal.any([signal, AbortSignal.timeout(requestTimeout)]) : AbortSignal.timeout(requestTimeout);
        try {
            bounded.throwIfAborted();
            const response = await this.transport.request(new URL(url), { ...init, redirect: 'manual', signal: bounded });
            if (response.status !== 200 || response.redirected) {
                await response.body?.cancel();
                throw new Error('Invalid provider status');
            }
            // reader逐段限制字节，Content-Length仅用于提前拒绝，不能相信缺省或错误长度。
            const declared = response.headers.get('content-length');
            if (declared && Number(declared) > responseLimit) {
                await response.body?.cancel();
                throw new Error('Provider body too large');
            }
            const reader = response.body?.getReader();
            if (!reader)
                throw new Error('Missing provider body');
            const chunks: Uint8Array[] = [];
            let size = 0;
            try {
                while (true) {
                    bounded.throwIfAborted();
                    // 原生fetch在abort时取消reader；注入transport也须及时取消，不能持有后台读取。
                    const part = await new Promise<Awaited<ReturnType<typeof reader.read>>>((resolve, reject) => {
                        /** @returns 取消当前挂起读取并移除监听，原body不会再用于认证。 */
                        const aborted = () => { void reader.cancel().catch(() => undefined); reject(new Error('Provider cancelled')); };
                        bounded.addEventListener('abort', aborted, { once: true });
                        reader.read().then(resolve, reject).finally(() => bounded.removeEventListener('abort', aborted));
                        if (bounded.aborted)
                            aborted();
                    });
                    if (part.done)
                        break;
                    size += part.value.byteLength;
                    if (size > responseLimit)
                        throw new Error('Provider body too large');
                    chunks.push(part.value);
                }
            }
            finally {
                await reader.cancel().catch(() => undefined);
                reader.releaseLock();
            }
            return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
        }
        catch {
            return oauthError('OAUTH_PROVIDER_FAILED', 'Failed to obtain GitHub account information');
        }
    }
    /** @param text 有界JSON文本。 @returns 普通JSON；损坏JSON去敏失败。 */
    private json(text: string): unknown { try {
        return JSON.parse(text) as unknown;
    }
    catch {
        return oauthError('OAUTH_PROVIDER_FAILED', 'Failed to obtain GitHub account information');
    } }
    /** @param options 加密配置解密值。 @param code GitHub回调授权码。 @param signal 调用者取消。 @returns 仅内存使用的GitHub token，不返回浏览器。 */
    async exchange(options: Record<string, string>, code: string, signal?: AbortSignal): Promise<string> {
        // clientId/clientSecret是管理员保存的本provider凭证，code不可携带任意额外请求字段。
        const clientId = options.GitHubClientId;
        const clientSecret = options.GitHubClientSecret;
        if (!clientId || !clientSecret || !code || code.length > 2048)
            oauthError('OAUTH_CONFIGURATION_INVALID', 'GitHub OAuth is not configured');
        const parsed = this.json(await this.text('https://github.com/login/oauth/access_token', { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code }) }, signal));
        const token = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>).access_token : undefined;
        if (typeof token !== 'string' || !token || token.length > 8192 || /[\r\n\0]/u.test(token))
            oauthError('OAUTH_PROVIDER_FAILED', 'Failed to obtain GitHub access token');
        return token;
    }
    /** @param token 本次换码得到的token。 @param signal 调用者取消。 @returns 精确subject与公开资料；profile.email不作为所有权证据。 */
    async profile(token: string, signal?: AbortSignal): Promise<GithubProfile> {
        const text = await this.text('https://api.github.com/user', { headers: { Authorization: `Bearer ${token}` } }, signal);
        let row: Record<string, unknown>;
        try {
            // source是Node24 reviver提供的原始数字字面值，先转BigInt再做int64界限，不经double舍入。
            const parsed: unknown = JSON.parse(text, ((key: string, value: unknown, context?: {
                source?: string;
            }) => key === 'id' && typeof value === 'number' ? BigInt(context?.source ?? '') : value) as Parameters<typeof JSON.parse>[1]);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
                throw new Error('Invalid provider object');
            row = parsed as Record<string, unknown>;
            if (typeof row.id !== 'bigint' || row.id < 1n || row.id > 9223372036854775807n || typeof row.login !== 'string' || !row.login || row.login.length > 256 || /[\s\x00-\x1f\x7f]/u.test(row.login))
                throw new Error('Invalid provider identity');
            for (const key of ['name', 'email'])
                if (row[key] !== undefined && row[key] !== null && (typeof row[key] !== 'string' || String(row[key]).length > 1024 || /[\x00-\x1f\x7f]/u.test(String(row[key]))))
                    throw new Error('Invalid provider field');
        }
        catch {
            return oauthError('OAUTH_PROVIDER_FAILED', 'Failed to obtain GitHub account information');
        }
        return { subject: String(row.id), login: String(row.login), displayName: typeof row.name === 'string' ? row.name : '', email: typeof row.email === 'string' ? row.email : '' };
    }
    /** @param token 仅本次请求使用的GitHub token。 @param signal 当前取消。 @returns GitHub确认过的邮箱，不记录列表且不使用未验证地址。 */
    async verifiedEmails(token: string, signal?: AbortSignal): Promise<string[]> {
        const parsed = this.json(await this.text('https://api.github.com/user/emails', { headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' } }, signal));
        if (!Array.isArray(parsed) || parsed.length > 1000)
            oauthError('OAUTH_PROVIDER_FAILED', 'Failed to obtain GitHub account information');
        return parsed.flatMap((row: unknown) => row && typeof row === 'object' && !Array.isArray(row) && (row as Record<string, unknown>).verified === true && typeof (row as Record<string, unknown>).email === 'string' && String((row as Record<string, unknown>).email).length <= 1024 ? [String((row as Record<string, unknown>).email)] : []);
    }
}
