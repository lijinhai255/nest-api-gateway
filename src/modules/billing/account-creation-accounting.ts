import { signedWallet } from './signed-wallet.js';
import { BadRequestException, ConflictException, ForbiddenException, InternalServerErrorException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import type { SecretsService } from '../../common/secrets.service.js';
import type { DatabaseService } from '../../infrastructure/database/database.service.js';
import type { SqlTransaction } from '../../infrastructure/database/database.types.js';
import { GO_OPTIONS_LOCK, readGoOptions } from '../../infrastructure/settings/go-options.js';
import { paymentComplianceConfirmed } from '../wallet/wallet.policy.js';
import type { AccountCreationCreditInput, AccountCreationEntrypoint, AccountCreationPolicy, AccountCreationReceipt } from './account-creation.types.js';

/** 创建金融沿用JS安全整数上限，所有加法在BigInt内完成。 */
const MAX_QUOTA = BigInt(Number.MAX_SAFE_INTEGER);
/** 固定内部来源，不接收Root setup、登录/绑定或历史导入。 */
const ENTRYPOINTS = new Set<AccountCreationEntrypoint>(['password_signup', 'admin_create', 'oauth_create', 'wechat_create']);

/** @param database 唯一网关库。 @param client 调用方已有活动事务。 @returns 校验通过无操作；非法/跨池/非事务入口直接拒绝。 */
function assertTransaction(database: DatabaseService, client: SqlTransaction): void {
  if (!client?.manager?.queryRunner?.isTransactionActive || client.manager.dataSource !== database.dataSource) throw new BadRequestException('Account creation requires the active gateway transaction');
}

/** @param value 配置原字符串或PG整数。 @returns 精确非负安全整数；不泄露非法原值。 @throws 格式/上限无效400。 */
function quota(value: unknown): number {
  if (!/^[0-9]+$/u.test(String(value))) throw new BadRequestException('Invalid account creation quota');
  // parsed在转Number之前校验，避免大整数先丢失精度。
  const parsed = BigInt(String(value));
  if (parsed > MAX_QUOTA) throw new BadRequestException('Account creation quota limit exceeded');
  return Number(parsed);
}

/** @param before 已锁定PG整数。 @param amount 已验证增量。 @returns 安全范围内新金额/计数；任何溢出交宿主整笔回滚。 */
function added(before: unknown, amount: number): number {
  const next = BigInt(quota(before)) + BigInt(amount);
  if (next > MAX_QUOTA) throw new BadRequestException('Account creation quota limit exceeded');
  return Number(next);
}

/** @param options 设置锁内的Go原始选项。 @returns 仅保留创建资金与日志显示的非秘密快照。 @throws 非法配置400，不能静默变成零奖励。 */
function policyFromOptions(options: Record<string, string>): AccountCreationPolicy {
  // displayType/rate/symbol仅影响源Go日志文字，不参与任何资产加法。
  const displayType = options['general_setting.quota_display_type'] ?? 'USD';
  if (!['USD', 'CNY', 'CUSTOM', 'TOKENS'].includes(displayType)) throw new BadRequestException('Invalid quota display policy');
  const configuredRate = Number(displayType === 'CNY' ? options.USDExchangeRate ?? '7.3' : displayType === 'CUSTOM' ? options['general_setting.custom_currency_exchange_rate'] ?? '1' : '1');
  if (!Number.isFinite(configuredRate) || configuredRate <= 0) throw new BadRequestException('Invalid quota display policy');
  const symbol = displayType === 'CNY' ? '¥' : displayType === 'CUSTOM' ? options['general_setting.custom_currency_symbol'] || '¤' : '＄';
  if (symbol.length > 64 || symbol.includes('\0') || options.QuotaPerUnit !== undefined && options.QuotaPerUnit !== '500000') throw new BadRequestException('Invalid quota display policy');
  // fields按固定顺序构造，hash不包含密码/SMTP/其它无关设置。
  const fields = {
    schema: 1 as const,
    quotaForNewUser: quota(options.QuotaForNewUser ?? '0'),
    quotaForInvitee: quota(options.QuotaForInvitee ?? '0'),
    quotaForInviter: quota(options.QuotaForInviter ?? '0'),
    paymentComplianceConfirmed: paymentComplianceConfirmed(options),
    displayType: displayType as AccountCreationPolicy['displayType'], displayRate: configuredRate, displaySymbol: symbol,
  };
  return { ...fields, version: createHash('sha256').update(JSON.stringify(fields)).digest('hex') };
}

/**
 * 必须在邮箱/身份行锁前调用；共享设置锁贯穿创建事务，管理员更新使用exclusive而不会反序等待actor。
 * @param database 唯一网关库。
 * @param client 宿主活动QueryRunner。
 * @param secrets 共享Go设置加密服务。
 * @returns 当前非秘密策略；读取失败抛出，宿主回滚。
 */
export async function readCreationPolicy(database: DatabaseService, client: SqlTransaction, secrets: SecretsService): Promise<AccountCreationPolicy> {
  assertTransaction(database, client);
  await client.query('SELECT pg_advisory_xact_lock_shared($1)', [GO_OPTIONS_LOCK]);
  return policyFromOptions(await readGoOptions(client, secrets));
}

/** @param row 真实冻结收据行。 @returns 稳定可重复结果，不包含密钥或数据库内部metadata。 */
function presentReceipt(row: Record<string, unknown>): AccountCreationReceipt {
  return { creationId: String(row.id), userId: Number(row.new_user_id), entrypoint: row.entrypoint as AccountCreationEntrypoint, actorId: row.actor_id === null ? null : Number(row.actor_id), inviterId: row.inviter_id === null ? null : Number(row.inviter_id), policy: structuredClone(row.policy) as AccountCreationPolicy };
}

/** @param amount 精确整数额度。 @param policy 原Go显示策略。 @returns 源Go日志的显示文本；显示浮点不参与资产计算。 */
function formattedQuota(amount: number, policy: AccountCreationPolicy): string {
  if (policy.displayType === 'TOKENS') return String(amount);
  return `${policy.displaySymbol}${(amount / 500000 * policy.displayRate).toFixed(6)}`;
}

/**
 * 在同一新用户事务里原子产生创建收据、资金事件及type4系统日志；不生成聊天reservation。
 * @param database 唯一数据源，禁止第二连接池。
 * @param input 服务端已鉴权创建上下文，不接受客户端金额/actor覆盖。
 * @param client 已先取得设置锁、邮箱锁及既有actor/inviter锁的创建事务。
 * @param secrets 当前加密Go设置读取能力；策略只在锁内读取。
 * @returns 原创建收据；完全相同重试先返回原收据，不再取得资金锁或发放。
 * @throws 身份/政策/金额/约束/日志失败由宿主整笔回滚；冲突幂等409。
 */
export async function applyCreationCredits(database: DatabaseService, input: AccountCreationCreditInput, client: SqlTransaction, secrets: SecretsService): Promise<AccountCreationReceipt> {
  assertTransaction(database, client);
  if (!input || typeof input.creationId !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu.test(input.creationId) || !Number.isSafeInteger(input.userId) || input.userId < 1 || !ENTRYPOINTS.has(input.entrypoint)) throw new BadRequestException('Invalid account creation context');
  // normalized是独立不可变标量快照；等待锁时调用方修改input不改变此次记账。
  const normalized = { creationId: input.creationId.toLowerCase(), userId: input.userId, entrypoint: input.entrypoint, actorId: input.actorId ?? null, inviterId: input.inviterId === undefined || input.inviterId === 0 ? null : input.inviterId };
  for (const id of [normalized.actorId, normalized.inviterId]) if (id !== null && (!Number.isSafeInteger(id) || id < 1)) throw new BadRequestException('Invalid account creation identity');
  if (normalized.inviterId === normalized.userId || (normalized.entrypoint === 'admin_create' ? normalized.actorId === null || normalized.inviterId !== null : normalized.actorId !== null)) throw new BadRequestException('Invalid account creation identity');
  /** @returns 已提交/同事务冻结收据；完全匹配才允许重复返回，否则409。 */
  const existing = async (): Promise<AccountCreationReceipt | undefined> => {
    // 不取全局/receipt advisory锁，避免与已经持有的actor锁形成反序。新用户行负责串行化首次发放。
    const rows = (await client.query('SELECT * FROM account_creation_receipts WHERE id=$1 OR new_user_id=$2', [normalized.creationId, normalized.userId])).rows;
    if (!rows.length) return undefined;
    const receipt = presentReceipt(rows[0]!);
    if (rows.length !== 1 || receipt.creationId !== normalized.creationId || receipt.userId !== normalized.userId || receipt.entrypoint !== normalized.entrypoint || receipt.actorId !== normalized.actorId || receipt.inviterId !== normalized.inviterId) throw new ConflictException('Account creation receipt already exists with conflicting facts');
    return receipt;
  };
  const previous = await existing();
  if (previous) return previous;
  // 只检查已持锁，不在actor之后再获取设置全局锁；调用方必须先readCreationPolicy。
  const lock = (await client.query("SELECT 1 FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='advisory' AND classid=0 AND objid=$1::oid AND objsubid=1 AND granted AND mode IN('ShareLock','ExclusiveLock')", [GO_OPTIONS_LOCK])).rows[0];
  if (!lock) throw new BadRequestException('Account creation policy lock must precede identity locks');
  const policy = policyFromOptions(await readGoOptions(client, secrets));
  // 各入口既有用户均比新插入ID早；admin无inviter。稳定ID次序也保护直接内部调用的并发重试。
  const ids = [...new Set([normalized.userId, normalized.actorId, normalized.inviterId].filter((id): id is number => id !== null))].sort((a, b) => a - b);
  const locked = (await client.query('SELECT id,username,role,status,deleted_at,quota,aff_count,aff_quota,aff_history_quota,used_quota,request_count,group_name,inviter_id FROM users WHERE id=ANY($1::bigint[]) ORDER BY id FOR NO KEY UPDATE', [ids])).rows;
  const repeated = await existing();
  if (repeated) return repeated;
  const user = locked.find(row => Number(row.id) === normalized.userId);
  if (!user || user.deleted_at || user.status !== 1 || quota(user.quota) !== 0 || quota(user.used_quota) !== 0 || quota(user.request_count) !== 0 || Number(user.inviter_id) !== (normalized.inviterId ?? 0)) throw new BadRequestException('Account is not an uncredited new user');
  if (normalized.actorId !== null) {
    const actor = locked.find(row => Number(row.id) === normalized.actorId);
    if (!actor || actor.deleted_at || actor.status !== 1 || Number(actor.role) < 10 || Number(user.role) >= Number(actor.role)) throw new ForbiddenException('Account creation actor permission changed');
  } else if (Number(user.role) !== 1) throw new ForbiddenException('Anonymous creation cannot grant privileges');
  const inviter = normalized.inviterId === null ? undefined : locked.find(row => Number(row.id) === normalized.inviterId);
  if (normalized.inviterId !== null && (!inviter || inviter.deleted_at)) throw new ConflictException('Account creation inviter changed');
  try {
    await client.query('INSERT INTO account_creation_receipts(id,new_user_id,entrypoint,actor_id,inviter_id,policy) VALUES($1,$2,$3,$4,$5,$6::jsonb)', [normalized.creationId, normalized.userId, normalized.entrypoint, normalized.actorId, normalized.inviterId, JSON.stringify(policy)]);
  } catch (error) {
    // 不同新用户并发复用UUID时唯一索引串行化胜负；失败方整Tx回滚并返回稳定冲突，不暴露PG原始详情。
    if (error && typeof error === 'object' && 'code' in error && error.code === '23505') throw new ConflictException('Account creation receipt already exists with conflicting facts');
    throw error;
  }

  /** @param owner 已锁定资金接收者。 @param kind 固定创建资金类型。 @param amount 正金额。 @param key 源Go翻译键。 @returns 钱包事件和系统日志均真实完成，错误让宿主整笔回滚。 */
  const award = async (owner: Record<string, unknown>, kind: 'signup_credit' | 'invitee_credit' | 'inviter_affiliate_credit', amount: number, key: string): Promise<void> => {
    if (amount === 0) return;
    // eventId唯一关联资金事件与type4日志，不制造聊天request_id。
    const eventId = randomUUID(), affiliate = kind === 'inviter_affiliate_credit', before = Number(signedWallet(owner.quota)), after = affiliate ? before : Number(signedWallet((signedWallet(owner.quota)+BigInt(amount)).toString()));
    const affBefore = affiliate ? quota(owner.aff_quota) : null, affAfter = affiliate ? added(owner.aff_quota, amount) : null;
    const historyBefore = affiliate ? quota(owner.aff_history_quota) : null, historyAfter = affiliate ? added(owner.aff_history_quota, amount) : null;
    const countBefore = affiliate ? quota(owner.aff_count) : null, countAfter = affiliate ? added(owner.aff_count, 1) : null;
    // persisted必须来自实际UPDATE RETURNING；不能用计算值或rowCount单独证明触发器未抑制/改写资金。
    const persisted = affiliate
      ? await client.query('UPDATE users SET aff_quota=$1,aff_history_quota=$2,aff_count=$3,updated_at=now() WHERE id=$4 RETURNING quota,aff_quota,aff_history_quota,aff_count', [affAfter, historyAfter, countAfter, owner.id])
      : await client.query('UPDATE users SET quota=$1,updated_at=now() WHERE id=$2 RETURNING quota', [after, owner.id]);
    const actual = persisted.rows[0];
    if (persisted.rowCount !== 1 || persisted.rows.length !== 1 || !actual || String(actual.quota) !== String(after) || affiliate && (String(actual.aff_quota) !== String(affAfter) || String(actual.aff_history_quota) !== String(historyAfter) || String(actual.aff_count) !== String(countAfter))) throw new InternalServerErrorException('Account creation credit was not applied');
    await client.query('INSERT INTO wallet_transactions(id,user_id,actor_id,actor_kind,kind,amount,balance_before,balance_after,affiliate_before,affiliate_after,affiliate_history_before,affiliate_history_after,affiliate_count_before,affiliate_count_after,creation_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)', [eventId, owner.id, normalized.actorId, normalized.actorId === null ? 'system_policy' : 'user', kind, amount, before, after, affBefore, affAfter, historyBefore, historyAfter, countBefore, countAfter, normalized.creationId]);
    // display/content_parts沿用Go消息键；只有实际正数入账才写日志，quota仍0不污染消费统计。
    const display = formattedQuota(amount, policy), other = JSON.stringify({ wallet_transaction_id: eventId, credit_quota: amount, content_parts: [{ key, params: { quota: display } }] });
    await client.query("INSERT INTO usage_logs(user_id,token_id,channel,model_name,type,quota,prompt_tokens,completion_tokens,use_time,is_stream,content,group_name,source_username,source_token_name,other,wallet_transaction_id) VALUES($1,NULL,0,'',4,0,0,0,0,false,$2,$3,$4,'',$5,$6)", [owner.id, key.replace('{{quota}}', display), owner.group_name, owner.username, other, eventId]);
    owner.quota = after;
  };
  await award(user, 'signup_credit', policy.quotaForNewUser, 'New user sign-up bonus {{quota}}');
  if (inviter && policy.paymentComplianceConfirmed) {
    await award(user, 'invitee_credit', policy.quotaForInvitee, 'Invitation code bonus {{quota}}');
    await award(inviter, 'inviter_affiliate_credit', policy.quotaForInviter, 'Bonus for inviting a user {{quota}}');
  }
  return { ...normalized, policy };
}
