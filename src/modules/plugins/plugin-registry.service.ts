import { Injectable, NotFoundException, type OnModuleInit } from '@nestjs/common';
import { readdir, readFile } from 'node:fs/promises';
import { DatabaseService } from '../../infrastructure/database/database.service.js';
import { SecretsService } from '../../common/secrets.service.js';
import { readGoOptions } from '../../infrastructure/settings/go-options.js';
import type { SqlTransaction } from '../../infrastructure/database/database.types.js';
import type { Input } from '../../common/input.js';
import { PluginEngineService } from './runtime/plugin-engine.service.js';
import { metadata, sourceHash } from './plugin.validation.js';
import { pluginStages, type PluginVersion } from './plugin.types.js';

/** 内置工厂与持久override的分层注册表，每次读取数据库而不依赖过期全局缓存。 */
@Injectable()
export class PluginRegistryService implements OnModuleInit {
 /** factories原样保留Go内置源码；不会往task_plugins伪造工厂行。 */ readonly factories = new Map<string, PluginVersion>();
 /** taskHost由真实任务模块单向注册，未装配时不宣称任务可执行。 */ private taskHost?: (plugin: PluginVersion) => boolean;
 /** publishedAt仅代表本进程实际完成首次编译的时刻。 */ private publishedAt = '';
 /** currentRevision/generation追踪本进程实际读取到的版本变化，不伪造多实例generation。 */ private currentRevision = ''; private generation = 0;
 /** @param database 唯一TypeORM池。 @param secrets 加密设置解码。 @param engine 独立编译执行器。 */
 constructor(readonly database: DatabaseService, readonly secrets: SecretsService, readonly engine: PluginEngineService) {}
 /** @returns 全部工厂实际编译后完成；坏源码阻止启动而不是伪造registered。 */
 async onModuleInit(): Promise<void> {
  const directory = new URL('./builtin/', import.meta.url); const keys = (await readdir(directory, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  for (const key of keys) {
   const source = await readFile(new URL(`${key}/plugin.js`, directory), 'utf8'); const inspected = await this.engine.inspect(source); const meta = metadata(inspected); let icon = '';
   for (const [file, mime] of [['icon.svg', 'image/svg+xml'], ['icon.png', 'image/png']]) { try { icon = `data:${mime};base64,${(await readFile(new URL(`${key}/${file}`, directory))).toString('base64')}`; break; } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; } }
   if (meta.key !== key) throw new Error('Factory key does not match directory');
   this.factories.set(key, { ...inspected, meta, key, version: String(meta.version), source, source_hash: sourceHash(source), layer: 'factory', icon });
  }
  this.publishedAt = new Date().toISOString();
 }
 /** @param row 参数化SQL读取的受信数据库行。 @returns 已持久编译的override。 */
 fromRow(row: Input): PluginVersion { return { key: String(row.key), version: String(row.version), meta: row.meta as Input, hooks: row.hooks as string[], members: (row.meta as Input).__members as Record<string, string[]> ?? {}, source: String(row.source), source_hash: String(row.source_hash), icon: String(row.icon), row, layer: 'override' }; }
 /** @param key 已验证插件键。 @param version 可选版本；空表示有效override或工厂。 @returns 实际持久/工厂版本；无则404。 */
 async get(key: string, version?: string): Promise<PluginVersion> {
  const row = (await this.database.query(`SELECT * FROM task_plugins WHERE key=$1 ${version ? 'AND version=$2' : 'AND active'} ORDER BY id DESC LIMIT 1`, version ? [key, version] : [key])).rows[0];
  if (row) return this.fromRow(row);
  const factory = this.factories.get(key); if (factory && (!version || factory.version === version)) return factory;
  throw new NotFoundException('Plugin version not found');
 }
 /** @param key 规范插件键。 @param row 当前active override。 @param options 同一读取快照的Go设置。 @returns 实际启用override或工厂回退；全部关闭时undefined。 */
 private select(key: string, row: Input | undefined, options: Record<string, string>): PluginVersion | undefined { const override = row ? this.fromRow(row) : undefined; if (override && this.enabled(override, options)) return override; const factory = this.factories.get(key); return factory && this.enabled(factory, options) ? factory : undefined; }
 /**
  * 获取实际服务的源码/清单，供请求执行和价格适配共同使用，不能拿管理列表的disabled元数据执行。
  * @param key 插件键。
  * @param options 可选已解密设置；事务内调用时应传同事务读取的设置。
  * @param client 可选同一QueryRunner，省略时使用唯一数据源。
  * @returns 实际启用版本；全部关闭/不存在为undefined。
  */
 async effective(key: string, options?: Record<string, string>, client: Pick<SqlTransaction, 'query'> = this.database): Promise<PluginVersion | undefined> { const row = (await client.query('SELECT * FROM task_plugins WHERE key=$1 AND active', [key])).rows[0]; return this.select(key, row, options ?? await readGoOptions(client, this.secrets)); }
 /** @returns 当前Go设置，未保存值由各调用方应用明确Go缺省。 */
 options(client?:SqlTransaction): Promise<Record<string, string>> { return readGoOptions(client??this.database, this.secrets); }
 /** @param supports 已装配JSON任务宿主的严格能力谓词。 @returns 注册后只有通过谓词的版本获得task能力。 */
 registerTaskHost(supports: (plugin: PluginVersion) => boolean): void { this.taskHost = supports; }
 /** @param plugin 实际版本。 @param options 可选Go设置快照。 @returns 已装配能力，主开关只影响task/provider，不影响transform。 */
 availableParts(plugin: PluginVersion, options?: Record<string, string>) { const declared = this.parts(plugin); const transform = declared.transform && !plugin.meta.fetchMode && !(Array.isArray(plugin.meta.relay) && plugin.meta.relay.length) && (!this.factories.has(plugin.key) || ['request-filter', 'request-redact', 'auto-reasoning'].includes(plugin.key)); return { ...declared, transform, task: Boolean(declared.task && this.taskHost?.(plugin) && (options?.TaskPluginEnabled ?? 'true') === 'true'), provider: false, login: false, refresh: false }; }
 /** @param plugin 已编译版本。 @returns 真正可执行的请求处理能力；task/provider需后续宿主调度，不虚报。 */
 parts(plugin: PluginVersion) { const hooks = pluginStages.filter((hook) => plugin.hooks.includes(hook)); return { task: Boolean(plugin.meta.fetchMode), provider: Array.isArray(plugin.meta.relay) && plugin.meta.relay.length > 0, transform: hooks.length > 0, transform_hooks: hooks, login: false, refresh: false }; }
 /** @param plugin 编译版本。 @returns 当前是否已提供实际完整宿主能力。 */
 executable(plugin: PluginVersion, options?: Record<string, string>): boolean { const available = this.availableParts(plugin, options); return available.transform || available.task; }
 /** @param plugin 当前版本。 @param options 已解密Go选项。 @returns 是否被关闭；override关闭可回退factory但工厂关闭集合独立控制。 */
 enabled(plugin: PluginVersion, options: Record<string, string>): boolean { if (plugin.layer === 'override') return plugin.row?.enabled === true; const disabled: unknown = JSON.parse(options.TaskPluginDisabledFactoryKeys ?? '[]'); if (!Array.isArray(disabled)) throw new Error('Invalid factory settings'); return !disabled.includes(plugin.key); }
 /** @returns 所有键的当前版本和实际运行状态，不产生请求或扣费。 */
 async list() {
  const rows = (await this.database.query('SELECT * FROM task_plugins WHERE active ORDER BY key')).rows; const options = await this.options();
  const keys = [...new Set([...this.factories.keys(), ...rows.map((row) => String(row.key))])].sort();
  const counts = (await this.database.query("SELECT platform,count(*)::text AS count FROM task_history WHERE status NOT IN('SUCCESS','FAILURE') GROUP BY platform")).rows;
  const channels = (await this.database.query('SELECT id,name,type,payload FROM channels WHERE status=1')).rows;
  return keys.map((key) => {
   const row = rows.find((entry) => entry.key === key); const plugin = row ? this.fromRow(row) : this.factories.get(key)!; const factory = this.factories.get(key); const enabled = this.enabled(plugin, options);
   const effective = this.select(key, row, options); const executable = effective && this.executable(effective, options);
   // globalOff区分已注册任务宿主被全局关闭，不能误报缺少宿主；纯transform不随task开关关闭。
   const supported = this.availableParts(effective ?? plugin, { ...options, TaskPluginEnabled: 'true' }), globalOff = (options.TaskPluginEnabled ?? 'true') !== 'true' && supported.task && !supported.transform;
   const meta = { ...plugin.meta }; delete meta.__members;
   return { meta, source: row ? factory ? 'override_over_factory' : 'override' : 'factory', enabled, active: true, source_hash: plugin.source_hash, has_icon: Boolean(plugin.icon), remark: row?.remark ?? '', runtime_status: !effective || globalOff ? 'disabled' : !executable ? 'not_registered' : enabled ? 'registered' : 'disabled_fallback', ...(!effective || globalOff || executable ? {} : { runtime_error: 'This plugin requires host task/provider capabilities that are not installed' }), ...(row && factory ? { factory_meta: factory.meta } : {}), channel_count: channels.filter((channel) => this.bound(channel, key)).length, in_flight_count: Number(counts.find((entry) => entry.platform === key)?.count ?? 0), skipped_routes: [], ...this.parts(effective ?? plugin) };
  }).sort((a, b) => Number(b.meta.sortPriority) - Number(a.meta.sortPriority) || String(a.meta.key).localeCompare(String(b.meta.key)));
 }
 /** @param channel 只包含安全渠道配置的行。 @param key 要检查的插件。 @returns 是否实际绑定主/扩展插件。 */
 bound(channel: Input, key: string): boolean { const settings = ((channel.payload as Input)?.setting ?? {}) as Input; return settings.task_plugin_key === key || Array.isArray(settings.task_extend_plugin_keys) && settings.task_extend_plugin_keys.includes(key); }
 /** @returns 与Go相同绑定选项字段，仅列实际可执行版本。 */
 async bindOptions(snapshot?:Record<string,string>,client?:SqlTransaction) {
  // 绑定选项来自真正服务层；管理列表仍展示active override和factory_meta两层。
  const rows=(await (client??this.database).query('SELECT * FROM task_plugins WHERE active ORDER BY key')).rows;const options=snapshot??await this.options(client);
  const keys = [...new Set([...this.factories.keys(), ...rows.map((row) => String(row.key))])];
  const plugins = keys.map((key) => this.select(key, rows.find((row) => row.key === key), options)).filter((plugin): plugin is PluginVersion => Boolean(plugin && this.executable(plugin, options)));
  return plugins.map((plugin) => { const meta = plugin.meta; const parts = this.availableParts(plugin, options); return { key: meta.key, name: meta.name, ...(meta.name_i18n ? { name_i18n: meta.name_i18n } : {}), description: meta.description ?? null, icon: meta.icon ?? '', hasIcon: Boolean(plugin.icon), baseUrl: meta.baseUrl ?? '', sortPriority: meta.sortPriority, website: meta.website ?? '', models: meta.models, channelTypes: meta.channelTypes, upstreams: meta.upstreams ?? null, usageSchema: meta.usageSchema ?? null, usageProfiles: meta.usageProfiles ?? null, configSchema: meta.configSchema ?? null, task: parts.task, provider: parts.provider, transform: parts.transform, transform_hooks: parts.transform_hooks, samples: meta.samples ?? [], optional: meta.optional ?? false, scope: meta.scope ?? null, login: false, refresh: false, channelConfig: meta.channelConfig ?? null, keyHint: null, checkKey: false, balance: false, relayPaths: [], relayRoutes: [], responsesWebsocket: false }; }).sort((a, b) => Number(b.sortPriority) - Number(a.sortPriority) || String(a.key).localeCompare(String(b.key)));
 }

 /** @returns 本进程真实编译状态，数据库revision由源码hash集合派生。 */
 async runtime() { const rows = await this.list(); const revision = sourceHash(JSON.stringify(rows.map((row) => [row.meta.key, row.source_hash, row.enabled, row.runtime_status]))); if (revision !== this.currentRevision) { this.currentRevision = revision; this.generation++; this.publishedAt = new Date().toISOString(); } const errors = Object.fromEntries(rows.filter((row) => row.runtime_error).map((row) => [String(row.meta.key), row.runtime_error])); return { current_generation: this.generation, generation_published_at: this.publishedAt, database_revision: revision, last_rebuild: { status: Object.keys(errors).length ? 'partial' : 'success', attempted_at: this.publishedAt, generation: this.generation, database_revision: revision, plugin_error_count: Object.keys(errors).length }, plugin_errors: errors }; }
}
