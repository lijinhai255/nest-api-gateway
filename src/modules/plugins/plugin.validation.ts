import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { object, type Input } from '../../common/input.js';
import type { PluginInspection } from './runtime/plugin-engine.service.js';

/** @param source UTF-8源码。 @returns 来源字节SHA256，不在hash前正规化。 */
export function sourceHash(source: string): string { return createHash('sha256').update(source).digest('hex'); }
/** @param value 路径或清单key。 @returns Go允许的规范键。 @throws 保留namespace/超长/非法键400。 */
export function pluginKey(value: unknown): string { if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,29}$/u.test(value) || ['api', 'assets', 'setup', 'v1', 'console', 'login', 'oauth', 'pricing', 'channels', 'chat', 'dashboard', 'models', 'playground', 'profile', 'security', 'subscriptions', 'system-info', 'task-plugins', 'usage-logs', 'users', 'wallet', 'request-processing'].includes(value)) throw new BadRequestException('Invalid or reserved plugin key'); return value; }
/**
 * 验证实际编译清单；只保存JSON声明，不把清单能力当作已实现的宿主能力。
 * @param inspected QuickJS实际编译结果。
 * @returns Go可序列化清单，name本地化对象转换成name和name_i18n。
 */
export function metadata(inspected: PluginInspection): Input {
 const meta = structuredClone(inspected.meta); pluginKey(meta.key);
 if (meta.apiVersion !== 1 || typeof meta.version !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u.test(meta.version) || meta.version.length > 64) throw new BadRequestException('Plugin requires API version 1 and a semver version');
 if (typeof meta.name === 'object' && meta.name) { const names = object(meta.name); meta.name_i18n = names; meta.name = names.en ?? names.zh ?? Object.values(names)[0]; }
 if (typeof meta.name !== 'string' || !meta.name.trim()) throw new BadRequestException('Plugin name is required');
 object(meta.author);
 for (const field of ['models', 'channelTypes']) { if (meta[field] === undefined || meta[field] === null) meta[field] = null; else if (!Array.isArray(meta[field]) || (meta[field] as unknown[]).some((value) => field === 'models' ? typeof value !== 'string' || !value.trim() || value.trim() !== value : typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0 || [60, 61].includes(value))) throw new BadRequestException(`Invalid plugin ${field}`); }
 if (meta.fetchMode !== undefined && meta.fetchMode !== '' && (!['per_task', 'batch'].includes(String(meta.fetchMode)) || !(meta.models as unknown[] | null)?.length)) throw new BadRequestException('Task plugin requires models and a valid fetchMode');
 meta.fetchMode ??= ''; meta.sortPriority ??= 0;
 if (!Number.isSafeInteger(meta.sortPriority) || Number(meta.sortPriority) < -2147483648 || Number(meta.sortPriority) > 2147483647) throw new BadRequestException('Invalid sortPriority');
 for (const route of (meta.routes ?? []) as unknown[]) { const row = object(route); if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(String(row.method)) || typeof row.path !== 'string' || !row.path.startsWith('/') || row.path.includes('..') || !['submit', 'query', 'dynamic'].includes(String(row.type))) throw new BadRequestException('Invalid plugin route'); }
 return meta;
}
/**
 * 检查图标data URI和字节签名；SVG另由图片接口CSP禁脚本/网络。
 * @param value 可选上传图标文本。
 * @returns 未改写data URI，省略时为空。
 */
export function pluginIcon(value: unknown): string {
 if (value === undefined || value === '') return '';
 if (typeof value !== 'string' || value.length > 710000) throw new BadRequestException('Plugin icon exceeds 512 KiB');
 const match = /^data:(image\/(?:svg\+xml|png));base64,([A-Za-z0-9+/]*={0,2})$/u.exec(value); if (!match) throw new BadRequestException('Plugin icon must be a PNG or SVG data URI');
 const bytes = Buffer.from(match[2]!, 'base64'); if (!bytes.length || bytes.length > 512 * 1024 || bytes.toString('base64') !== match[2]) throw new BadRequestException('Invalid plugin icon');
 if (match[1] === 'image/png' ? !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) : !/<svg(?:\s|>)/iu.test(bytes.toString('utf8')) || /<script|<foreignObject|\bon[a-z]+\s*=|javascript\s*:/iu.test(bytes.toString('utf8'))) throw new BadRequestException('Invalid plugin image');
 return value;
}
