import { HttpException, Injectable, NotImplementedException } from '@nestjs/common';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import type { Request } from 'express';
import { DatabaseService } from '../../infrastructure/database/database.service.js';
import { readGoOptions } from '../../infrastructure/settings/go-options.js';
import { SecretsService } from '../../common/secrets.service.js';
import { object } from '../../common/input.js';
import { allocateAccountAffiliateCode } from '../../common/account-affiliate.js';
import { ordinaryAccountPreferencesJSON } from '../../common/account-preferences.js';
import { AuthService } from '../auth/auth.service.js';
import { AccountMailService } from '../notifications/account-mail.service.js';
import { CriticalRateLimitService } from '../security/critical-rate-limit.service.js';
import { normalizeEmail, recoveryError, registrationPolicy, validateAccountEmail } from './recovery-policy.js';
import { ensureEmailAvailable, lockNormalizedEmail } from './email-ownership.js';
import { BillingService } from '../billing/billing.service.js';
import { issueDefaultRegistrationToken } from './default-registration-token.js';

/** @param input 模板中的标题或URL；@returns HTML文本/属性安全字符串，邮件模板不得拼接原始用户文本。 */
function escapeHtml(input: string): string { return input.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;'); }

/** 注册与匿名恢复；不签发浏览器凭证、不绕过Billing直接发放奖励。 */
@Injectable()
export class RecoveryService {
 /** @param database 唯一数据库；@param secrets 共享加密选项；@param auth 统一Go密码策略；@param mail 真实邮件传输；@param critical Go共享关键请求桶；@param billing 新用户同事务资金的唯一写入口。 */
 constructor(private readonly database: DatabaseService, private readonly secrets: SecretsService, private readonly auth: AuthService, private readonly mail: AccountMailService, private readonly critical: CriticalRateLimitService, private readonly billing: BillingService) {}

 /** @param purpose 服务端固定用途；@param email 规范邮箱；@param code 服务端随机码；@returns 域分隔HMAC，短注册码也不能在仅泄露DB时离线穷举。 */
 private codeHash(purpose: string, email: string, code: string): string {
  // master复用部署主密钥，不建立第二套邮件配置；SecretsService已在启动校验，同步防御直接实例化。
  const master = process.env.ENCRYPTION_KEY;
  if (!master || !/^[a-f0-9]{64}$/iu.test(master)) throw new Error('Verification secret unavailable');
  return createHmac('sha256', Buffer.from(master, 'hex')).update(`nest.account-verification.v1\0${purpose}\0${email}\0${code}`).digest('hex');
 }

 /** @param options 当前Go配置；@returns 仅在Turnstile实际尚未装配而被开启时501，不能忽略安全策略。 */
 private assertHumanCheck(options: Record<string, string>): void { if (options.TurnstileCheckEnabled === 'true') throw new NotImplementedException('Account Turnstile verification is not implemented'); }

 /** @param req 入口已解析可信来源的真实请求；@returns Go EV独立IP固定窗2次/30秒，重启/多进程仍共享。 */
 async limitEmail(req: Request): Promise<void> {
  // bucket仅持久化带EV域隔离的SHA256，不写明文IP；EV不受CT关闭开关影响。
  const bucket = createHash('sha256').update(`EV:ip:${req.ip ?? req.socket?.remoteAddress ?? 'unknown'}`).digest('hex');
  const record = (await this.database.query("INSERT INTO auth_throttles(bucket,attempts,window_start) VALUES($1,1,now()) ON CONFLICT(bucket) DO UPDATE SET attempts=CASE WHEN auth_throttles.window_start<=now()-interval '30 seconds' THEN 1 ELSE auth_throttles.attempts+1 END,window_start=CASE WHEN auth_throttles.window_start<=now()-interval '30 seconds' THEN now() ELSE auth_throttles.window_start END RETURNING attempts,GREATEST(1,ceil(extract(epoch FROM window_start+interval '30 seconds'-now()))) AS retry_after", [bucket])).rows[0]!;
  if (Number(record.attempts) > 2) { req.res?.setHeader('Retry-After', String(record.retry_after)); throw new HttpException({ success: false, code: 'EMAIL_RATE_LIMIT_EXCEEDED', message: 'Please wait before requesting another verification code.' }, 429); }
 }

 /** @param req 匿名请求；@param input 原始邮箱；@returns 实际SMTP/Resend受理才成功；Go注册验证码为6位hex并保留10分钟。 */
 async sendVerification(req: Request, input: unknown): Promise<void> {
  await this.limitEmail(req);
  const options = await readGoOptions(this.database, this.secrets); this.assertHumanCheck(options);
  const email = validateAccountEmail(input, options); const code = randomBytes(3).toString('hex'); const hash = this.codeHash('email_verification', email, code);
  await this.database.transaction(async (client) => { await lockNormalizedEmail(client, email); await ensureEmailAvailable(client, email); await client.query("INSERT INTO account_verifications(purpose,email,code_hash,expires_at) VALUES('email_verification',$1,$2,now()+interval '10 minutes') ON CONFLICT(purpose,email) DO UPDATE SET code_hash=excluded.code_hash,expires_at=excluded.expires_at,consumed_at=NULL,created_at=now()", [email, hash]); });
  try { await this.mail.send({ to: email, subject: `${options.SystemName || 'New API'} email verification`, html: `<p>Email verification code: <strong>${code}</strong></p><p>Valid for 10 minutes.</p>` }); } catch { recoveryError('EMAIL_VERIFICATION_DELIVERY', 'Verification email could not be sent'); }
 }

 /** @param req 匿名POST；@param input 外部注册字段；@returns 创建普通用户后完成，不自动登录，不接受客户端额度/角色/设置。 */
 async register(req: Request, input: unknown): Promise<void> {
  this.auth.checkOrigin(req); await this.critical.check(req);
  const body = object(input); const username = typeof body.username === 'string' ? body.username.trim() : ''; const password = body.password;
  if (!username || [...username].length > 20 || /[\x00-\x1f\x7f]/u.test(username) || typeof password !== 'string') recoveryError('INVALID_PARAMETERS', 'Invalid parameters');
  // options/policy先拒绝不支持副作用，避免先创建用户再发现奖励或默认Token无法执行。
  const options = await readGoOptions(this.database, this.secrets); const generateDefault = ['1', 'true', 'TRUE', 'True', 't', 'T'].includes(process.env.GENERATE_DEFAULT_TOKEN ?? 'false'); const policy = registrationPolicy(options, generateDefault, true, true);
  const email = policy.verifyEmail ? validateAccountEmail(body.email, options) : ''; const code = typeof body.verification_code === 'string' ? body.verification_code : '';
  if (policy.verifyEmail && !code) recoveryError('EMAIL_VERIFICATION_REQUIRED', 'Email verification is enabled, please enter email address and verification code');
  const passwordHash = await this.auth.hashPassword(password);
  await this.database.transaction(async (client) => {
   // 设置锁在邮箱锁之前；等待期间管理员关闭注册或启用奖励必须以当前值重新判断。
   await this.billing.readAccountCreationPolicy(client, this.secrets); const current = registrationPolicy(await readGoOptions(client, this.secrets), generateDefault, true, true); if (current.verifyEmail !== policy.verifyEmail) recoveryError('REGISTRATION_POLICY_CHANGED', 'Registration settings changed. Please try again.');
   await lockNormalizedEmail(client, email);
   if (email) { const verification = (await client.query("SELECT * FROM account_verifications WHERE purpose='email_verification' AND email=$1 AND code_hash=$2 AND expires_at>now() AND consumed_at IS NULL FOR UPDATE", [email, this.codeHash('email_verification', email, code)])).rows[0]; if (!verification) recoveryError('EMAIL_VERIFICATION_INVALID', 'Verification code is incorrect or has expired'); await ensureEmailAvailable(client, email); }
   if ((await client.query('SELECT id FROM users WHERE username=$1 AND purged_at IS NULL LIMIT 1', [username])).rows[0]) recoveryError('USERNAME_TAKEN', 'Username already exists or has been deleted');
   // affiliateCode由共享分配器在用户锁前预留；碰撞耗尽时验证码和奖励仍随事务回滚。
   const affiliateCode = await allocateAccountAffiliateCode(client);
   // inviter仅取未删除账户并锁至提交；停用仍按Go允许。删除若先提交视作无邀请码，锁后删除等待本次资金完成。
   const inviter = typeof body.aff_code === 'string' && body.aff_code ? (await client.query('SELECT id FROM users WHERE aff_code=$1 AND deleted_at IS NULL ORDER BY id LIMIT 1 FOR UPDATE', [body.aff_code])).rows[0] : undefined;
   // preferences只供本次新role1账号；Go UserSetting零值和最终普通侧栏与创建同事务落盘，不回填旧用户。
   const preferences = ordinaryAccountPreferencesJSON();
   // created保留刚插入主键及实际setting，quota始终0；正额度仍只由Billing在本事务完成。
   const inserted = await client.query('INSERT INTO users(username,password_hash,display_name,email,role,status,quota,aff_code,inviter_id,setting) VALUES($1,$2,$7,$3,1,1,0,$4,$5,$6) RETURNING id,setting', [username, passwordHash, email, affiliateCode, inviter?.id ?? 0, preferences, username]);
   const created = inserted.rows[0];
   if (inserted.rowCount !== 1 || !created || created.setting !== preferences) throw new Error('New account preferences were not persisted');
   // creationId同时关联资金收据与可选默认Key；不把Key余额作为钱包奖励。
   const creationId = randomUUID(), userId = Number(created.id);
   await this.billing.applyAccountCreationCredits({ creationId, userId, entrypoint: 'password_signup', inviterId: inviter ? Number(inviter.id) : undefined }, client, this.secrets);
   if (generateDefault) await issueDefaultRegistrationToken(this.database, client, this.secrets, { creationId, userId, enabled: true, acceptLanguage: req.get('Accept-Language') ?? '' });
   if (email) await client.query("UPDATE account_verifications SET consumed_at=now() WHERE purpose='email_verification' AND email=$1", [email]);
   // stored核对AFTER触发器或迟阶段改写，失败连同验证码/收据/钱包/默认Key一起回滚。
   const stored = (await client.query('SELECT setting FROM users WHERE id=$1', [userId])).rows[0];
   if (stored?.setting !== preferences) throw new Error('New account preferences were not persisted');
  });
 }

 /** @param req 匿名GET；@param input 请求邮箱；@returns 与Go一致不枚举邮箱/发送失败；失败只撤销仍属于自己那代token。 */
 async requestReset(req: Request, input: unknown): Promise<void> {
  await this.critical.check(req); const options = await readGoOptions(this.database, this.secrets); this.assertHumanCheck(options);
  const email = normalizeEmail(input); if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/u.test(email)) recoveryError('INVALID_PARAMETERS', 'Invalid parameters');
  // candidates最多取2，保留来源大小写投递地址；重复/损坏邮箱不选择任意owner。
  const candidates = (await this.database.query('SELECT id,email,auth_version,setting FROM users WHERE lower(btrim(email))=$1 AND deleted_at IS NULL ORDER BY id LIMIT 2', [email])).rows;
  if (candidates.length !== 1) return;
  const user = candidates[0]!; const token = randomBytes(16).toString('hex'); const hash = this.codeHash('password_reset', email, token);
  // 普通预读不授予token写权限；先同邮箱namespace、再当前owner行锁，与身份释放线性化。
  const current=await this.database.transaction(async client=>{
   await lockNormalizedEmail(client,email);
   const current=(await client.query('SELECT id,email,auth_version FROM users WHERE id=$1 AND lower(btrim(email))=$2 AND deleted_at IS NULL AND purged_at IS NULL FOR UPDATE',[user.id,email])).rows[0];
   if(!current||String(current.auth_version)!==String(user.auth_version))return undefined;
   const inserted=await client.query("INSERT INTO account_verifications(purpose,email,code_hash,user_id,user_auth_version,expires_at) VALUES('password_reset',$1,$2,$3,$4,now()+interval '10 minutes') ON CONFLICT(purpose,email) DO UPDATE SET code_hash=excluded.code_hash,user_id=excluded.user_id,user_auth_version=excluded.user_auth_version,expires_at=excluded.expires_at,consumed_at=NULL,created_at=now() RETURNING code_hash,user_id,user_auth_version", [email, hash, current.id, current.auth_version]);
   const stored=(await client.query("SELECT code_hash,user_id,user_auth_version FROM account_verifications WHERE purpose='password_reset' AND email=$1",[email])).rows[0];
   if(inserted.rowCount!==1||!stored||stored.code_hash!==hash||String(stored.user_id)!==String(current.id)||String(stored.user_auth_version)!==String(current.auth_version))throw new Error('Password reset verification was not persisted');
   return current;
  });
  if(!current)return;
  try {
   // serverAddress仅来自管理员设置，绝不采用Host头；无效配置不生成可用假链接。
   const address = new URL(options.ServerAddress ?? 'http://localhost:3000'); if (!['http:', 'https:'].includes(address.protocol) || address.username || address.password || address.search || address.hash) throw new Error('Invalid reset address');
   const link = `${address.href.replace(/\/+$/u, '')}/user/reset?${new URLSearchParams({ email, token })}`;
   await this.mail.send({ to: String(current.email).trim(), subject: `${options.SystemName || 'New API'} password reset`, html: `<p>Reset your password: <a href="${escapeHtml(link)}">${escapeHtml(link)}</a></p><p>Valid for 10 minutes.</p>` });
  } catch { await this.database.query("UPDATE account_verifications SET consumed_at=now() WHERE purpose='password_reset' AND email=$1 AND code_hash=$2 AND user_id=$3 AND user_auth_version=$4 AND consumed_at IS NULL", [email, hash, current.id, current.auth_version]); }
 }

 /** @param req 匿名POST；@param input 仅email/token决定重置，忽略客户端password；@returns Go服务器生成12位密码，token单次消费并失效原认证版本。 */
 async reset(req: Request, input: unknown): Promise<string> {
  this.auth.checkOrigin(req); await this.critical.check(req); const body = object(input); const email = normalizeEmail(body.email); const token = typeof body.token === 'string' && body.token.length <= 128 ? body.token : '';
  if (!email || !token) recoveryError('INVALID_PARAMETERS', 'Invalid parameters');
  // 新密码只在最终成功响应出现；派生值先计算，避免在持有用户锁时执行昂贵Argon2。
  const password = randomBytes(6).toString('hex'); const passwordHash = await this.auth.hashPassword(password);
  const result = await this.database.transaction(async (client) => {
   await lockNormalizedEmail(client, email);
   const verification = (await client.query("SELECT * FROM account_verifications WHERE purpose='password_reset' AND email=$1 AND code_hash=$2 AND expires_at>now() AND consumed_at IS NULL FOR UPDATE", [email, this.codeHash('password_reset', email, token)])).rows[0]; if (!verification) return false;
   // 消费即使遇到邮箱换主也提交，不能在抛业务失败时回滚从而保留旧链接。
   await client.query("UPDATE account_verifications SET consumed_at=now() WHERE purpose='password_reset' AND email=$1", [email]);
   const users = (await client.query('SELECT * FROM users WHERE lower(btrim(email))=$1 AND deleted_at IS NULL ORDER BY id LIMIT 2 FOR UPDATE', [email])).rows;
   if (users.length !== 1 || String(users[0]!.id) !== String(verification.user_id) || String(users[0]!.auth_version) !== String(verification.user_auth_version)) return false;
   const user = users[0]!; await client.query('UPDATE users SET password_hash=$2,auth_version=auth_version+1,updated_at=now() WHERE id=$1', [user.id, passwordHash]); await client.query('UPDATE auth_sessions SET revoked=true WHERE user_id=$1', [user.id]); await client.query("INSERT INTO security_audit_events(user_id,event_key) VALUES($1,'user.password_reset')", [user.id]); return true;
  });
  if (!result) recoveryError('PASSWORD_RESET_INVALID', 'Password reset link is invalid or has expired');
  return password;
 }
}
