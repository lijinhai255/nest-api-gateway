import { compare } from 'bcryptjs';
import { argon2, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

/**
 * 保持既有 Nest scrypt 派生参数，仅供历史读取与dummy验证。
 * @param password 原始口令，不去空格或正规化。
 * @param salt 16 字节盐的十六进制文本。
 * @returns 64 字节派生值。
 */
export function deriveScryptPassword(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => scrypt(password, salt, 64, { N: 131072, r: 8, p: 1, maxmem: 192 * 1024 * 1024 }, (error, key) => error ? reject(error) : resolve(key)));
}

/**
 * 验证已有 Nest scrypt、Go Argon2id PHC 和历史 bcrypt；不重置/重写来源 hash。
 * @param password 登录输入，保留原始 UTF-8 字节，最多 512 字节。
 * @param stored 数据库中的派生值；未知用户仍执行固定 scrypt dummy。
 * @returns 只返回匹配结果，不返回密钥或识别出的账户详情。
 */
export async function verifyAccountPassword(password: string, stored?: string): Promise<boolean> {
  if (typeof password !== 'string' || Buffer.byteLength(password, 'utf8') > 512 || stored && stored.length > 512) return false;
  if (stored?.startsWith('$2')) {
    // Go默认cost10；只读4–14成本的完整60字节格式，拒绝超长输入被bcrypt静默截断。
    const bcrypt = /^\$2[aby]\$(0[4-9]|1[0-4])\$[./A-Za-z0-9]{53}$/u;
    if (!bcrypt.test(stored) || Buffer.byteLength(password, 'utf8') > 72) return false;
    return compare(password, stored);
  }
  if (stored?.startsWith('$argon2id$')) {
    // 只接受 Go common/account_password.go 写出的成本，拒绝任意参数引发资源耗尽。
    const match = /^\$argon2id\$v=19\$m=19456,t=2,p=1\$([A-Za-z0-9+/]{22})\$([A-Za-z0-9+/]{43})$/u.exec(stored);
    if (!match) return false;
    const salt = Buffer.from(match[1]!, 'base64');
    const expected = Buffer.from(match[2]!, 'base64');
    if (salt.length !== 16 || expected.length !== 32 || salt.toString('base64').replaceAll('=', '') !== match[1] || expected.toString('base64').replaceAll('=', '') !== match[2]) return false;
    const actual = await new Promise<Buffer>((resolve, reject) => argon2('argon2id', { message: Buffer.from(password, 'utf8'), nonce: salt, memory: 19456, passes: 2, parallelism: 1, tagLength: 32 }, (error, key) => error ? reject(error) : resolve(key)));
    return timingSafeEqual(actual, expected);
  }
  // 未知账户与旧格式继续使用既有 128 MiB scrypt dummy，不降低原口令验证保证。
  const parts = (stored ?? `scrypt$131072$8$1$${'0'.repeat(32)}$${'0'.repeat(128)}`).split('$');
  if (parts.length !== 6 || parts.slice(0, 4).join('$') !== 'scrypt$131072$8$1' || !/^[a-f0-9]{32}$/u.test(parts[4]!) || !/^[a-f0-9]{128}$/u.test(parts[5]!)) return false;
  const actual = await deriveScryptPassword(password, parts[4]!);
  return timingSafeEqual(actual, Buffer.from(parts[5]!, 'hex')) && stored !== undefined;
}

/**
 * 自助安全变更按 Go 的 8–128 字符政策写入 Argon2id；不改已存口令。
 * @param password 原始新口令，不修剪空白。
 * @returns 与 Go HashAccountPassword 同参数 PHC。
 */
export async function hashGoAccountPassword(password: string): Promise<string> {
  if (typeof password !== 'string' || [...password].length < 8 || [...password].length > 128) throw new Error('PASSWORD_POLICY_REJECTED');
  const salt = randomBytes(16);
  const tag = await new Promise<Buffer>((resolve, reject) => argon2('argon2id', { message: Buffer.from(password, 'utf8'), nonce: salt, memory: 19456, passes: 2, parallelism: 1, tagLength: 32 }, (error, key) => error ? reject(error) : resolve(key)));
  return `$argon2id$v=19$m=19456,t=2,p=1$${salt.toString('base64').replaceAll('=', '')}$${tag.toString('base64').replaceAll('=', '')}`;
}
