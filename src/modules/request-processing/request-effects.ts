import { isDeepStrictEqual } from 'node:util';
import { object, type Input } from '../../common/input.js';

/** billingFields包含Go价格字段和Nest预留预算，出站后不得改变。 */
const billingFields = ['model', 'stream', 'stream_options', 'n', 'generationConfig.candidateCount', 'generationConfig.maxOutputTokens', 'size', 'quality', 'resolution', 'seconds', 'duration', 'service_tier', 'max_tokens', 'max_completion_tokens'];
/** protectedHeaders防止插件覆盖宿主认证、连接及身份头。 */
const protectedHeaders = new Set(['authorization', 'proxy-authorization', 'cookie', 'set-cookie', 'host', 'content-length', 'content-type', 'connection', 'transfer-encoding', 'upgrade', 'trailer', 'te', 'x-api-key', 'api-key', 'x-goog-api-key', 'openai-organization', 'x-auth-session', 'new-api-user', 'x-forwarded-for', 'x-real-ip']);
/** EffectState是一次插件的待提交效果；验证失败时不能局部写回。 */
export interface EffectState { /** 处理后JSON体。 */ body: Input; /** 待发送业务头，不含认证值。 */ headers: { set: Record<string, string>; remove: string[] }; /** 统一推理强度。 */ effort: string; /** 仅包含路径/计数的记录。 */ record: Input }

