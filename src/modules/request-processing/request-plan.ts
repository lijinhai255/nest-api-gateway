import { performance } from 'node:perf_hooks';
import { object, type Input } from '../../common/input.js';
import type { PluginVersion } from '../plugins/plugin.types.js';
import type { PluginEngineService } from '../plugins/runtime/plugin-engine.service.js';
import type { ConfigValidationService } from './config-validation.service.js';
import { modifierBase } from './model-modifiers.js';
import { applyEffects, type EffectState } from './request-effects.js';
import type { RequestPluginInput, RequestPluginInstance, RequestPluginScope } from './request-processing.types.js';

/** PlanEntry把实例和执行版本固定到请求快照，之后的设置变更不影响进行中请求。 */
export interface PlanEntry { /** 只读实例配置。 */ instance: RequestPluginInstance; /** 实际服务版本；不存在时只记录不可用失败。 */ plugin: PluginVersion }
/** StageOutcome与Go dryrun字段兼容，供Relay在出站前明确处理拒绝或失败。 */
export interface StageOutcome extends Input { /** 已提交体。 */ body: Input; /** 业务头变化。 */ headers: EffectState['headers']; /** 已运行步骤。 */ steps: Input[]; /** 去敏审计。 */ record: Input[]; /** 业务拒绝。 */ rejected: Input | null; /** 必须停止的执行失败。 */ failed: Input | null; /** 统一推理强度。 */ reasoning_effort?: string; /** 运行前客户端强度。 */ reasoning_effort_before: string }

/** @param value 任意JSON文本部分。 @returns 真实文本，不把元数据role/type当请求内容。 */
function texts(value: unknown): string[] { if (typeof value === 'string') return [value]; if (Array.isArray(value)) return value.flatMap(texts); if (!value || typeof value !== 'object') return []; const row = value as Input; return typeof row.text === 'string' ? [row.text] : texts(row.content ?? row.parts ?? row.input ?? []); }
/** @param body 当前协议JSON。 @param effort 统一推理强度。 @returns Go request阶段summary，只作内容大小判定。 */
function summary(body: Input, effort: string): Input { const messages = (Array.isArray(body.messages) ? body.messages : Array.isArray(body.contents) ? body.contents : Array.isArray(body.input) ? body.input : []) as Input[]; const users = messages.filter((message) => message.role === 'user'); const content = texts(messages).join(''); const image = (value: unknown): boolean => Array.isArray(value) ? value.some(image) : value !== null && typeof value === 'object' ? Object.entries(value).some(([key, entry]) => ['image_url', 'input_image'].includes(key) || key === 'type' && ['image', 'image_url', 'input_image'].includes(String(entry)) || image(entry)) : false; return { messageCount: messages.length, toolCount: Array.isArray(body.tools) ? body.tools.length : 0, lastUserTextLength: [...texts(users.at(-1)).join('')].length, totalTextLength: [...content].length, hasImages: image(body), reasoningEffort: effort }; }
/** @param body 协议请求体。 @returns 既有客户端统一强度，没有则空字符串。 */
function effortOf(body: Input): string { return typeof body.reasoning_effort === 'string' ? body.reasoning_effort : typeof (body.reasoning as Input | undefined)?.effort === 'string' ? String((body.reasoning as Input).effort) : ''; }
/** @param scope 已确认或当前声明范围。 @param model 原对外名称。 @param type 渠道类型，尚未选择为0。 @returns 该范围是否涵盖当前请求。 */
function covers(scope: RequestPluginScope, model: string, type: number): boolean { const base = modifierBase(model); return (!scope.models.length || scope.models.includes(model) || scope.models.includes(base)) && (!scope.channel_types.length || type > 0 && scope.channel_types.includes(type)); }
/** @param value 插件findings。 @returns 经过白名单验证的计数，移除内容路径避免泄露匹配值。 */
function findings(value: unknown): Input[] { if (value === undefined) return []; if (!Array.isArray(value) || value.length > 32) throw new Error('Invalid findings'); return value.map((entry) => { const row = object(entry); if (Object.keys(row).some((key) => !['rule', 'category', 'path', 'count'].includes(key)) || typeof row.rule !== 'string' || !row.rule || [...row.rule].length > 256 || !Number.isSafeInteger(row.count) || Number(row.count) < 0 || row.category !== undefined && (typeof row.category !== 'string' || [...row.category].length > 256)) throw new Error('Invalid finding'); return { rule: row.rule, ...(row.category ? { category: row.category } : {}), count: row.count }; }); }
/** @param value 插件本地化说明。 @returns Go有界locale说明，不包含抛出异常文本。 */
function notice(value: unknown): Input | undefined { if (value === undefined) return undefined; const row = typeof value === 'string' ? { en: value } : object(value); if (!Object.hasOwn(row, 'en') || Object.keys(row).length > 8 || Object.entries(row).some(([locale, text]) => !/^[a-zA-Z][a-zA-Z0-9-]{0,31}$/u.test(locale) || typeof text !== 'string' || [...text].length > 200)) throw new Error('Invalid plugin notice'); return row; }
/** @param result 插件拒绝/停止结果。 @param instance 当前实例。 @returns 有界安全拒绝字段。 */
function rejection(result: Input, instance: string): Input { if (typeof result.code !== 'string' || !/^[a-z0-9_.-]{1,64}$/u.test(result.code) || result.message !== undefined && (typeof result.message !== 'string' || [...result.message].length > 256)) throw new Error('Invalid rejection'); return { instance, code: result.code, message: result.message ?? '' }; }

