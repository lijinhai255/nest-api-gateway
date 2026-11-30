import { BadRequestException, ConflictException, NotImplementedException } from '@nestjs/common';
import { randomInt } from 'node:crypto';
import { keyHash, type SecretsService } from '../../common/secrets.service.js';
import type { DatabaseService } from '../../infrastructure/database/database.service.js';
import type { SqlTransaction } from '../../infrastructure/database/database.types.js';
import { GO_OPTIONS_LOCK, readGoOptions } from '../../infrastructure/settings/go-options.js';

/** Go GenerateKey使用的62字符字母表；randomInt无模偏差采样，不使用Math.random或base64url。 */
const KEY_CHARACTERS = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** 密码注册编排传入的内部事实，不接受客户端owner、Key策略或凭证文本。 */
export interface DefaultRegistrationTokenInput {
  /** 同事务Billing创建的密码注册收据UUID。 */ creationId: string;
  /** 收据对应的新用户，必须与真实users行一致。 */ userId: number;
  /** 服务端GENERATE_DEFAULT_TOKEN解析结果；false不签发、不修改既有链接。 */ enabled: boolean;
  /** 真实HTTP首个语言偏好，缺省按DEFAULT_LANGUAGE/英文；不读取body.language。 */ acceptLanguage?: string;
}

/**
 * 计算真实默认Key能力；auto宿主尚未实现时保持拒绝，不伪造默认组替代。
 * @param options 同库当前Go设置；DefaultUseAutoGroup缺省false。
 * @param enabled 服务端ENV开关；false时auto偏好不影响普通无Key注册。
 * @returns 此组合可以完成真实密码注册；true不表示auto路由或余额查询端点已实现。
 */
export function defaultRegistrationTokenSupported(options: Record<string, string>, enabled: boolean): boolean {
  return !enabled || (options.DefaultUseAutoGroup ?? 'false') === 'false';
}

/**
 * 使用固定Go匿名注册语言顺序生成初始Key名称；只支持en/zh-CN/zh-TW，未知首选语言回退英文。
 * @param username 真实锁定新用户名称，不采用客户端Key名。
 * @param acceptLanguage 原始首个HTTP语言，逗号/分号后内容不参与排序。
 * @param defaultLanguage 省略读DEFAULT_LANGUAGE；header为空或*时才使用，仍未知则英文。
 * @returns 非秘密Key显示名，中文变体同原Go文案。
 */
export function defaultRegistrationTokenName(username: string, acceptLanguage = '', defaultLanguage = process.env.DEFAULT_LANGUAGE ?? ''): string {
  if (typeof username !== 'string' || !username || username.length > 256 || username.includes('\0')) throw new BadRequestException('Invalid registration identity');
  // first与language分别为HTTP首选语言和最终规范代码；Go不按q权重重排候选。
  const first = acceptLanguage.split(',')[0]!.split(';')[0]!.trim();
  const language = (first && first !== '*' ? first : defaultLanguage).trim().toLowerCase().replaceAll('_', '-');
  return language.startsWith('zh') ? `${username}的初始令牌` : `${username}'s initial token`;
}

/**
 * 仅密码注册同事务签发一个默认Key并链接原收据，永不返回凭证明文或改钱包余额。
 * @param database 网关唯一数据源；不创建新池/事务。
 * @param client 已持GO共享设置锁和新用户锁的活动QueryRunner。
 * @param secrets 现有AES-GCM凭证服务；密文失败交宿主整笔回滚。
 * @param input 内部密码注册身份/ENV/语言；不接受任意Key策略或价格。
 * @returns enabled=false为null；已链接或本次签发为真实Key ID，软删链接也不重发。
 * @throws 非法事务/owner/收据拒绝；auto未装配501；随机/加密/DB故障让用户、资金和Key整笔回滚。
 */
