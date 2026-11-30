import type {SqlTransaction} from '../../infrastructure/database/database.types.js';
import type {AuthContext} from '../auth/auth.types.js';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { integer, object, string, type Input } from '../../common/input.js';
import { readGoOptions } from '../../infrastructure/settings/go-options.js';
import { PluginsService } from '../plugins/plugins.service.js';
import type { PluginVersion } from '../plugins/plugin.types.js';
import { ConfigValidationService } from './config-validation.service.js';
import { RequestPluginPlan, type PlanEntry } from './request-plan.js';
import type { RequestPluginInput, RequestPluginInstance, RequestPluginScope } from './request-processing.types.js';
import { requestRecord } from './request-record.js';

/** instancesOption与Go设置键一致，沿用统一加密选项和固定设置→插件锁顺序。 */
const instancesOption = 'request_plugin_setting.instances';
/** @param value 外部数组。 @param max 项数上限。 @param trim true修剪模型名；false保持Go组名原样。 @returns 有界去重字符串集合。 */
function names(value: unknown, max: number, trim: boolean): string[] { if (value === undefined || value === null) return []; if (!Array.isArray(value) || value.length > max || value.some((item) => typeof item !== 'string' || !item.trim() || [...item].length > 128)) throw new BadRequestException('Invalid instance model or group names'); return [...new Set((value as string[]).map((item) => trim ? item.trim() : item))]; }
/** @param value 管理员确认范围。 @returns 严格数组类型；空全局范围不允许伪造声明确认。 */
function scope(value: unknown): RequestPluginScope { const row = object(value); const models = names(row.models, 100, true); const channels = row.channel_types ?? []; if (!Array.isArray(channels) || channels.length > 64) throw new BadRequestException('Invalid plugin channel scope'); const channelTypes = channels.map((value) => integer(value, 0, 1)); if (new Set(channelTypes).size !== channelTypes.length || !models.length && !channelTypes.length) throw new BadRequestException('Invalid plugin scope'); return { models, channel_types: channelTypes }; }
/** @param left 保存/请求范围。 @param right 当前声明或旧确认范围。 @returns 集合相同，顺序不影响授权。 */
function equalScope(left: RequestPluginScope, right: RequestPluginScope | undefined): boolean { return Boolean(right && left.models.length === right.models.length && left.models.every((name) => right.models.includes(name)) && left.channel_types.length === right.channel_types.length && left.channel_types.every((type) => right.channel_types.includes(type))); }

/** 实例管理和实际dryrun；Relay可复用prepare返回的固定快照stage计划。 */
@Injectable()
export class RequestProcessingService {
 /** @param plugins 真实版本和原子配置事务。 @param configs 隔离schema/validateConfig校验。 */
 constructor(private readonly plugins: PluginsService, private readonly configs: ConfigValidationService) {}
 /** @param options 可选同一设置快照。 @returns 原有有序实例，不把损坏JSON当空成功。 */
 private async stored(options?:Record<string,string>):Promise<RequestPluginInstance[]>{
  const parsed:unknown=JSON.parse((options??await this.plugins.registry.options())[instancesOption]??'[]');
  if(!Array.isArray(parsed))throw new Error('Invalid stored request plugin instances');
  return parsed.map(value=>{
   const row=object(value),output:Input={};
   // Go Instance为typed struct，外层未知属性不能借config之外的字段向Admin泄密。
   for(const field of ['id','name','plugin']){const text=row[field]??'';if(typeof text!=='string')throw new Error('Invalid stored request plugin instances');output[field]=text;}
   for(const field of ['enabled','global']){const flag=row[field]??false;if(typeof flag!=='boolean')throw new Error('Invalid stored request plugin instances');output[field]=flag;}
   for(const field of ['groups','models']){const values=row[field]??[];if(!Array.isArray(values)||values.some(entry=>typeof entry!=='string'))throw new Error('Invalid stored request plugin instances');output[field]=[...values];}
   output.config=row.config??{};
   if(row.plugin_scope!==undefined&&row.plugin_scope!==null){const saved=object(row.plugin_scope),models=saved.models??[],channels=saved.channel_types??[];if(!Array.isArray(models)||models.some(entry=>typeof entry!=='string')||!Array.isArray(channels)||channels.some(entry=>!Number.isSafeInteger(entry)))throw new Error('Invalid stored request plugin instances');output.plugin_scope={models:[...models],channel_types:[...channels]};}
   return output as unknown as RequestPluginInstance;
  });
 }

