import { BadRequestException, ConflictException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { integer, object, string, type Input } from '../../common/input.js';
import type { SqlTransaction } from '../../infrastructure/database/database.types.js';

/** metadataLock 与Go元数据写事务一样串行化供应商/模型的引用更新。 */
export const metadataLock = 739201010;
/** capabilities 是现有前端/Go支持的枚举，按客户端给出的首次出现顺序去重。 */
export const capabilities = ['text_generation', 'image_understanding', 'image_generation', 'video_understanding', 'video_generation', 'speech_recognition', 'speech_generation'];
/** metadataFields 是官方同步允许用户逐字段选择的完整集合。 */
export const metadataFields = ['description', 'icon', 'tags', 'vendor', 'endpoints', 'name_rule', 'status'];
/** SqlClient 保持同一QueryRunner上的最小SQL接口，不能逸出事务。 */
export type SqlClient = Pick<SqlTransaction, 'query'>;

/**
 * 转换原始行的整数，排除软删除字段，给上层补运行字段。
 * @param row 参数SQL记录。
 * @returns 数字和字符串类型符合前端的元数据对象。
 */
export function present(row: Input): Input {
  const output = { ...row }; delete output.deleted_at;
  for (const key of ['id', 'vendor_id', 'status', 'sync_official', 'name_rule', 'created_time', 'updated_time', 'model_count']) if (output[key] !== undefined) {
    const number = Number(output[key]); if (!Number.isSafeInteger(number)) throw new Error('Unsafe catalog integer'); output[key] = number;
  }
  return output;
}
/**
 * 对内部结构生成稳定版本，不使用客户端提交的数据作为授权。
 * @param value 服务端确定的版本字段或快照。
 * @returns 64位十六进制SHA-256；HTML转义对齐Go标准JSON字符串。
 */
export function version(value: unknown): string { return createHash('sha256').update(JSON.stringify(value).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e').replaceAll('&', '\\u0026').replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029')).digest('hex'); }
/**
 * 供应商版本采用Go同顺序数组，不把派生model_count加入版本。
 * @param row 已序列化供应商。
 * @returns 不透明并发版本。
 */
export function vendorVersion(row: Input): string { return version([row.id, row.name, row.description ?? '', row.icon ?? '', row.status, row.created_time, row.updated_time]); }
/**
 * 读取1..1000个显式ID，不允许重复选择。
 * @param value 外部数组。
 * @returns 升序正安全整数集合。
 */
export function selection(value: unknown): number[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 1000) throw new BadRequestException('select between 1 and 1000 records');
  const ids = value.map((value) => integer(value, 0, 1)).sort((a, b) => a - b);
  if (new Set(ids).size !== ids.length) throw new BadRequestException('invalid or duplicate selection'); return ids;
}
/**
 * 校验保留Go文本端点配置，不允许任意JSON标量。
 * @param raw 现有HTTP endpoints JSON字符串。
 * @returns 校验后的原始字符串，保持格式不变。
 */
export function endpoints(raw: string): string {
  if (!raw.trim()) return raw;
  let parsed: unknown; try { parsed = JSON.parse(raw); } catch { throw new BadRequestException('invalid endpoints'); }
  if (Array.isArray(parsed)) { if (parsed.some((value) => typeof value !== 'string' || !value.trim())) throw new BadRequestException('endpoint types must be non-empty strings'); }
  else {
    const entries = object(parsed);
    for (const [type, value] of Object.entries(entries)) {
      if (!type.trim()) throw new BadRequestException('endpoint type is required');
      const entry = typeof value === 'string' ? { path: value } : object(value);
      if (typeof entry.path !== 'string' || !entry.path.startsWith('/')) throw new BadRequestException('endpoint paths must start with /');
      if (entry.method !== undefined && !['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(String(entry.method))) throw new BadRequestException('invalid endpoint HTTP method');
    }
  }
  return raw;
}
/**
 * 验证可写模型元数据，省略capabilities保持旧值。
 * @param body HTTP表单。
 * @param old 更新时锁定的旧记录，创建时为空。
 * @returns 只包含允许写入的字段。
 */
export function modelInput(body: Input, old: Input = {}): Input {
  const modelName = string(body, 'model_name', undefined, 128);
  let normalized = Object.hasOwn(old, 'capabilities') ? old.capabilities : null;
  if (body.capabilities !== undefined) {
    if (!Array.isArray(body.capabilities) || body.capabilities.some((value) => !capabilities.includes(value))) throw new BadRequestException('Invalid model capabilities');
    normalized = [...new Set(body.capabilities)];
  }
  return { model_name: modelName, description: string(body, 'description', '', 1000000), icon: string(body, 'icon', '', 128), tags: string(body, 'tags', '', 255), capabilities: normalized,
    vendor_id: integer(body.vendor_id, 0), endpoints: endpoints(string(body, 'endpoints', '', 1000000)), status: integer(body.status, 0, 0, 1), sync_official: integer(body.sync_official, 0, 0, 1), name_rule: integer(body.name_rule, 0, 0, 3) };
}
/**
 * 验证供应商引用；0沿用Go未分配语义，不把0强加为数据库FK。
 * @param client 当前锁定元数据事务。
 * @param vendorId 请求选中的供应商。
 * @throws 不存在的活跃供应商返回400。
 */
export async function assertVendor(client: SqlClient, vendorId: number): Promise<void> {
  if (vendorId !== 0 && !(await client.query('SELECT id FROM vendors WHERE id=$1 AND deleted_at IS NULL', [vendorId])).rowCount) throw new BadRequestException('vendor does not exist');
}
/**
 * 根据Go匹配规则判断元数据是否适用于路由名称。
 * @param metadata 元数据或临时行。
 * @param name 实际渠道模型名称。
 * @returns exact/prefix/contains/suffix匹配结果。
 */
export function matches(metadata: Input, name: string): boolean {
  const pattern = String(metadata.model_name);
  return metadata.name_rule === 1 ? name.startsWith(pattern) : metadata.name_rule === 2 ? name.includes(pattern) : metadata.name_rule === 3 ? name.endsWith(pattern) : name === pattern;
}
/**
 * 构造Go供应商并发冲突，不回显数据库错误。
 * @param message 具体安全错误文案。
 * @returns 带Go错误code的409异常。
 */
export function conflict(message = 'vendor data changed; preview again before applying'): ConflictException { return new ConflictException({ success: false, code: 'VENDOR_CONFLICT', message }); }

/**
 * 按Go strconv.ParseBool解析URL选项，非法值必须在删除前拒绝。
 * @param raw URL查询值，省略表示false。
 * @returns 明确布尔选择。
 */
export function queryBoolean(raw?: string): boolean {
  if (raw === undefined) return false;
  if (['1', 't', 'T', 'TRUE', 'true', 'True'].includes(raw)) return true;
  if (['0', 'f', 'F', 'FALSE', 'false', 'False'].includes(raw)) return false;
  throw new BadRequestException('Invalid boolean query parameter');
}
/**
 * JSON布尔选项不接受字符串等隐式转换。
 * @param value 外部JSON字段，省略表示false。
 * @returns 显式布尔值。
 */
export function bodyBoolean(value: unknown): boolean {
  if (value === undefined) return false;
  if (typeof value !== 'boolean') throw new BadRequestException('Invalid boolean field');
  return value;
}