/** @param raw RFC6901指针。 @returns 解码后路径；拒绝原型链和超深路径。 */
function pointer(raw: unknown): string[] { if (typeof raw !== 'string' || raw !== '' && !raw.startsWith('/') || /~(?![01])/u.test(raw)) throw new Error('Invalid JSON pointer'); const parts = raw === '' ? [] : raw.slice(1).split('/').map((part) => part.replaceAll('~1', '/').replaceAll('~0', '~')); if (parts.length > 128 || parts.some((part) => ['__proto__', 'prototype', 'constructor'].includes(part))) throw new Error('Unsafe JSON pointer'); return parts; }
/** @param root 当前JSON体。 @param parts 已验证指针。 @returns 真实存在的值，不穿过继承属性。 */
function read(root: unknown, parts: string[]): unknown { let value = root; for (const part of parts) { if (!value || typeof value !== 'object' || !Object.hasOwn(value, part)) throw new Error('Missing JSON path'); value = (value as Input)[part]; } return value; }
/** @param root 待提交克隆。 @param parts 目标指针。 @param op RFC6902写操作。 @param value 已克隆新值。 @returns 可替换的根对象/数组。 */
function write(root: unknown, parts: string[], op: string, value?: unknown): unknown {
 if (!parts.length) { if (op === 'remove') throw new Error('Cannot remove root body'); return structuredClone(value); }
 const parent = read(root, parts.slice(0, -1)); const key = parts.at(-1)!; if (!parent || typeof parent !== 'object') throw new Error('Invalid JSON parent');
 if (Array.isArray(parent)) { const index = key === '-' && op === 'add' ? parent.length : /^(?:0|[1-9]\d*)$/u.test(key) ? Number(key) : -1; if (!Number.isSafeInteger(index) || index < 0 || index > parent.length || op !== 'add' && index === parent.length) throw new Error('Invalid JSON array index'); if (op === 'add') parent.splice(index, 0, structuredClone(value)); else if (op === 'remove') parent.splice(index, 1); else parent[index] = structuredClone(value); }
 else { if (op !== 'add' && !Object.hasOwn(parent, key)) throw new Error('Missing JSON path'); if (op === 'remove') delete (parent as Input)[key]; else Object.defineProperty(parent, key, { value: structuredClone(value), enumerable: true, writable: true, configurable: true }); } return root;
}
/** @param root 已应用效果对象。 @param dotted 内部固定路径。 @returns 值和是否存在，区分省略与null。 */
function field(root: Input, dotted: string): unknown { let value: unknown = root; for (const key of dotted.split('.')) { if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) return { exists: false }; value = (value as Input)[key]; } return { exists: true, value }; }
/** @param name 外部header.patch名称。 @returns 安全规范头名；保护头不能被新增或移除。 */
function header(name: string): string { if (!/^[!#$%&'*+.^_`|~\da-z-]+$/iu.test(name) || protectedHeaders.has(name.toLowerCase()) || /^(?:sec-|proxy-)/iu.test(name)) throw new Error('Protected or invalid header'); return name.toLowerCase().split('-').map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join('-'); }
/**
 * 原子应用一实例的有界效果；各stage允许能力与Go一致，媒体能力未实现时显式失败。
 * @param stage ingress/request/outbound/egress。
 * @param before 当前已提交状态。
 * @param raw 插件effects数组，省略为空。
 * @param currentEffort 当前客户端/先前插件强度。
 * @returns 全部检查成功后的克隆，不修改before。
 */
export function applyEffects(stage: string, before: EffectState, raw: unknown, currentEffort: string): EffectState {
 const effects = raw === undefined ? [] : raw; if (!Array.isArray(effects) || effects.length > 32) throw new Error('Invalid effects');
 const next = structuredClone(before); const changes: Input[] = []; let operations = 0;
 for (const value of effects) {
  const effect = object(value);
  if (effect.type === 'reasoning.set' && stage === 'request') { if (Object.keys(effect).some((key) => !['type', 'effort', 'override'].includes(key)) || typeof effect.effort !== 'string' || !['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(effect.effort) || effect.override !== undefined && typeof effect.override !== 'boolean') throw new Error('Invalid reasoning effect'); if (!currentEffort || effect.override === true) { next.effort = effect.effort; next.record.reasoning_effort = effect.effort; } }
  else if (effect.type === 'json.patch' && ['ingress', 'outbound'].includes(stage)) {
   if (Object.keys(effect).some((key) => !['type', 'ops'].includes(key)) || !Array.isArray(effect.ops)) throw new Error('Invalid JSON effects'); operations += effect.ops.length; if (operations > 512) throw new Error('Too many JSON operations');
   for (const rawOperation of effect.ops) {
    const operation = object(rawOperation); const op = String(operation.op); if (!['add', 'remove', 'replace', 'move', 'copy', 'test'].includes(op) || Object.keys(operation).some((key) => !['op', 'path', 'from', 'value'].includes(key))) throw new Error('Invalid JSON operation'); const path = pointer(operation.path);
    if (['add', 'replace', 'test'].includes(op) && !Object.hasOwn(operation, 'value')) throw new Error('JSON value required');
    if (op === 'test') { if (!isDeepStrictEqual(read(next.body, path), operation.value)) throw new Error('JSON test failed'); continue; }
    let replacement = operation.value;
    if (['move', 'copy'].includes(op)) { const from = pointer(operation.from); if (op === 'move' && path.length > from.length && from.every((part, index) => part === path[index])) throw new Error('Cannot move into child'); replacement = structuredClone(read(next.body, from)); if (op === 'move') next.body = object(write(next.body, from, 'remove')); }
    next.body = object(write(next.body, path, ['copy', 'move'].includes(op) ? 'add' : op, replacement));
    changes.push({ op, path: path.join('.'), ...(operation.from ? { from: pointer(operation.from).join('.') } : {}), ...(op !== 'remove' ? { type: replacement === null ? 'null' : Array.isArray(replacement) ? 'array' : typeof replacement, ...(typeof replacement === 'string' ? { length: [...replacement].length } : {}) } : {}) });
   }
  } else if (effect.type === 'header.patch' && stage === 'outbound') {
   if (Object.keys(effect).some((key) => !['type', 'set', 'remove'].includes(key))) throw new Error('Invalid header effect'); const set = effect.set === undefined ? {} : object(effect.set); const remove = effect.remove ?? []; if (!Array.isArray(remove) || remove.some((name) => typeof name !== 'string') || Object.keys(set).length + remove.length > 64) throw new Error('Invalid header effect');
   for (const name of remove as string[]) { const key = header(name); delete next.headers.set[key]; if (!next.headers.remove.includes(key)) next.headers.remove.push(key); }
   for (const [name, value] of Object.entries(set)) { const key = header(name); if (typeof value !== 'string' || /[\r\n\0]/u.test(value) || value.length > 8192) throw new Error('Invalid header value'); next.headers.set[key] = value; next.headers.remove = next.headers.remove.filter((name) => name !== key); }
   next.record.headers = { set: Object.keys(set).map(header), remove: (remove as string[]).map(header) };
  } else throw new Error('Unsupported effect for stage');
 }
 const guarded = stage === 'ingress' ? ['model', 'stream'] : stage === 'outbound' ? billingFields : [];
 for (const name of guarded) if (!isDeepStrictEqual(field(before.body, name), field(next.body, name))) throw new Error('Effects changed guarded routing or billing fields');
 if (Buffer.byteLength(JSON.stringify(next.body)) > 2 * 1024 * 1024) throw new Error('Result body exceeds limit');
 if (changes.length) next.record.changes = changes.slice(0, 64); if (changes.length > 64) next.record.more_changes = changes.length - 64;
 return next;
}
