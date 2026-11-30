import type { EntitySchemaColumnOptions, ValueTransformer } from 'typeorm';

/**
 * 将 PostgreSQL BIGINT/ORM 参数转换成安全整数，拒绝精度丢失。
 * @param value 数据库整数文本或 Repository 数字；null/undefined 保持可空/省略语义。
 * @returns 精确的 JS 整数，或原来的 null/undefined。
 * @throws 数字不是安全整数时拒绝读写，而不是静默舍入。
 */
function safeInteger(value: unknown): number | null | undefined {
  if (value === null || value === undefined) return value;
  if ((typeof value !== 'string' && typeof value !== 'number') || typeof value === 'string' && !/^-?\d+$/u.test(value)) throw new Error('BIGINT must be a safe integer');
  // number 是 ORM 接口值，不能把大于 MAX_SAFE_INTEGER 的数据库记录错误序列化。
  const number = Number(value);
  if (!Number.isSafeInteger(number)) throw new Error('BIGINT exceeds JavaScript safe integer range');
  return number;
}

/** bigintTransformer 只作用于实体读写；参数化 SQL 保留 pg 原始 BIGINT 字符串契约。 */
export const bigintTransformer: ValueTransformer = { to: safeInteger, from: safeInteger };

/**
 * 创建带安全转换的 BIGINT 列定义；调用处写明业务字段含义。
 * @param options 主键、默认值和可空等现有 SQL 列属性。
 * @returns 独立列定义，不共享可变元数据对象。
 */
export function bigintColumn(options: Partial<EntitySchemaColumnOptions> = {}): EntitySchemaColumnOptions {
  return { type: 'bigint', transformer: bigintTransformer, ...options };
}
