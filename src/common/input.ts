import { BadRequestException, NotImplementedException } from '@nestjs/common';

/** 外部 JSON 对象；具体业务字段必须通过下面的验证函数读取。 */
export type Input = Record<string, unknown>;

/**
 * 验证外部输入为普通 JSON 对象。
 * @param value HTTP 请求体或 JSON 字段。
 * @returns 已确认非空、非数组的对象，不作隐式类型转换。
 * @throws BadRequestException 输入不是对象时抛出。
 */
export function object(value: unknown): Input {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BadRequestException('Expected an object');
  return value as Input;
}

/**
 * 读取字符串字段并限制长度，不把数字或对象强制转换成字符串。
 * @param body 外部请求对象。
 * @param name 要读取的字段名。
 * @param fallback 省略字段时的默认值；未提供默认值则字段必填。
 * @param max 允许的最大字符数，默认 256。
 * @returns 经过长度校验的原字符串，保留密钥等字段的原始空白。
 */
export function string(body: Input, name: string, fallback?: string, max = 256): string {
  // value 来自指定字段；只有 undefined 使用显式默认值。
  const value = body[name] === undefined ? fallback : body[name];
  if (typeof value !== 'string' || value.length > max || (fallback === undefined && !value.trim())) throw new BadRequestException(`Invalid ${name}`);
  return value;
}

/**
 * 读取可安全存储和进行额度运算的整数。
 * @param value 外部数值；不接受数字字符串。
 * @param fallback 字段缺失时使用的整数。
 * @param min 最小允许值，默认 0。
 * @param max 最大允许值，默认 JS 安全整数上限。
 * @returns 通过边界检查的整数。
 */
export function integer(value: unknown, fallback = 0, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  // result 不转换字符串，防止空白/指数等输入意外通过验证。
  const result = value === undefined ? fallback : value;
  if (typeof result !== 'number' || !Number.isSafeInteger(result) || result < min || result > max) throw new BadRequestException('Invalid integer');
  return result;
}

/**
 * 验证 path 参数中的正整数 ID。
 * @param value HTTP 路径文本。
 * @returns 正安全整数。
 */
export function id(value: string): number {
  if (!/^\d+$/u.test(value)) throw new BadRequestException('Invalid id');
  return integer(Number(value), 0, 1);
}

/**
 * 读取有上限的分页参数，兼容 New API 的 size 与 page_size。
 * @param query HTTP 查询参数。
 * @returns page/page_size 及 SQL OFFSET；每页最多 100 项。
 */
export function pagination(query: Record<string, string>) {
  // page 来自 p，pageSize 优先读取 page_size，其次 size。
  const page = id(query.p ?? '1');
  const pageSize = Math.min(id(query.page_size ?? query.size ?? '10'), 100);
  return { page, page_size: pageSize, offset: (page - 1) * pageSize };
}

/**
 * 明确拒绝当前切片不支持的请求能力，避免静默忽略限制或伪造成功。
 * @param message 用于文档与前端展示的具体能力说明。
 * @throws NotImplementedException 始终抛出 501。
 */
export function unsupported(message: string): never {
  throw new NotImplementedException({ success: false, code: 'FEATURE_NOT_SUPPORTED', message });
}
