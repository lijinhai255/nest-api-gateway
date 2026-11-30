import { BadRequestException } from '@nestjs/common';

/** 钱包采用Go允许的有符号JS安全整数；其它计数不能复用这个范围。 */
export const MAX_WALLET = BigInt(Number.MAX_SAFE_INTEGER);
/** @param value 外部数字或PG BIGINT文本。 @returns 无精度损失的钱包整数。 @throws 类型、整数或范围非法时拒绝。 */
export function signedWallet(value: unknown): bigint {
  if (typeof value !== 'number' && typeof value !== 'string' || typeof value === 'number' && !Number.isSafeInteger(value) || typeof value === 'string' && !/^-?\d+$/u.test(value)) throw new BadRequestException('Invalid wallet quota');
  // quota始终在转换后检查双向范围，禁止浮点截断或将计数误当债务。
  const quota = BigInt(value);
  if (quota < -MAX_WALLET || quota > MAX_WALLET) throw new BadRequestException('Wallet quota limit exceeded');
  return quota;
}
