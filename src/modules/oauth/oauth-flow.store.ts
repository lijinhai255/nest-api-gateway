import { Injectable } from '@nestjs/common';
import { createHmac, randomBytes } from 'node:crypto';
import type { Request, Response } from 'express';
import { DatabaseService } from '../../infrastructure/database/database.service.js';
import type { SqlTransaction } from '../../infrastructure/database/database.types.js';
import { SecretsService } from '../../common/secrets.service.js';
import type { AuthContext } from '../auth/auth.types.js';
import { oauthError, type OAuthIntent } from './oauth.types.js';
/** state/nonce两个域不互换，部署主密钥不可从数据库取得。 @param domain 固定哈希用途。 @param value 随机凭证。 @returns HMAC十六进制。 */
export function oauthHash(domain: string, value: string): string { const key = process.env.ENCRYPTION_KEY; if (!key || !/^[a-f0-9]{64}$/iu.test(key))
    throw new Error('OAuth secret unavailable'); return createHmac('sha256', Buffer.from(key, 'hex')).update(`nest.oauth.v1\0${domain}\0${value}`).digest('hex'); }
/** @param state 服务器随机state。 @returns 独立Cookie名，首次并发两个flow不会互相覆盖。 */
export function oauthCookieName(state: string): string { return `new_api_oauth_${oauthHash('cookie-name', state).slice(0, 32)}`; }
/** @param req 真实请求。 @returns 长度受限的Cookie列表，重复目标Cookie由调用方拒绝。 */
function cookies(req: Request): string[] { const raw = req.headers.cookie ?? ''; if (Buffer.byteLength(raw) > 8192)
    oauthError('OAUTH_COOKIE_INVALID', 'OAuth browser state is invalid', 403); return raw.split(';').map(part => part.trim()); }