export async function issueDefaultRegistrationToken(database: DatabaseService, client: SqlTransaction, secrets: SecretsService, input: DefaultRegistrationTokenInput): Promise<number | null> {
  if (!client?.manager?.queryRunner?.isTransactionActive || client.manager.dataSource !== database.dataSource) throw new BadRequestException('Default registration token requires the active gateway transaction');
  if (!input || typeof input.enabled !== 'boolean' || !Number.isSafeInteger(input.userId) || input.userId < 1 || typeof input.creationId !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu.test(input.creationId) || input.acceptLanguage !== undefined && typeof input.acceptLanguage !== 'string') throw new BadRequestException('Invalid default registration token context');
  // facts在异步等待前冻结；用户/收据仍须从同事务DB校验，语言不影响权限。
  const facts = { creationId: input.creationId.toLowerCase(), userId: input.userId, enabled: input.enabled, acceptLanguage: input.acceptLanguage ?? '' };
  if (!facts.enabled) return null;
  // 只校验已持设置锁，不在用户锁后新取全局锁，避免与管理员设置→actor方向冲突。
  const heldLock = (await client.query("SELECT 1 FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='advisory' AND classid=0 AND objid=$1::oid AND objsubid=1 AND granted AND mode IN('ShareLock','ExclusiveLock')", [GO_OPTIONS_LOCK])).rows[0];
  if (!heldLock) throw new BadRequestException('Registration policy lock must precede identity locks');
  if (!defaultRegistrationTokenSupported(await readGoOptions(client, secrets), true)) throw new NotImplementedException('Automatic default-token group routing is not implemented');
  // 固定局部顺序user→其receipt→新Key。只锁当前owner的收据，不引入全局幂等锁。
  const user = (await client.query('SELECT username,status,deleted_at FROM users WHERE id=$1 FOR NO KEY UPDATE', [facts.userId])).rows[0];
  if (!user || user.status !== 1 || user.deleted_at) throw new BadRequestException('Registration identity unavailable');
  const receipt = (await client.query('SELECT entrypoint,default_key_id FROM account_creation_receipts WHERE id=$1 AND new_user_id=$2 FOR UPDATE', [facts.creationId, facts.userId])).rows[0];
  if (!receipt || receipt.entrypoint !== 'password_signup') throw new BadRequestException('Password registration receipt required');
  if (receipt.default_key_id !== null) {
    const linkedId = Number(receipt.default_key_id);
    if (!Number.isSafeInteger(linkedId) || linkedId < 1) throw new Error('Invalid default registration token link');
    return linkedId;
  }
  const name = defaultRegistrationTokenName(String(user.username), facts.acceptLanguage), now = Math.floor(Date.now() / 1000);
  for (let attempt = 0; attempt < 4; attempt++) {
    // bare只在函数内短暂存在，hash带协议sk-，密文保存裸48位，与现有auth/reveal约定一致。
    let bare = '';
    for (let character = 0; character < 48; character++) bare += KEY_CHARACTERS[randomInt(KEY_CHARACTERS.length)];
    const inserted = (await client.query("INSERT INTO api_keys(user_id,name,key_hash,key_ciphertext,status,remain_quota,used_quota,unlimited_quota,expired_time,created_time,accessed_time,model_limits_enabled,model_limits,group_name,auto_groups,cross_group_retry,default_model,allow_ips,allow_user_quota_query) VALUES($1,$2,$3,$4,1,500000,0,true,-1,$5,$5,false,'','','',false,'','',true) ON CONFLICT(key_hash) DO NOTHING RETURNING id", [facts.userId, name, keyHash(`sk-${bare}`), secrets.encrypt(bare), now])).rows[0];
    if (!inserted) continue;
    const keyId = Number(inserted.id);
    if (!Number.isSafeInteger(keyId) || keyId < 1) throw new Error('Invalid default registration token id');
    // CAS必须真正链接一行；即使DB触发器抑制更新也不能留下无收据Key并返回假成功。
    const linked = await client.query('UPDATE account_creation_receipts SET default_key_id=$1 WHERE id=$2 AND new_user_id=$3 AND default_key_id IS NULL', [keyId, facts.creationId, facts.userId]);
    if (linked.rowCount !== 1) throw new ConflictException('Default registration token link changed');
    return keyId;
  }
  throw new ConflictException('Default registration token generation failed');
}