/** 单个请求的有序插件计划；全局/组/渠道、late ingress和每实例效果保持Go语义。 */
export class RequestPluginPlan {
 /** ingressRan只标记早期执行实例，避免late ingress重复全局处理。 */ private readonly ingressRan = new Set<string>();
 /** state是已提交效果，单实例失败不得污染它。 */ private state: EffectState;
 /** reasoningApplied记录实际reasoning.set，即使与原值相同也按Go响应报告。 */ private reasoningApplied = false;
 /** outcome累计Go步骤/去敏记录及停止状态。 */ private readonly outcome: StageOutcome;
 /** @param entries 固定实例/版本快照。 @param input 服务端请求上下文。 @param engine 隔离hook执行器。 @param configs 关键词视图。 */
 constructor(private readonly entries: PlanEntry[], readonly input: RequestPluginInput, private readonly engine: PluginEngineService, private readonly configs: ConfigValidationService) { const effort = input.modifierEffort ?? effortOf(input.body); this.state = { body: structuredClone(input.body), headers: { set: {}, remove: [] }, effort, record: {} }; this.outcome = { body: this.state.body, headers: this.state.headers, steps: [], record: [], rejected: null, failed: null, reasoning_effort_before: effort }; }
 /** @param stage 当前阶段。 @param channel 本次尝试渠道；省略时不匹配渠道范围。 @returns 按Go全局→组→渠道且稳定去重后的实例。 */
 private scope(stage: string, channel?: RequestPluginInput['channel']): PlanEntry[] {
  const entries: PlanEntry[] = []; const base = modifierBase(this.input.model);
  /** @param entry 候选实例。 @returns 不适用时跳过，首次适用时保留原顺序。 */
  const add = (entry: PlanEntry) => { if (entries.includes(entry) || !entry.instance.enabled || !entry.plugin.hooks.includes(stage)) return; if (!entry.instance.plugin_scope && entry.instance.models.length && !entry.instance.models.includes(this.input.model) && !entry.instance.models.includes(base)) return; entries.push(entry); };
  for (const entry of this.entries) { const scope = entry.instance.plugin_scope; if (scope) { const declared = entry.plugin.meta.scope as { models?: string[]; channelTypes?: number[] } | undefined; if (declared && covers(scope, this.input.model, channel?.type ?? 0) && covers({ models: declared.models ?? [], channel_types: declared.channelTypes ?? [] }, this.input.model, channel?.type ?? 0)) add(entry); } else if (entry.instance.global) add(entry); }
  if (this.input.group) for (const entry of this.entries) if (!entry.instance.plugin_scope && entry.instance.groups.includes(this.input.group)) add(entry);
  for (const bound of channel?.bound ?? []) { const entry = this.entries.find((entry) => entry.instance.id === bound); if (entry && !entry.instance.plugin_scope) add(entry); }
  return entries;
 }
 /** @param entry 固定实例。 @param stage 当前阶段。 @param channel 当前尝试。 @returns 不包含渠道凭证的Go ctx。 */
 private context(entry: PlanEntry, stage: string, channel?: RequestPluginInput['channel']): { context: Input; keywords: Record<string, string[]> } { const view = this.configs.view(entry.plugin, entry.instance.config); return { context: { stage, format: this.input.format, path: this.input.path ?? '', model: this.input.model, upstreamModel: this.input.model, ...(this.input.group ? { group: this.input.group } : {}), ...(channel ? { channel: { id: channel.id, type: channel.type } } : {}), ...(this.input.user ? { user: this.input.user } : {}), instance: { id: entry.instance.id, name: entry.instance.name }, attempt: 0, config: view.config }, keywords: view.keywords }; }
 /**
  * 执行一阶段；失败或拒绝后后续调用返回已停止结果，不发生上游或账务副作用。
  * @param stage ingress/request/outbound/egress。
  * @param body 当前协议体；省略时继续上次结果，Relay可在适配后提供新体。
  * @param channel 当前渠道，仅晚期/出站阶段可提供。
  * @param late true只运行早期未覆盖的ingress实例。
  * @returns 累计步骤与已提交结果，调用方必须检查rejected/failed。
  */
 async run(stage: string, body: Input = this.state.body, channel?: RequestPluginInput['channel'], late = false): Promise<StageOutcome> {
  if (!['ingress', 'request', 'outbound', 'egress'].includes(stage)) throw new Error('Unknown request plugin stage');
  if (this.outcome.rejected || this.outcome.failed) return this.result(); this.state.body = structuredClone(body);
  for (const entry of this.scope(stage, channel)) {
   if (stage === 'ingress') { if (late && this.ingressRan.has(entry.instance.id)) continue; if (!late) this.ingressRan.add(entry.instance.id); }
   const start = performance.now(); const step: Input = { instance: entry.instance.id, name: entry.instance.name, plugin: entry.instance.plugin, version: entry.plugin.version, stage, action: 'continue', effects: 0, duration_ms: 0 };
   const record: Input = { plugin: entry.instance.plugin, name: entry.plugin.meta.name_i18n ?? { en: entry.plugin.meta.name }, stage };
   try {
    const call = this.context(entry, stage, channel); const result = object(await this.engine.execute(entry.plugin.source, { hook: stage, args: [call.context, { body: this.state.body, headers: this.state.headers.set, ...(stage === 'request' ? { summary: summary(this.state.body, this.state.effort) } : {}) }], keywords: call.keywords }));
    const explanation = notice(result.notice); if (explanation) record.notice = explanation; const found = findings(result.findings); if (found.length) { step.findings = found; record.findings = found.map((item) => ({ ...(item.category ? { category: item.category } : {}), count: item.count })); }
    if (result.action === 'reject') { if (Object.keys(result).some((key) => !['action', 'code', 'message', 'ruleId', 'findings', 'notice'].includes(key))) throw new Error('Unknown rejection member'); this.outcome.rejected = rejection(result, entry.instance.id); step.action = 'reject'; if (result.ruleId) step.rule = result.ruleId; record.rejected = { code: result.code }; this.outcome.record.push(record); }
    else {
     if (result.action !== 'continue' || Object.keys(result).some((key) => !['action', 'effects', 'findings', 'notice'].includes(key))) throw new Error('Invalid stage result');
     const next = applyEffects(stage, { ...this.state, record }, result.effects, this.state.effort); this.state = next; if (Object.hasOwn(next.record, 'reasoning_effort')) this.reasoningApplied = true; step.effects = Array.isArray(result.effects) ? result.effects.length : 0;
     if (Number(step.effects) || found.length || explanation) this.outcome.record.push(next.record);
    }
   } catch { step.action = 'fail'; step.error_class = 'invalid_effect'; step.error = 'Plugin hook or effect failed'; if (entry.plugin.meta.optional !== true) { this.outcome.failed = { instance: entry.instance.id, error: 'Plugin hook or effect failed' }; record.rejected = { code: 'request_plugin_failed' }; this.outcome.record.push(record); } }
   step.duration_ms = Math.floor(performance.now() - start); this.outcome.steps.push(step); if (this.outcome.rejected || this.outcome.failed) break;
  }
  return this.result();
 }
 /** @returns Go结果的克隆引用快照；字符串/请求值不会进入审计记录。 */
 result(): StageOutcome { this.outcome.body = this.state.body; this.outcome.headers = this.state.headers; if (this.reasoningApplied) this.outcome.reasoning_effort = this.state.effort; this.outcome.record = this.outcome.record.slice(0, 64); return structuredClone(this.outcome); }
 /**
  * 对单个完整文本回复按Go UTF-16 span验证/遮盖；不宣称流式hold和协议帧适配已完成。
  * @param text 完整模型回复。
  * @param channel 当前渠道。
  * @returns 脱敏文本和实际停止；失败按插件optional处理并记录failed。
  */
 async reply(text: string, channel?: RequestPluginInput['channel']): Promise<{ text: string; stopped: Input | null }> {
  let output = text; let stopped: Input | null = null;
  if (this.outcome.rejected || this.outcome.failed) return { text: '', stopped: null };
  for (const entry of this.scope('reply', channel)) {
   const start = performance.now(); const step: Input = { instance: entry.instance.id, name: entry.instance.name, plugin: entry.instance.plugin, version: entry.plugin.version, stage: 'reply', action: 'continue', effects: 0, duration_ms: 0 };
   try {
    const call = this.context(entry, 'reply', channel); const result = object(await this.engine.execute(entry.plugin.source, { hook: 'reply', args: [call.context, { stream: false, outputs: [{ index: 0, text: output, offset: 0, final: true }] }], keywords: call.keywords })); const found = findings(result.findings); const explanation = notice(result.notice); const record: Input = { plugin: entry.instance.plugin, name: entry.plugin.meta.name_i18n ?? { en: entry.plugin.meta.name }, stage: 'reply' };
    if (found.length) { step.findings = found; const counts = new Map<string, number>(); for (const finding of found) counts.set(String(finding.category ?? ''), (counts.get(String(finding.category ?? '')) ?? 0) + Number(finding.count)); record.findings = [...counts].map(([category, count]) => ({ ...(category ? { category } : {}), count })); } if (explanation) record.notice = explanation;
    if (Object.keys(result).some((key) => !(result.action === 'continue' ? ['action', 'mask', 'hold', 'findings', 'notice'] : result.action === 'stop' ? ['action', 'code', 'message', 'findings', 'notice'] : ['action', 'findings', 'notice']).includes(key))) throw new Error('Unknown reply result field');
    if (result.action === 'stop') { stopped = rejection(result, entry.instance.id); output = ''; step.action = 'stop'; record.rejected = { code: result.code }; this.outcome.record.push(record); }
    else if (result.action !== 'pass') {
     if (result.action !== 'continue' || result.hold !== undefined && (!Number.isSafeInteger(result.hold) || Number(result.hold) < 0 || Number(result.hold) > 8192) || result.mask !== undefined && (!Array.isArray(result.mask) || result.mask.length > 1024)) throw new Error('Invalid reply result');
     const spans = ((result.mask ?? []) as unknown[]).map((value) => { const row = object(value); if (Object.keys(row).some((key) => !['index', 'start', 'end', 'category'].includes(key)) || row.index !== 0 || !Number.isSafeInteger(row.start) || !Number.isSafeInteger(row.end) || Number(row.start) < 0 || Number(row.end) <= Number(row.start) || Number(row.end) > output.length) throw new Error('Invalid reply mask'); return { start: Number(row.start), end: Number(row.end) }; }).sort((a, b) => a.start - b.start || a.end - b.end);
     const merged: { start: number; end: number }[] = []; for (const span of spans) { const last = merged.at(-1); if (last && span.start <= last.end) last.end = Math.max(last.end, span.end); else merged.push({ ...span }); }
     let masked = ''; let index = 0; for (const span of merged) { masked += output.slice(index, span.start) + '***'; index = span.end; } output = masked + output.slice(index); step.effects = merged.length;
     if (merged.length) record.masked = merged.length; if (merged.length || found.length || explanation) this.outcome.record.push(record);
    } else { step.action = 'pass'; if (found.length || explanation) this.outcome.record.push(record); }
   } catch { step.action = 'fail'; step.error = 'Reply hook or mask failed'; if (entry.plugin.meta.optional !== true) this.outcome.failed = { instance: entry.instance.id, error: 'Reply hook or mask failed' }; }
   step.duration_ms = Math.floor(performance.now() - start); this.outcome.steps.push(step); if (stopped || this.outcome.failed) break;
  }
  return { text: output, stopped };
 }
}
