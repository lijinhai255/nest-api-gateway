import { ForbiddenException, HttpException, Injectable, Logger } from '@nestjs/common';
import { randomBytes, randomInt } from 'node:crypto';
import { compare, hash } from 'bcryptjs';
import type { Request } from 'express';
import { DatabaseService } from '../../infrastructure/database/database.service.js';
import type { SqlTransaction } from '../../infrastructure/database/database.types.js';
import { keyHash, SecretsService } from '../../common/secrets.service.js';
import { object, type Input } from '../../common/input.js';
import { readGoOptions } from '../../infrastructure/settings/go-options.js';
import { AuthService } from '../auth/auth.service.js';
import type { AuthContext } from '../auth/auth.types.js';
import { AccountMailService } from '../notifications/account-mail.service.js';
import { CriticalRateLimitService } from '../security/critical-rate-limit.service.js';
import { RecoveryService } from './recovery.service.js';
import { ensureEmailAvailable, lockNormalizedEmail } from './email-ownership.js';
import { normalizeEmail, recoveryError, validateAccountEmail } from './recovery-policy.js';

/** BindingState整体加密保存；不存可用验证码/原proof token，保留已经消费的授权范围与方法。 */
interface BindingState {
 /** 授权目标规范邮箱和开始时旧邮箱；完成时再次核对旧值。 */ email: string; current_email: string;
 /** 不可逆bcrypt验证码；没有old hash表示已用2FA或原本没有邮箱。 */ new_code_hash: string; old_code_hash: string;
 /** 五次失败锁定；重发不得重置，resend_at为Unix秒。 */ failed_attempts: number; resend_at: number;
 /** 已消费证明的摘要、精确scope/context及方法，不受原proof一分钟过期影响。 */ authorization: { proof_hash: string; scope: string; context_json: string; method: string };
}
/** BindingCodes只存在本次发信内存；故障不记录正文/地址/原始异常。 */
interface BindingCodes { /** 新邮箱验证码与可选旧邮箱验证码。 */ next: string; previous: string; /** 对应bcrypt派生值。 */ nextHash: string; previousHash: string }

/** Go邮箱绑定专用十分钟流程，保留原会话但每次锁定重验actor/版本/旧邮箱/方法策略。 */
@Injectable()
export class EmailBindingService {
 /** logger仅记录审计存储故障固定文本，不记录邮箱/正文/验证码或原始driver错误。 */ private readonly logger = new Logger(EmailBindingService.name);
 /** @param database 唯一事务；@param secrets payload加密；@param auth proof与actor；@param mail 真实传输；@param critical GoCT/UC；@param recovery 共享EV限流。 */
 constructor(private readonly database: DatabaseService, private readonly secrets: SecretsService, private readonly auth: AuthService, private readonly mail: AccountMailService, private readonly critical: CriticalRateLimitService, private readonly recovery: RecoveryService) {}