/** 服务器授权上下文，仅持久密文，不含上游code/token。 */
export interface OAuthPayload {
    /** state携带的邀请来源，只在新用户创建使用。 */ aff?: string;
    /** 当前GitHub配置指纹，关闭/更换配置后的旧仪式不得继续。 */ config: string;
    /** bind已消费proof的原身份，不保存角色/余额快照。 */ identity?: Pick<AuthContext, 'sessionId' | 'authVersion'> & {
        user: {
            id: number;
        };
    };
    /** bind proof授权的方法，用于完成时重新检查不能被新factor降级。 */ method?: string;
    /** verify目标操作与发起时真实subject。 */ scope?: string;
    context?: Record<string, unknown>;
    subject?: string;
}
/** 数据库flow读取结果；明文只在当前调用栈存在。 */
export type OAuthFlow = Record<string, unknown> & {
    payload: OAuthPayload; /** 三种固定流程。 */
    intent: OAuthIntent;
};
/** 有界持久state；callback验证和事务消费分离，沿用Go失败可重试语义。 */
@Injectable()
export class OAuthFlowStore {
    /** @param database 唯一网关连接池。 @param secrets 部署密钥加解密能力。 */
    constructor(private readonly database: DatabaseService, private readonly secrets: SecretsService) { }
    /** @param req 发起请求。 @returns 独立资源桶64次/10分钟；每次最多清128条过期超过一天的flow，不受关闭critical桶失去存储边界。 */
    async limit(req: Request): Promise<void> {
        // bucket只存域分隔HMAC，不保留明文IP；每次清理量有界且不会删除尚可用/刚到期状态。
        const bucket = oauthHash('rate', req.ip ?? req.socket?.remoteAddress ?? 'unknown');
        const row = (await this.database.query("INSERT INTO auth_throttles(bucket,attempts,window_start) VALUES($1,1,now()) ON CONFLICT(bucket) DO UPDATE SET attempts=CASE WHEN auth_throttles.window_start<=now()-interval '10 minutes' THEN 1 ELSE auth_throttles.attempts+1 END,window_start=CASE WHEN auth_throttles.window_start<=now()-interval '10 minutes' THEN now() ELSE auth_throttles.window_start END RETURNING attempts", [bucket])).rows[0]!;
        if (Number(row.attempts) > 64)
            oauthError('OAUTH_RATE_LIMIT', 'Please wait before starting another OAuth flow', 429);
        await this.database.query("DELETE FROM oauth_flows WHERE id IN(SELECT id FROM oauth_flows WHERE expires_at<now()-interval '1 day' ORDER BY expires_at LIMIT 128)");
    }
    /** @param client 同一创建事务。 @param req 浏览器请求。 @param res 提交后写Cookie的响应。 @param intent 精确仪式。 @param payload 服务器冻结上下文。 @param identity actor流程原会话。 @returns 待提交结果与可延迟写Cookie回调，事务失败不设置Cookie。 */
    async create(client: SqlTransaction, req: Request, res: Response, intent: OAuthIntent, payload: OAuthPayload, identity?: AuthContext) {
        // state/nonce独立随机，Cookie Path同时覆盖state/callback，浏览器会真实带回pending计数；过期项自然移除。
        if (intent === 'login' && cookies(req).filter(part => part.startsWith('new_api_oauth_')).length >= 16)
            oauthError('OAUTH_FLOW_LIMIT', 'Too many pending OAuth flows', 429);
        const state = randomBytes(32).toString('base64url'), nonce = intent === 'login' ? randomBytes(32).toString('base64url') : undefined, expiresAt = Math.floor(Date.now() / 1000) + 600;
        const result = await client.query("INSERT INTO oauth_flows(state_hash,provider,intent,user_id,session_id,user_auth_version,browser_nonce_hash,payload_ciphertext,expires_at)VALUES($1,'github',$2,$3,$4,$5,$6,$7,$8)RETURNING id", [oauthHash('state', state), intent, identity?.user.id ?? null, identity?.sessionId ?? null, identity?.authVersion ?? null, nonce ? oauthHash('nonce', nonce) : null, this.secrets.encrypt(JSON.stringify(payload)), new Date(expiresAt * 1000)]);
        if (result.rowCount !== 1)
            throw new Error('OAuth flow was not persisted');
        return { data: { flow_token: state, expires_at: expiresAt }, writeCookie: () => { if (nonce)
                res.cookie(oauthCookieName(state), nonce, { httpOnly: true, sameSite: 'lax', secure: process.env.PUBLIC_ORIGIN?.startsWith('https:') === true, path: '/api/oauth', maxAge: 600000 }); } };
    }
    /** @param req 当前请求。 @param state 回调state。 @returns 尚未消费的服务器flow，匿名Cookie缺失/搬运/重复时403且不消费。 */
    async read(req: Request, state: unknown): Promise<OAuthFlow> { if (typeof state !== 'string' || !/^[A-Za-z0-9_-]{43}$/u.test(state))
        oauthError('OAUTH_STATE_INVALID', 'State parameter is empty or mismatched', 403); const row = (await this.database.query("SELECT * FROM oauth_flows WHERE state_hash=$1 AND provider='github' AND consumed_at IS NULL AND expires_at>now()", [oauthHash('state', state)])).rows[0]; if (!row)
        oauthError('OAUTH_STATE_INVALID', 'State parameter is empty or mismatched', 403); if (row.intent === 'login') {
        const name = oauthCookieName(state), found = cookies(req).filter(part => part.startsWith(name + '='));
        if (found.length !== 1 || !/^[A-Za-z0-9_-]{43}$/u.test(found[0]!.slice(name.length + 1)) || oauthHash('nonce', found[0]!.slice(name.length + 1)) !== row.browser_nonce_hash)
            oauthError('OAUTH_STATE_INVALID', 'State parameter is empty or mismatched', 403);
    } let payload: OAuthPayload; try {
        payload = JSON.parse(this.secrets.decrypt(String(row.payload_ciphertext))) as OAuthPayload;
    }
    catch {
        throw new Error('OAuth flow payload invalid');
    } return { ...row, intent: row.intent as OAuthIntent, payload }; }
    /** @param client 业务动作同一事务。 @param flow 已经核对的服务器flow。 @returns 原子消费恰好一行，否则403、动作回滚。 */
    async consume(client: SqlTransaction, flow: OAuthFlow): Promise<void> { const result = await client.query('UPDATE oauth_flows SET consumed_at=now() WHERE id=$1 AND state_hash=$2 AND consumed_at IS NULL AND expires_at>now() RETURNING id', [flow.id, flow.state_hash]); if (result.rowCount !== 1)
        oauthError('OAUTH_STATE_INVALID', 'State parameter is empty or mismatched', 403); }
    /** @param res 成功消费后响应。 @param flow 已消费flow。 @param state 该请求state。 @returns 只清本login flow Cookie，不影响其他并发state。 */
    clear(res: Response, flow: OAuthFlow, state: string): void { if (flow.intent === 'login')
        res.clearCookie(oauthCookieName(state), { httpOnly: true, sameSite: 'lax', secure: process.env.PUBLIC_ORIGIN?.startsWith('https:') === true, path: '/api/oauth' }); }
}
