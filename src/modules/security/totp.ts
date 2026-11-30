import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

/** RFC4648大写无padding字母表，与Go默认TOTP secret格式相同。 */
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** @returns 20字节CSPRNG编码为32字符TOTP密钥，只能通过授权setup响应显示。 */
export function newTotpSecret(): string {
  // bytes是随机秘密，bits按5位分组，不会进入日志或数据库明文。
  const bytes = randomBytes(20); const bits = [...bytes].map((byte) => byte.toString(2).padStart(8, '0')).join('');
  return bits.match(/.{5}/gu)!.map((part) => alphabet[parseInt(part, 2)]).join('');
}

/**
 * 实现RFC6238的Go默认SHA1/6位/30秒算法；公开函数仅用于协议验证，不是HTTP接口。
 * @param secret 大写Base32密钥；@param seconds Unix秒，省略使用服务器时钟。
 * @returns 六位码；格式非法时返回空字符串供校验安全拒绝。
 */
export function totpAt(secret: string, seconds = Math.floor(Date.now() / 1000)): string {
  if (!/^[A-Z2-7]{16,128}$/u.test(secret) || !Number.isSafeInteger(seconds) || seconds < 0) return '';
  const bits = [...secret].map((char) => alphabet.indexOf(char).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from(bits.match(/.{8}/gu)!.map((part) => parseInt(part, 2)));
  const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(Math.floor(seconds / 30)));
  const digest = createHmac('sha1', key).update(counter).digest(); const offset = digest[19]! & 15;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** @param secret 服务端解密的密钥；@param input 外部码；@returns Go相同±1时间窗是否匹配，保留前导0。 */
export function verifyTotp(secret: string, input: string): boolean {
  const code = input.replaceAll(' ', ''); if (!/^\d{6}$/u.test(code)) return false;
  const now = Math.floor(Date.now() / 1000); const actual = Buffer.from(code);
  return [-30, 0, 30].some((delta) => { const expected = totpAt(secret, now + delta); return expected.length === 6 && timingSafeEqual(Buffer.from(expected), actual); });
}

/** @returns 四个独立的Go XXXX-XXXX恢复码；使用无模偏CSPRNG生成36字母表字符。 */
export function newBackupCodes(): string[] {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  return Array.from({ length: 4 }, () => { const raw = Array.from({ length: 8 }, () => chars[randomInt(36)]).join(''); return `${raw.slice(0, 4)}-${raw.slice(4)}`; });
}

/** @param input 外部恢复码；@returns Go规范大写带连字符格式，非法返回undefined。 */
export function normalizeBackupCode(input: string): string | undefined {
  const cleaned = input.replaceAll('-', '').toUpperCase();
  return /^[A-Z0-9]{8}$/u.test(cleaned) ? `${cleaned.slice(0, 4)}-${cleaned.slice(4)}` : undefined;
}