 /** @param req 当前认证请求；@param sending true时另取EV桶；@returns 当前actor，PAT不得被提升为浏览器会话。 */
 private async actor(req: Request, sending: boolean): Promise<AuthContext> { const identity = await this.auth.requireUser(req); await this.critical.check(req, { userId: identity.user.id, scope: 'account-security' }); if (sending) await this.recovery.limitEmail(req); return identity; }
 /** @param input 规范邮箱；@returns 与Auth canonicalContext相同的精确上下文。 */
 private context(input: string): string { return JSON.stringify({ email: input, provider: 'email' }); }
 /** @param oldRequired 是否需要旧邮箱证明；@returns 两个不同六位数及bcrypt，不受账号密码8位策略限制。 */
 private async codes(oldRequired: boolean): Promise<BindingCodes> { const next = String(randomInt(1000000)).padStart(6, '0'); let previous = ''; if (oldRequired) do { previous = String(randomInt(1000000)).padStart(6, '0'); } while (previous === next); return { next, previous, nextHash: await hash(next, 10), previousHash: previous ? await hash(previous, 10) : '' }; }
 /** @param client actor已锁定的事务；@param identity 当前actor；@param method 原消费proof的方法；@returns 锁定factor并验证当前方法，锁定TOTP不得降级password。 */
 private async assertMethod(client: SqlTransaction, identity: AuthContext, method: string): Promise<void> {
  // factor与C安全事务保持user→factor锁序；失败计数锁定期间不允许已有proof/flow继续完成。
  const factor = (await client.query('SELECT locked_until FROM two_fas WHERE user_id=$1 AND is_enabled AND deleted_at IS NULL FOR UPDATE', [identity.user.id])).rows[0];
  if (method !== (factor ? '2fa' : 'password')) throw new ForbiddenException({ code: 'SECURITY_PROOF_METHOD_MISMATCH', message: 'This verification method is not allowed for this action.' });
  if (factor?.locked_until && new Date(String(factor.locked_until)).getTime() > Date.now()) throw new ForbiddenException({ code: 'SECURITY_METHOD_UNAVAILABLE', message: 'This verification method is currently unavailable.' });
 }
 /** @param row 数据库flow；@returns 解密并检查仅服务端写入的流程payload。 */
 private state(row: Input): BindingState { const value = object(JSON.parse(this.secrets.decrypt(String(row.payload_ciphertext)))) as unknown as BindingState; if (!value.authorization || value.authorization.scope !== 'account.binding.bind' || value.authorization.context_json !== this.context(value.email) || !value.authorization.proof_hash || !Number.isSafeInteger(value.failed_attempts) || value.failed_attempts < 0 || typeof value.new_code_hash !== 'string') recoveryError('AUTH_FLOW_INVALID', 'auth flow is invalid'); return value; }
 /** @param token 未信任flow token；@param identity 当前身份；@param client 当前连接；@param lock true在actor锁后锁flow；@returns 本actor真实有效记录，不允许跨owner/session/PAT或改版复用。 */
 private async flow(token: unknown, identity: AuthContext, client: Pick<SqlTransaction, 'query'> = this.database, lock = false): Promise<Input> {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/u.test(token)) recoveryError('AUTH_FLOW_INVALID', 'auth flow is invalid');
  const row = (await client.query(`SELECT * FROM auth_flows WHERE token_hash=$1 AND purpose='email_binding' AND user_id=$2 AND session_id IS NOT DISTINCT FROM $3 AND access_token_id IS NOT DISTINCT FROM $4 AND user_auth_version=$5 ${lock ? 'FOR UPDATE' : ''}`, [keyHash(token), identity.user.id, identity.credentialKind === 'access_token' ? null : identity.sessionId, identity.accessTokenId ?? null, identity.authVersion])).rows[0];
  if (!row) recoveryError('AUTH_FLOW_INVALID', 'auth flow is invalid'); if (row.consumed_at) recoveryError('AUTH_FLOW_CONSUMED', 'auth flow has already been consumed'); if (new Date(String(row.expires_at)).getTime() <= Date.now()) recoveryError('AUTH_FLOW_EXPIRED', 'auth flow has expired'); return row;
 }
 /** @param client 当前事务；@param identity 当前actor；@param token 预读后再次验证的flow；@returns 锁定且当前可执行的流程和状态。调用方必须先取得目标email锁。 */
 private async locked(client: SqlTransaction, identity: AuthContext, token: unknown) {
  const user = await this.auth.assertSecurityActor(client, identity); const row = await this.flow(token, identity, client, true); const state = this.state(row);
  if (normalizeEmail(user.email) !== state.current_email || state.current_email === state.email) recoveryError('ACCOUNT_BINDING_CHANGED', 'Account binding has changed. Please try again.');
  await this.assertMethod(client, identity, state.authorization.method); if (state.failed_attempts >= 5) recoveryError('EMAIL_BINDING_LOCKED', 'Too many incorrect codes. Start email verification again.'); return { row, state };
 }
 /** @param token 实际flow；@param row 数据库期限；@param state 当前payload；@param warning 通知失败；@returns Go前端所需字段，旧邮箱始终脱敏。 */
 private data(token: string, row: Input, state: BindingState, warning = false) { return { flow_token: token, email: state.email, current_email: state.current_email.includes('@') ? `***@${state.current_email.split('@')[1]}` : '***masked***', old_email_required: Boolean(state.old_code_hash), expires_at: Math.floor(new Date(String(row.expires_at)).getTime() / 1000), resend_at: state.resend_at, notification_warning: warning }; }
 /** @param state 邮箱目标；@param codes 当前代仅内存验证码；@returns 部分投递失败亦抛出，调用方必须废弃整个流程。 */
 private async deliver(state: BindingState, codes: BindingCodes): Promise<void> { await this.mail.send({ to: state.email, subject: 'Verify your new email', html: `<p>Verification code: <strong>${codes.next}</strong></p><p>Valid for 10 minutes.</p>` }); if (codes.previous) await this.mail.send({ to: state.current_email, subject: 'Verify your current email', html: `<p>Verification code: <strong>${codes.previous}</strong></p><p>Valid for 10 minutes.</p>` }); }
 /** @param address 原/新邮箱；@param event 固定安全通知名；@returns true仅实际通知失败，空地址无须发信；不改变已完成账号事务。 */
 private async notify(address: string, event: string): Promise<boolean> { if (!address) return false; try { await this.mail.send({ to: address, subject: 'Account security notification', html: `<p>${event}</p>` }); return false; } catch { return true; } }
 /** @param userId 认证用户；@param event 固定安全事件；@param success 实际操作结果；@param notificationFailed 实际通知失败；@returns 只记录去敏事件参数，不放邮箱、代码或token。 */
 private async audit(userId: number, event: string, success: boolean, notificationFailed = false): Promise<void> { try { await this.database.query('INSERT INTO security_audit_events(user_id,event_key,params_json) VALUES($1,$2,$3::jsonb)', [userId, event, JSON.stringify({ provider: 'email', success, notification_failed: notificationFailed })]); } catch { this.logger.warn('Account email audit could not be stored'); } }
 /** @param identity 已通过来源中间件的actor；@param event 固定审计事件；@param work 实际绑定操作；@returns 与Go controller defer一致记录成功/失败，不让后置审计故障掩盖已提交业务结果。 */
 private async audited<T extends { notification_warning?: boolean }>(identity: AuthContext, event: string, work: () => Promise<T>): Promise<T> {
  try { const value = await work(); await this.audit(identity.user.id, event, true, Boolean(value.notification_warning)); return value; }
  catch (error) { const details = error instanceof HttpException ? error.getResponse() : undefined; const notificationFailed = Boolean(details && typeof details === 'object' && 'code' in details && details.code === 'EMAIL_BINDING_DELIVERY'); await this.audit(identity.user.id, event, false, notificationFailed); throw error; }
 }
 /** @param req 当前actor及单次proof；@param input 目标邮箱；@returns 实际发码流程，所有已认证业务结果均进入去敏审计。 */
 async start(req: Request, input: unknown) { const identity = await this.actor(req, true); return this.audited(identity, 'user.binding_start', () => this.startAuthorized(req, input)); }
 /** @param req 当前actor；@param input flow token；@returns 重发结果和真实审计，不续期或重置失败数。 */
 async resend(req: Request, input: unknown) { const identity = await this.actor(req, true); return this.audited(identity, 'user.email_binding_resend', () => this.resendAuthorized(req, input, identity)); }
 /** @param req 当前actor；@param input flow和邮箱数字码；@returns 账号事务结果及真实通知warning，不发新会话。 */
 async finish(req: Request, input: unknown) { const identity = await this.actor(req, false); return this.audited(identity, 'user.binding_bind', () => this.finishAuthorized(req, input, identity)); }

 /** @param req 当前actor及单次proof；@param input 目标邮箱；@returns 邮件真实受理的绑定流程，partial delivery废弃流程并业务失败。 */
 private async startAuthorized(req: Request, input: unknown) {
  const body = object(input); const options = await readGoOptions(this.database, this.secrets); const email = validateAccountEmail(body.email, options);
  const identity = await this.auth.consumeProof(req, 'account.binding.bind', { provider: 'email', email });
  const proofHash = keyHash(String(req.headers['x-security-proof'])); const proof = (await this.database.query('SELECT method FROM auth_proofs WHERE proof_hash=$1 AND consumed_at IS NOT NULL', [proofHash])).rows[0]; if (!proof) recoveryError('AUTH_FLOW_INVALID', 'auth flow is invalid');
  const current = normalizeEmail(identity.user.email); const codes = await this.codes(Boolean(current && proof.method !== '2fa')); const token = randomBytes(32).toString('base64url');
  const state: BindingState = { email, current_email: current, new_code_hash: codes.nextHash, old_code_hash: codes.previousHash, failed_attempts: 0, resend_at: Math.floor(Date.now() / 1000) + 60, authorization: { proof_hash: proofHash, scope: 'account.binding.bind', context_json: this.context(email), method: String(proof.method) } };
  const row = await this.database.transaction(async (client) => { await lockNormalizedEmail(client, email); const user = await this.auth.assertSecurityActor(client, identity); if (normalizeEmail(user.email) !== current || current === email) recoveryError('ACCOUNT_BINDING_CHANGED', 'Account binding has changed. Please try again.'); await this.assertMethod(client, identity, state.authorization.method); await ensureEmailAvailable(client, email, identity.user.id); return (await client.query("INSERT INTO auth_flows(token_hash,purpose,user_id,session_id,access_token_id,user_auth_version,payload_ciphertext,expires_at) VALUES($1,'email_binding',$2,$3,$4,$5,$6,now()+interval '10 minutes') RETURNING *", [keyHash(token), identity.user.id, identity.credentialKind === 'access_token' ? null : identity.sessionId, identity.accessTokenId ?? null, identity.authVersion, this.secrets.encrypt(JSON.stringify(state))])).rows[0]!; });
  try { await this.deliver(state, codes); } catch { await this.database.query('UPDATE auth_flows SET consumed_at=now() WHERE id=$1 AND consumed_at IS NULL', [row.id]); recoveryError('EMAIL_BINDING_DELIVERY', 'Verification email could not be sent. Start email verification again.'); }
  const warning = current && !state.old_code_hash ? await this.notify(current, 'Email change requested') : false; return this.data(token, row, state, Boolean(warning));
 }
 /** @param req 当前actor；@param input 原flow token；@returns 重发后的同一流程，不延长期限/重置失败次数。 */
 private async resendAuthorized(req: Request, input: unknown, identity: AuthContext) {
  const body = object(input); const preview = await this.flow(body.flow_token, identity); const before = this.state(preview); const codes = await this.codes(Boolean(before.old_code_hash));
  const result = await this.database.transaction(async (client) => { await lockNormalizedEmail(client, before.email); const { row, state } = await this.locked(client, identity, body.flow_token); if (state.resend_at > Date.now() / 1000) recoveryError('EMAIL_BINDING_RESEND_WAIT', 'Please wait before requesting another verification code.'); state.new_code_hash = codes.nextHash; state.old_code_hash = codes.previousHash; state.resend_at = Math.floor(Date.now() / 1000) + 60; await client.query('UPDATE auth_flows SET payload_ciphertext=$2 WHERE id=$1', [row.id, this.secrets.encrypt(JSON.stringify(state))]); return { row, state }; });
  try { await this.deliver(result.state, codes); } catch { await this.database.query('UPDATE auth_flows SET consumed_at=now() WHERE id=$1 AND consumed_at IS NULL', [result.row.id]); recoveryError('EMAIL_BINDING_DELIVERY', 'Verification email could not be sent. Start email verification again.'); }
  return this.data(String(body.flow_token), result.row, result.state);
 }
 /** @param req 当前actor；@param input flow及新旧六码；@returns 完成邮箱变更，不签发会话；失败计数独立提交，后续通知失败如实warning。 */
 private async finishAuthorized(req: Request, input: unknown, identity: AuthContext) {
  const body = object(input); const preview = await this.flow(body.flow_token, identity); const before = this.state(preview); validateAccountEmail(before.email, await readGoOptions(this.database, this.secrets));
  const result = await this.database.transaction(async (client) => { await lockNormalizedEmail(client, before.email); const { row, state } = await this.locked(client, identity, body.flow_token);
   // numeric仅去ASCII空格，保持Go ValidateNumericCode规则；错误码不能在throw后回滚次数。
   const next = typeof body.new_code === 'string' ? body.new_code.replaceAll(' ', '') : ''; const previous = typeof body.old_code === 'string' ? body.old_code.replaceAll(' ', '') : '';
   const nextValid = /^\d{6}$/u.test(next) && await compare(next, state.new_code_hash); const previousValid = !state.old_code_hash || /^\d{6}$/u.test(previous) && await compare(previous, state.old_code_hash);
   if (!nextValid || !previousValid) { state.failed_attempts++; await client.query('UPDATE auth_flows SET payload_ciphertext=$2 WHERE id=$1', [row.id, this.secrets.encrypt(JSON.stringify(state))]); return { state, error: state.failed_attempts >= 5 ? 'EMAIL_BINDING_LOCKED' : 'EMAIL_BINDING_CODE_INVALID' }; }
   await ensureEmailAvailable(client, state.email, identity.user.id); await client.query('UPDATE users SET email=$2,updated_at=now() WHERE id=$1', [identity.user.id, state.email]); await client.query('UPDATE auth_flows SET consumed_at=now() WHERE id=$1', [row.id]); return { state };
  });
  if (result.error) recoveryError(result.error, result.error === 'EMAIL_BINDING_LOCKED' ? 'Too many incorrect codes. Start email verification again.' : 'Email verification code is incorrect.');
  const oldWarning = await this.notify(result.state.current_email, 'Email address changed'); const newWarning = await this.notify(result.state.email, 'Email address confirmed'); const warning = oldWarning || newWarning; return { notification_warning: warning };
 }
}
