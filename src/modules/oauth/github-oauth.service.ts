import {ConflictException,ForbiddenException,NotImplementedException, Injectable } from '@nestjs/common';
import {normalizeAdminBindingType,parseAdminBindingInput,assertAdminSecurityTarget,classifyAdminBindingType,AdminUserSecurityBusinessError} from '../security/admin-user-security.protocol.js';
import {recordAdminSecurityLegacy} from '../security/admin-user-security.integrity.js';
import { randomUUID } from 'node:crypto';
import { allocateAccountAffiliateCode } from '../../common/account-affiliate.js';
import { ordinaryAccountPreferencesJSON } from '../../common/account-preferences.js';
import type { Request, Response } from 'express';
import { DatabaseService } from '../../infrastructure/database/database.service.js';
import type { SqlTransaction } from '../../infrastructure/database/database.types.js';
import { SecretsService } from '../../common/secrets.service.js';
import { GO_OPTIONS_LOCK, readGoOptions } from '../../infrastructure/settings/go-options.js';
import { auditActorFacts, auditRequestFacts } from '../audit-storage/audit-writer.service.js';
import { captureSecurityAudit, securityAuditFailure, trustedFlowBindingAudit, type SecurityAuditFacts } from '../auth/auth-audit.js';
import { AuthService } from '../auth/auth.service.js';
import type { AuthContext } from '../auth/auth.types.js';
import { BillingService } from '../billing/billing.service.js';
import { CriticalRateLimitService } from '../security/critical-rate-limit.service.js';
import { ensureEmailAvailable, lockNormalizedEmail } from '../recovery/email-ownership.js';
import { normalizeEmail } from '../recovery/recovery-policy.js';
import { GithubClient } from './github.client.js';
import { OAuthFlowStore, type OAuthFlow, type OAuthPayload } from './oauth-flow.store.js';
import { githubConfigurationFingerprint, assertGithubConfiguration } from './github-policy.js';
import { bindGithubIdentity, githubOwner, lockGithubSubjects, migrateGithubIdentity } from './github-identity.store.js';
import { oauthError, type GithubProfile, type OAuthIntent, type PrimaryLoginFacts } from './oauth.types.js';
/** 单provider编排：GitHub网络阶段不持事务，所有身份/奖励动作在同一连接完成。 */
@Injectable()
export class GithubOAuthService {
    /** @param database 唯一连接池。 @param auth 原MFA/session/proof。 @param secrets 原加密配置。 @param billing 唯一创建奖励宿主。 @param client 固定GitHub协议。 @param flows 单次state。 @param critical 原关键请求桶。 */
    constructor(private readonly database: DatabaseService, private readonly auth: AuthService, private readonly secrets: SecretsService, private readonly billing: BillingService, private readonly client: GithubClient, private readonly flows: OAuthFlowStore, private readonly critical: CriticalRateLimitService) { }
    /** @param req 发起请求。 @param res 提交后写nonce。 @param input 原前端body。 @returns 原flow_token/Unix到期，不强制PKCE或改变前端URL。 */
    async start(req: Request, res: Response, input: Record<string, unknown>) {
        // auditRequest在首次等待前冻结，绝不保留code/state/query或凭证。
        const auditRequest = auditRequestFacts(req,"/api/oauth/state");
        this.auth.checkOrigin(req);
        await this.critical.check(req);
        await this.flows.limit(req);
        const provider = typeof input.provider === 'string' ? input.provider.trim() : '', intent = typeof input.intent === 'string' ? input.intent.trim() : '', aff = typeof input.aff === 'string' ? input.aff.trim() : '';
        if (provider !== 'github' || !['login', 'bind', 'verify'].includes(intent) || input.aff !== undefined && typeof input.aff !== 'string' || Buffer.byteLength(aff) > 32 || intent !== 'login' && aff || intent !== 'verify' && (input.scope !== undefined || input.context !== undefined) || Buffer.byteLength(JSON.stringify(input)) > 8192)
            oauthError('INVALID_PARAMETERS', 'Invalid parameters');
        // actor由原Bearer认证，payload不接受客户端user/role/subject。
        let identity: AuthContext | undefined, method: string | undefined, scope: string | undefined, context: Record<string, unknown> | undefined;
        // bindingAudit只在真实browser身份通过后建立，失败不能用body指定owner/role。
        let bindingAudit: SecurityAuditFacts | undefined;
        if (intent !== 'login') {
            const admission = await this.auth.requireBrowserUser(req);
            this.sessionHint(req,admission);
            if (intent === 'bind') bindingAudit = {...captureSecurityAudit(req,admission,"/api/oauth/state"),request:auditRequest};
        }
        try {
        if (intent === 'bind') {
            const authorized = await this.auth.consumeGithubBindingProof(req);
            identity = authorized.identity;
            method = authorized.method;
        }
        if (intent === 'verify') {
            const operation = await this.auth.prepareOAuthVerification(req, String(input.scope), input.context);
            identity = operation.identity;
            scope = operation.scope;
            context = operation.context;
        }
        const created = await this.database.transaction(async (tx) => {
            await tx.query('SELECT pg_advisory_xact_lock_shared($1)', [GO_OPTIONS_LOCK]);
            const options = await readGoOptions(tx, this.secrets);
            const payload: OAuthPayload = { config: githubConfigurationFingerprint(options), ...(aff ? { aff } : {}), ...(method ? { method } : {}), ...(scope ? { scope, context } : {}), ...(identity ? { identity: { user: { id: identity.user.id }, sessionId: identity.sessionId, authVersion: identity.authVersion } } : {}) };
            if (identity) {
                const user = await this.auth.assertSecurityActor(tx, identity);
                if (intent === 'verify') {
                    if (!user.github_id)
                        oauthError('OAUTH_ACCOUNT_MISMATCH', 'The OAuth account does not match the account linked to your profile.');
                    payload.subject = String(user.github_id);
                }
            }
            return this.flows.create(tx, req, res, intent as OAuthIntent, payload, identity);
        });
        created.writeCookie();
        if (bindingAudit) await this.auth.recordSecurityAudit(bindingAudit,"user.binding_start",{provider:"github",success:true});
        return created.data;
        } catch(error) {
            const failure = securityAuditFailure(error);
            if (bindingAudit) await this.auth.recordSecurityAudit(bindingAudit,"user.binding_start",{provider:"github",success:false,...(failure.code?{code:failure.code}:{})},failure.status);
            throw error;
        }
    }
    /** @param req 回调请求。 @param flow 服务器state。 @param verified 可选本次已验证browser身份；省略时沿原流程认证，不授予额外权限。 @returns 同一browser actor；匿名login不继承Bearer身份。 */
    private async actor(req: Request, flow: OAuthFlow, verified?: AuthContext): Promise<AuthContext | undefined> {
        if (flow.intent === 'login') return undefined;
        if (!req.headers.authorization) oauthError('OAUTH_STATE_INVALID', 'State parameter is empty or mismatched', 403);
        const actor = verified ?? await this.auth.requireBrowserUser(req), original = flow.payload.identity;
        this.sessionHint(req, actor);
        if (!original || actor.user.id !== original.user.id || actor.sessionId !== original.sessionId || actor.authVersion !== original.authVersion)
            oauthError('OAUTH_STATE_INVALID', 'State parameter is empty or mismatched', 403);
        if (flow.intent === 'bind') await this.auth.assertGithubBindingMethod(actor, String(flow.payload.method));
        return actor;
    }
    /** @param req 当前browser请求。 @param actor 服务器验证的真实会话。 @returns 可选hint存在时必须匹配；错误不消费proof或调用GitHub。 */
    private sessionHint(req: Request, actor: AuthContext): void {
        const hint = req.headers['x-auth-session'];
        if (hint !== undefined && hint !== actor.sessionId) oauthError('AUTH_SESSION_MISMATCH', 'Authentication session changed', 409);
    }
    /** @param req 原前端回调请求。 @param res 提交后写session/Cookie。 @param query code/state或拒绝字段。 @returns 按服务器intent区分bundle/challenge/bind/proof。 */
    async callback(req: Request, res: Response, query: Record<string, unknown>) {
        // Go动态provider路由模板，不将授权码/state等query放入审计。
        const auditRequest = auditRequestFacts(req,"/api/oauth/:provider");
        this.auth.checkOrigin(req);
        await this.critical.check(req);
        const flow = await this.flows.read(req, query.state), state = String(query.state);
        // 凭证解析错误在Go TryUserAuth阶段就拒绝，不进入合法flow的defer attempt审计。
        let optionalActor: AuthContext | undefined;
        try {
            if (flow.intent !== 'login' && req.headers.authorization) optionalActor = await this.auth.requireBrowserUser(req);
        } catch(error) {
            const failure = securityAuditFailure(error);
            // 合法PAT命中session-only时，Go TryUserAuth按匿名进入bind失败defer；Node原403不变。
            // 该错误码只在PAT已验身份/期限之后产生；401坏/过期凭证不构造任何attempt。
            if (flow.intent === 'bind' && failure.code === 'AUTH_SESSION_REQUIRED') {
                await this.auth.recordSecurityAudit(trustedFlowBindingAudit(Number(flow.user_id),auditRequest),"user.binding_bind",{provider:"github",success:false,notification_failed:false,code:failure.code},failure.status);
            }
            throw error;
        }
        // 仅审计可将可信flow owner与本次角色分开；此facts绝不参与下面actor/session校验。
        const bindingAttempt = flow.intent === 'bind' ? trustedFlowBindingAudit(Number(flow.user_id),auditRequest,optionalActor?auditActorFacts(optionalActor):undefined) : undefined;
        // 旧绑定证据拒绝在transaction回滚后才审计；observer只同步复制已锁server用户事实。
        const legacyAudit: {rejected?:{facts:SecurityAuditFacts;params:Record<string,unknown>}} = {};
        try {
        const actor = await this.actor(req, flow, optionalActor);
        const auditFacts = actor ? {...captureSecurityAudit(req,actor,"/api/oauth/:provider"),request:auditRequest} : undefined;
        assertGithubConfiguration(await readGoOptions(this.database, this.secrets), flow.payload.config);
        if (typeof query.error === 'string' && query.error) {
            await this.database.transaction(tx => this.flows.consume(tx, flow));
            this.flows.clear(res, flow, state);
            oauthError('OAUTH_ACCESS_DENIED', typeof query.error_description === 'string' && query.error_description ? query.error_description.slice(0, 1024) : query.error.slice(0, 1024));
        }
        if (typeof query.code !== 'string' || !query.code || query.code.length > 2048)
            oauthError('INVALID_PARAMETERS', 'Invalid code');
        // close在网络完成前终止换码/读取；原生fetch与body读取共用此信号。
        const cancel = new AbortController();
        const closed = () => { if (!res.writableEnded)
            cancel.abort(); };
        res.once('close', closed);
        let token: string, profile: GithubProfile, emails: string[] | undefined;
        // 此布尔仅保留Go审计reason，不记录邮箱清单/网络异常或改变原验证结果。
        let verifiedEmailsUnavailable = false;
        try {
            token = await this.client.exchange(await readGoOptions(this.database, this.secrets), query.code, cancel.signal);
            profile = await this.client.profile(token, cancel.signal);
            if (flow.intent === 'login' && /[^0-9]/u.test(profile.login)) {
                const candidates = (await this.database.query('SELECT id,email FROM users WHERE github_id=$1 AND deleted_at IS NULL ORDER BY id LIMIT 2', [profile.login])).rows;
                if (candidates.length === 1 && candidates[0]!.email) {
                    const factor = (await this.database.query('SELECT 1 FROM two_fas WHERE user_id=$1 AND is_enabled AND deleted_at IS NULL', [candidates[0]!.id])).rows[0];
                    if (!factor) {
                        try {
                            emails = await this.client.verifiedEmails(token, cancel.signal);
                        }
                        catch {
                            emails = [];
                            verifiedEmailsUnavailable = true;
                        }
                    }
                }
            }
        }
        finally {
            res.off('close', closed);
        }
        cancel.signal.throwIfAborted();
        // Go在login/verify的主身份操作前消费state；业务失败不能让同一个授权码再完成另一次仪式。
        // bind则必须与绑定写入同事务，失败保持原授权可重试；所有新用户资金仍在下面单一业务事务内。
        if (flow.intent !== 'bind') {
            await this.database.transaction(tx => this.flows.consume(tx, flow));
            this.flows.clear(res, flow, state);
        }
        const result = await this.database.transaction(async (tx) => {
            await tx.query('SELECT pg_advisory_xact_lock_shared($1)', [GO_OPTIONS_LOCK]);
            const options = await readGoOptions(tx, this.secrets);
            assertGithubConfiguration(options, flow.payload.config);
            if (flow.intent === 'login')
                await lockNormalizedEmail(tx, profile.email);
            await lockGithubSubjects(tx, [profile.subject, profile.login, actor?.user.github_id ?? '']);
            if (actor) {
                const user = await this.auth.assertSecurityActor(tx, actor);
                if (user.github_id !== actor.user.github_id)
                    oauthError('OAUTH_ACCOUNT_CHANGED', 'Account bindings have changed. Start this operation again.');
                if (flow.intent === 'verify') {
                    if (flow.payload.subject !== profile.subject || user.github_id !== profile.subject)
                        oauthError('OAUTH_ACCOUNT_MISMATCH', 'The OAuth account does not match the account linked to your profile.');
                    const proof = await this.auth.issueOAuthProof(tx, req, actor, String(flow.payload.scope), flow.payload.context ?? {}, profile.subject);
                    await tx.query("INSERT INTO security_audit_events(user_id,event_key,params_json)VALUES($1,'user.security_verify',$2)", [actor.user.id, JSON.stringify({ method: 'oauth', scope: flow.payload.scope, provider: 'github' })]);
                    return { kind: 'verify' as const, data: proof };
                }
                await this.auth.assertGithubBindingMethod(actor, String(flow.payload.method));
                if (await githubOwner(tx, profile.subject))
                    oauthError('OAUTH_IDENTITY_CONFLICT', 'This GitHub account has already been bound');
                await bindGithubIdentity(tx, actor.user.id, profile.subject);
                await this.flows.consume(tx, flow);
                await tx.query("INSERT INTO security_audit_events(user_id,event_key,params_json)VALUES($1,'user.binding_bind',$2)", [actor.user.id, JSON.stringify({ provider: 'github', success: true })]);
                return { kind: 'bind' as const, user };
            }
            const resolved = await this.loginUser(tx, profile, flow, options, emails, (user,reason) => {
                legacyAudit.rejected = {facts:{actor:auditActorFacts({user:{id:Number(user.id),username:String(user.username),role:Number(user.role)}}),request:auditRequest},params:{provider:"github",legacy_migration:true,success:false,legacy_id:profile.login,provider_user_id:profile.subject,reason}};
            }, verifiedEmailsUnavailable), login = await this.auth.completePrimaryLogin(tx, req, resolved.user, resolved.facts, auditRequest);
            // 只有本事务新建账号携带expectedNewPreferences；Auth最后写last_login_at/会话后再核真正持久值。
            if ('expectedNewPreferences' in resolved) {
                const persisted = (await tx.query('SELECT setting FROM users WHERE id=$1', [resolved.user.id])).rows[0];
                if (persisted?.setting !== resolved.expectedNewPreferences) throw new Error('New account preferences were not persisted');
            }
            return { kind: 'login' as const, login, user: resolved.user, migrated: resolved.migrated };
        });
        if (result.kind === 'verify') {
            await this.auth.recordSecurityAudit(auditFacts!,"user.security_verify",{method:"oauth",scope:flow.payload.scope,provider:"github"});
            return result.data;
        }
        if (result.kind === 'bind') {
            const notificationFailed = await this.auth.notifyGithubBinding(result.user);
            await this.auth.recordSecurityAudit(auditFacts!,"user.binding_bind",{provider:"github",success:true,notification_failed:notificationFailed});
            return { action: 'bind', notification_warning: notificationFailed };
        }
        if (result.migrated) {
            const notificationFailed = await this.auth.notifyGithubBinding(result.user);
            await this.auth.recordSecurityAudit({actor:auditActorFacts({user:{id:Number(result.user.id),username:String(result.user.username),role:Number(result.user.role)}}),request:auditRequest},"user.binding_bind",{provider:"github",legacy_migration:true,success:true,legacy_id:profile.login,provider_user_id:profile.subject,verified_email_matched:true,notification_failed:notificationFailed});
        }
        return await this.auth.writePrimaryLoginResponse(res, result.login);
        } catch(error) {
            const failure = securityAuditFailure(error);
            if (bindingAttempt) await this.auth.recordSecurityAudit(bindingAttempt,"user.binding_bind",{provider:"github",success:false,notification_failed:false,...(failure.code?{code:failure.code}:{})},failure.status);
            if (legacyAudit.rejected) await this.auth.recordSecurityAudit(legacyAudit.rejected.facts,"user.binding_bind",legacyAudit.rejected.params,failure.status);
            throw error;
        }
    }
    /** @param tx 设置/邮箱/provider锁事务。 @param profile GitHub资料。 @param flow 匿名state。 @param options 当前配置。 @param emails 旧迁移verified证据。 @param onLegacyRejected 审计observer，仅同步冻结server用户/固定reason，不做I/O或改变身份。 @param verifiedEmailsUnavailable 上游证据读取失败事实，仅用于固定reason。 @returns 已锁用户和主认证事实，只有新建调用Billing。 */
    private async loginUser(tx: SqlTransaction, profile: GithubProfile, flow: OAuthFlow, options: Record<string, string>, emails?: string[], onLegacyRejected?: (user:Record<string,unknown>,reason:'no_matching_evidence'|'verified_emails_unavailable')=>void, verifiedEmailsUnavailable=false) {
        const numeric = await githubOwner(tx, profile.subject);
        if (numeric) {
            const user = await this.activeUser(tx, Number(numeric.id));
            await bindGithubIdentity(tx, Number(user.id), profile.subject);
            return { user, facts: { method: 'github' } as PrimaryLoginFacts, migrated: false };
        }
        if (/[^0-9]/u.test(profile.login)) {
            const legacy = await githubOwner(tx, profile.login);
            if (legacy && !legacy.deleted_at) {
                const user = await this.activeUser(tx, Number(legacy.id)), factor = (await tx.query('SELECT 1 FROM two_fas WHERE user_id=$1 AND is_enabled AND deleted_at IS NULL', [user.id])).rows[0];
                if (factor)
                    return { user, facts: { method: 'github', pendingGithubMigration: { legacyId: profile.login, subject: profile.subject } } as PrimaryLoginFacts, migrated: false };
                if (!user.email || !emails?.some(email => normalizeEmail(email) === normalizeEmail(String(user.email)))) {
                    onLegacyRejected?.(user,user.email&&verifiedEmailsUnavailable?'verified_emails_unavailable':'no_matching_evidence');
                    oauthError('OAUTH_LEGACY_UNCONFIRMED', 'This GitHub account cannot be linked to an existing account automatically, please sign in or register another way and then link GitHub in account settings');
                }
                const migrated = await migrateGithubIdentity(tx, Number(user.id), profile.login, profile.subject);
                if (migrated)
                    user.github_id = profile.subject;
                return { user, facts: { method: 'github' } as PrimaryLoginFacts, migrated };
            }
        }
        if ((options.RegisterEnabled ?? 'true') !== 'true')
            oauthError('OAUTH_REGISTRATION_DISABLED', 'New user registration has been disabled by administrator');
        // 设置shared锁已在最前；inviter先于新用户落盘、金额变动交给022同事务合同。
        await this.billing.readAccountCreationPolicy(tx, this.secrets);
        const email = normalizeEmail(profile.email);
        await ensureEmailAvailable(tx, email);
        // 邀请代码分配锁先于inviter/新用户锁；与密码注册共用同事务分配器。
        const affiliateCode = await allocateAccountAffiliateCode(tx);
        const inviter = flow.payload.aff ? (await tx.query('SELECT id FROM users WHERE aff_code=$1 AND deleted_at IS NULL ORDER BY id LIMIT 1 FOR UPDATE', [flow.payload.aff])).rows[0] : undefined;
        // preferences仅在新role1分支生成；existing/legacy登录、绑定、Root和导入行不会经过这里。
        const preferences = ordinaryAccountPreferencesJSON();
        let user: Record<string, unknown> | undefined;
        for (let attempt = 0; attempt < 8 && !user; attempt++) {
            const id = Number((await tx.query("SELECT nextval(pg_get_serial_sequence('users','id')) AS id")).rows[0]!.id);
            if (!Number.isSafeInteger(id) || id < 1)
                throw new Error('User sequence limit exceeded');
            const username = attempt === 0 && Buffer.byteLength(profile.login) <= 20 ? profile.login : `github_${id}`;
            user = (await tx.query("INSERT INTO users(id,username,password_hash,display_name,email,role,status,quota,aff_code,inviter_id,setting)VALUES($1,$2,'',$3,$4,1,1,0,$5,$6,$7)ON CONFLICT(username) WHERE purged_at IS NULL DO NOTHING RETURNING *", [id, username, profile.displayName || profile.login || 'GitHub User', email, affiliateCode, inviter?.id ?? 0, preferences])).rows[0];
        }
        if (!user)
            oauthError('OAUTH_USERNAME_UNAVAILABLE', 'Unable to allocate an available username');
        if (user.setting !== preferences) throw new Error('New account preferences were not persisted');
        await bindGithubIdentity(tx, Number(user.id), profile.subject);
        await this.billing.applyAccountCreationCredits({ creationId: randomUUID(), userId: Number(user.id), entrypoint: 'oauth_create', ...(inviter ? { inviterId: Number(inviter.id) } : {}) }, tx, this.secrets);
        // createdUser同时读取真实入账后额度与最终setting；触发器改写时不发会话，整笔身份/奖励回滚。
        const createdUser = (await tx.query('SELECT * FROM users WHERE id=$1', [user.id])).rows[0];
        if (!createdUser || createdUser.setting !== preferences) throw new Error('New account preferences were not persisted');
        return { user: createdUser, facts: { method: 'github' } as PrimaryLoginFacts, migrated: false, expectedNewPreferences: preferences };
    }
    /** @param tx 当前provider锁事务。 @param id 唯一owner。 @returns 活跃且锁定用户，软删/禁用不重建。 */
    private async activeUser(tx: SqlTransaction, id: number) { const user = (await tx.query('SELECT * FROM users WHERE id=$1 AND purged_at IS NULL FOR UPDATE', [id])).rows[0]; if (!user || user.deleted_at)
        oauthError('OAUTH_USER_DELETED', 'User has been deleted'); if (user.status !== 1)
        oauthError('OAUTH_USER_DISABLED', 'User has been banned'); return user; }
    /**
     * 管理员清除已实现GitHub/email绑定；源Scoped目标/层级先于精确proof。
     * @param req 当前Admin10浏览器/PAT，服务端冻结审计身份。
     * @param rawId 原路由ID，认证必须先于source参数解析。
     * @param rawType 原内置type；省略保留旧GitHub内部调用兼容。
     * @returns 真正提交后记录一次best-effort成功事件，不发信/改版本/撤会话。
     */
    async clearBinding(req:Request,rawId:unknown,rawType:unknown='github'):Promise<void>{
        const request=auditRequestFacts(req,'/api/user/:id/bindings/:binding_type'),admission=await this.auth.requireUser(req,10),auditFacts={...captureSecurityAudit(req,admission,'/api/user/:id/bindings/:binding_type'),request};
        const {targetId:id,bindingType}=parseAdminBindingInput(rawId,rawType),target=(await this.database.query('SELECT * FROM users WHERE id=$1 AND deleted_at IS NULL AND purged_at IS NULL',[id])).rows[0];
        assertAdminSecurityTarget('binding_clear',admission.user.role,target?{id:Number(target.id),role:Number(target.role),deletedAt:null,purgedAt:null}:undefined);
        // pre-proof目标名用于source管理审计，provider事实用于锁后稳定性复核。
        const username=String(target!.username),originalEmail=String(target!.email),originalGithub=String(target!.github_id),subjects=(await this.database.query("SELECT subject FROM oauth_identity_claims WHERE provider='github' AND user_id=$1 ORDER BY subject",[id])).rows.map(row=>String(row.subject));
        // Go RequireSecurityProof先判空header；复用Go空白规范器仅判空，绝不使用小写结果替换proof。
        const proofHeader=req.headers['x-security-proof'];
        if(proofHeader===undefined||typeof proofHeader==='string'&&normalizeAdminBindingType(proofHeader)==='')throw new ForbiddenException({code:'SECURITY_PROOF_REQUIRED',message:'Additional verification required'});
        const actor=await this.auth.consumeProof(req,'admin.user.binding.clear',{user_id:id,binding_type:bindingType}),disposition=classifyAdminBindingType(bindingType);
        if(disposition==='unsupported_builtin')throw new NotImplementedException('This binding provider is not implemented');
        if(disposition==='unknown')throw new AdminUserSecurityBusinessError('invalid binding type',false);
        // 支持集合是两个固定literal；没有从HTTP输入拼SQL列或假清其它provider。
        const kind=bindingType==='github'?'github':'email';
        await this.auth.mutateAdminSecurity(actor,id,kind,async tx=>{
            if(kind==='github')await lockGithubSubjects(tx,[originalGithub,...subjects]);
            else await lockNormalizedEmail(tx,originalEmail);
        },async(tx,user)=>{
            if(kind==='github'){
                const currentSubjects=(await tx.query("SELECT subject FROM oauth_identity_claims WHERE provider='github' AND user_id=$1 ORDER BY subject",[id])).rows.map(row=>String(row.subject));
                if(user.github_id!==originalGithub||JSON.stringify(currentSubjects)!==JSON.stringify(subjects))throw new ConflictException({code:'OAUTH_ACCOUNT_CHANGED',message:'Account bindings have changed. Start this operation again.'});
                await tx.query("DELETE FROM oauth_identity_claims WHERE provider='github' AND user_id=$1 RETURNING subject",[id]);
                const updated=await tx.query("UPDATE users SET github_id='' WHERE id=$1 RETURNING github_id",[id]);
                if(updated.rowCount!==1||updated.rows.length!==1||updated.rows[0]?.github_id!=='')throw new Error('GitHub binding was not cleared');
            }else{
                if(user.email!==originalEmail)throw new ConflictException({code:'ACCOUNT_BINDING_CHANGED',message:'Account binding has changed. Please try again.'});
                const updated=await tx.query("UPDATE users SET email='' WHERE id=$1 RETURNING email",[id]);
                if(updated.rowCount!==1||updated.rows.length!==1||updated.rows[0]?.email!=='')throw new Error('Email binding was not cleared');
            }
        });
        await recordAdminSecurityLegacy(this.database,id,'user.binding_clear',{provider:bindingType,actor_id:actor.user.id});
        await this.auth.recordSecurityAudit(auditFacts,'user.binding_clear',{bindingType,username,verification_method:actor.proofMethod,...(id!==admission.user.id?{target_user_id:id}:{})},200,true);
    }
}