 /** @param role 服务端已验证角色。 @returns root完整配置；普通管理员config=null以免泄露服务凭证。 */
 async list(role:number,client?:SqlTransaction) { const rows = await this.stored(await this.plugins.registry.options(client)); return { instances: role >= 100 ? rows : rows.map((row) => ({ ...row, config: null })) }; }
 /**
  * 验证完整有序列表并应用schema默认值；长词表仍只存加密字符串，hook使用计数视图。
  * @param input 外部实例数组。
  * @param old 保存前已有列表，允许保持旧确认scope但不自动扩大。
  * @param options 实际设置快照。
  * @returns 正规实例和其验证版本，用于提交前冲突检查。
  */
 private async normalize(input: unknown, old: RequestPluginInstance[], options: Record<string, string>) {
  if (!Array.isArray(input) || input.length > 1000 || Buffer.byteLength(JSON.stringify(input)) > 3 * 1024 * 1024) throw new BadRequestException('Request plugin settings exceed limits');
  const ids = new Set<string>(); const snapshots = new Map<string, PluginVersion>(); const validated = new Map<string, Input>(); const instances: RequestPluginInstance[] = [];
  for (const value of input) { const id = object(value).id; if (id !== undefined && id !== '') { if (typeof id !== 'string' || id.length > 128 || ids.has(id)) throw new BadRequestException('Invalid or duplicate request plugin instance id'); ids.add(id); } }
  for (const value of input) {
   const row = object(value); const name = string(row, 'name', undefined, 256).trim(); if (!name || [...name].length > 64) throw new BadRequestException('Instance names must contain 1 to 64 characters');
   if (row.enabled !== undefined && typeof row.enabled !== 'boolean' || row.global !== undefined && typeof row.global !== 'boolean') throw new BadRequestException('Instance flags must be booleans');
   const key = string(row, 'plugin', undefined, 30); let id = typeof row.id === 'string' ? row.id : ''; while (!id || !row.id && ids.has(id)) id = `rp_${randomBytes(4).toString('hex')}`; ids.add(id);
   const plugin = snapshots.get(key) ?? await this.plugins.registry.effective(key, options); if (plugin) snapshots.set(key, plugin);
   const instance: RequestPluginInstance = { id, name, plugin: key, enabled: row.enabled === true, global: row.global === true, groups: names(row.groups, 1000, false), models: names(row.models, 100, true), config: object(row.config ?? {}) };
   if (row.plugin_scope !== undefined && row.plugin_scope !== null) { const confirmed = scope(row.plugin_scope); const declaration = plugin?.meta.scope as { models?: string[]; channelTypes?: number[] } | undefined; const current = declaration ? { models: declaration.models ?? [], channel_types: declaration.channelTypes ?? [] } : undefined; if (!equalScope(confirmed, current) && !equalScope(confirmed, old.find((entry) => entry.id === id)?.plugin_scope)) throw new BadRequestException('Plugin scope changed; review and confirm it again'); instance.plugin_scope = confirmed; instance.global = false; instance.groups = []; instance.models = []; }
   if (!plugin || !this.plugins.registry.executable(plugin)) { if (instance.enabled) throw new BadRequestException('Plugin is unavailable or requires host capabilities that are not installed'); }
   else { if (!this.plugins.registry.parts(plugin).transform) throw new BadRequestException('Plugin has no request processing hooks'); const cacheKey = plugin.source_hash + ':' + JSON.stringify(instance.config); let config = validated.get(cacheKey); if (!config) { config = await this.configs.validate(plugin, instance.config); validated.set(cacheKey, config); } instance.config = structuredClone(config); }
   instances.push(instance);
  }
  if (Buffer.byteLength(JSON.stringify(instances)) > 3 * 1024 * 1024) throw new BadRequestException('Request plugin settings exceed limits');
  return { instances, snapshots };
 }
 /** @param input Go的{instances:[...]}完整有序列表。 @returns 原子保存后的实例；并发插件版本变化409。 */
 async save(input:unknown,identity:AuthContext) { const body = object(input); const options = await this.plugins.registry.options(); const normalized = await this.normalize(body.instances, await this.stored(options), options); await this.plugins.transaction(async (client) => { const current = await readGoOptions(client, this.plugins.registry.secrets); for (const [key, plugin] of normalized.snapshots) if ((await this.plugins.registry.effective(key, current, client))?.source_hash !== plugin.source_hash) throw new ConflictException('Plugin version changed; review settings again'); await this.plugins.writeOptions(client, { [instancesOption]: JSON.stringify(normalized.instances) }); },identity); return { instances: normalized.instances }; }
 /**
  * 在请求开始固定实例/源码快照；没有实例返回空计划，绝不伪造hook结果。
  * @param input 服务端已经验证的模型/协议/组/本人信息。
  * @param unsaved root dryrun的临时实例，省略时使用已保存配置。
  * @returns 只有JSON/业务头/统一推理效果的计划，不执行网络/账务。
  */
 async prepare(input: RequestPluginInput, unsaved?: unknown): Promise<RequestPluginPlan> {
  const options = await this.plugins.registry.options(); let instances = await this.stored(options);
  if (unsaved !== undefined) { const row = object(unsaved); const normalized = await this.normalize([{ ...row, enabled: true, name: row.name || row.plugin }], instances, options); instances = normalized.instances.map((instance) => ({ ...instance, global: true, models: [], plugin_scope: undefined })); }
  const loaded = new Map<string, PluginVersion | undefined>(); const entries: PlanEntry[] = []; const unavailable: RequestPluginInstance[] = [];
  for (const instance of instances) { if (!instance.enabled) continue; if (!loaded.has(instance.plugin)) loaded.set(instance.plugin, await this.plugins.registry.effective(instance.plugin, options)); const plugin = loaded.get(instance.plugin); if (!plugin) continue; if (this.plugins.registry.availableParts(plugin, options).transform) entries.push({ instance, plugin }); else if (this.plugins.registry.parts(plugin).transform) unavailable.push(instance); }
  return new RequestPluginPlan(entries, input, this.plugins.registry.engine, this.configs, unavailable);
 }
 /**
  * 金融终结后仅追加Go日志展示元数据；不修改额度、计费状态、原价格或已有日志身份。
  * @param requestId Billing实际返回的UUID，不接受客户端直接指定任意日志行。
  * @param plan 当前请求固定计划，只保存去敏record/steps，不保存请求体/头值/config。
  * @returns 已有金融日志成功更新为true；没有适用记录或日志尚不存在为false。
  */
 async record(requestId:string,plan:Pick<RequestPluginPlan,'result'>):Promise<boolean>{
  if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu.test(requestId))throw new BadRequestException('Invalid request identity');const result=plan.result();if(!result.steps.length&&!result.record.length)return false;const payload=requestRecord(result);
  // jsonb合并保留SQL原始大整数/所有价格字段；admin_info也合并，不覆盖其它管理员信息。
  const updated=await this.plugins.registry.database.query("UPDATE usage_logs SET other=jsonb_set((other::jsonb || ($2::jsonb-'admin_info')),'{admin_info}',(CASE WHEN jsonb_typeof(other::jsonb->'admin_info')='object' THEN other::jsonb->'admin_info' ELSE '{}'::jsonb END) || ($2::jsonb->'admin_info'),true)::text WHERE request_id=$1",[requestId,JSON.stringify(payload)]);return updated.rowCount===1;
 }
 /**
  * root调试按Go执行早期ingress/request、late ingress/outbound/egress，再按需检查完整回复。
  * @param input 外部dryrun表单。
  * @param user 当前root身份，不能由body伪造。
  * @returns 真实步骤、处理体和去敏记录；失败或拒绝以Go data字段表示。
  */
 async dryrun(input: unknown, user: { id: number; username: string }) {
  const body = object(input); const format = string(body, 'format', undefined, 64); if (!['openai', 'openai_responses', 'claude', 'gemini'].includes(format)) throw new BadRequestException('Unsupported request plugin format');
  const request: RequestPluginInput = { format, model: string(body, 'model', undefined, 256), path: string(body, 'path', '', 2048), group: string(body, 'group', '', 128), body: object(body.body), user };
  if (Buffer.byteLength(JSON.stringify(request.body)) > 2 * 1024 * 1024) throw new BadRequestException('Dry run body exceeds limit');
  if (body.reply !== undefined) { if (typeof body.reply !== 'string' || Buffer.byteLength(body.reply) > 16 * 1024) throw new BadRequestException('Dry run reply exceeds 16 KiB'); request.reply = body.reply; }
  const channelId = integer(body.channel_id, 0); if (channelId) { const channel = (await this.plugins.registry.database.query('SELECT id,type,payload FROM channels WHERE id=$1', [channelId])).rows[0]; if (!channel) throw new NotFoundException('Channel does not exist'); const bound = ((channel.payload as Input).setting as Input | undefined)?.request_plugins; request.channel = { id: Number(channel.id), type: Number(channel.type), bound: Array.isArray(bound) ? bound as string[] : [] }; }
  const plan = await this.prepare(request, body.instance);
  for (const [stage, late] of [['ingress', false], ['request', false], ['ingress', true], ['outbound', false], ['egress', false]] as const) { const result = await plan.run(stage, undefined, stage !== 'ingress' || late ? request.channel : undefined, late); if (result.rejected || result.failed) break; }
  const reply = request.reply === undefined ? undefined : plan.result().rejected || plan.result().failed ? null : await plan.reply(request.reply, request.channel);
  return { ...plan.result(), ...(reply === undefined ? {} : { reply }) };
 }
}
