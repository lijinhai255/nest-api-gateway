import {assertChannelStored,readChannelCollection} from '../channels/channel-write-integrity.js';
import {assertPluginStored,readPluginSnapshot,assertPluginSnapshot,pluginSnapshotRow,pluginReturning} from './plugin-write-integrity.js';
import {ChannelAuthorizationService} from '../channels/channel-authorization.service.js';
import type {AuthContext} from '../auth/auth.types.js';
import { BadGatewayException, BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { SqlTransaction } from '../../infrastructure/database/database.types.js';
import { GO_OPTIONS_LOCK, readGoOptions, writeGoOptions } from '../../infrastructure/settings/go-options.js';
import { object, string, type Input } from '../../common/input.js';
import { PluginRegistryService } from './plugin-registry.service.js';
import { metadata, pluginIcon, pluginKey, sourceHash } from './plugin.validation.js';
import { pluginLock, type PluginVersion } from './plugin.types.js';

/** marketplaceDefaults与Go内置来源相同；只返回目录声明，不伪造远端下载结果。 */
const marketplaceDefaults = [{ name: 'Official', index_url: 'https://www.newapi.ai/api/v1/plugins/index.json' }, { name: 'GitHub', index_url: 'https://raw.githubusercontent.com/QuantumNous/new-api-plugins/main/index.json' }, { name: 'Community', index_url: 'https://www.newapi.ai/api/v1/community/index.json' }];
/** 插件数据库管理，版本/设置更改遵循同一锁顺序且检查真实渠道与进行中任务。 */
@Injectable()
export class PluginsService {
 /** @param registry 真实编译器、工厂与唯一数据库入口。 */ constructor(readonly registry: PluginRegistryService,private readonly management:ChannelAuthorizationService) {}
 /** @param work 原子业务回调。 @returns 提交结果；失败整体回滚，设置锁先于插件锁。 */
 transaction<T>(work:(client:SqlTransaction)=>Promise<T>,identity:AuthContext):Promise<T>{return this.management.run(identity,[],({client})=>work(client),{go:'exclusive',plugin:true,root:true});}
 /** @param client 已持Go/policy/plugin/当前Root的同池交易。 @param values 本域固定设置白名单。 @returns 真实终态一致；抑制或改写让整笔回滚。 */
 async writeOptions(client:SqlTransaction,values:Record<string,string>):Promise<void>{await writeGoOptions(client,this.registry.secrets,values);await this.assertOptions(client,values);}
 /** @param client 同池当前交易。 @param values 先前写入计划。 @returns 后续版本/级联DML结束后仍真实一致。 */
 private async assertOptions(client:SqlTransaction,values:Record<string,string>):Promise<void>{const stored=await readGoOptions(client,this.registry.secrets);for(const[key,value]of Object.entries(values))if(stored[key]!==value)throw new Error('Plugin option was not applied');}
 /** @param row 数据库版本。 @returns Go公开record，排除icon、缓存meta/hook内部字段。 */
 record(row: Input): Input { return Object.fromEntries(['id', 'key', 'api_version', 'version', 'source', 'source_hash', 'enabled', 'active', 'created_at', 'remark'].map((key) => [key, ['id', 'created_at'].includes(key) ? Number(row[key]) : row[key]])); }
 /** @param plugin 实际选中版本。 @returns Go详情，只有root控制器可读取源码。 */
 detailOf(plugin: PluginVersion) { const meta = { ...plugin.meta }; delete meta.__members; return { ...(plugin.row ? { plugin: this.record(plugin.row) } : {}), meta, source: plugin.source, layer: plugin.layer, has_icon: Boolean(plugin.icon), skipped_routes: [], ...this.registry.parts(plugin) }; }
 /** @param key 路径插件键。 @param version 可选历史版本。 @returns Go详情。 */
 async detail(key: string, version?: string) { return this.detailOf(await this.registry.get(pluginKey(key), version)); }
 /** @param key 路径插件键。 @returns override版本，工厂无伪造record。 */
 async versions(key: string) { return (await this.registry.database.query('SELECT * FROM task_plugins WHERE key=$1 ORDER BY created_at DESC,id DESC', [pluginKey(key)])).rows.map((row) => this.record(row)); }
 /** @param options 已解密选项，缺省时读取当前值。 @returns 保存的真实来源列表或Go缺省列表。 */
 async sources(options?: Record<string, string>): Promise<{ name: string; index_url: string }[]> { const raw = (options ?? await this.registry.options()).TaskPluginMarketplaceSources; if (raw === undefined) return marketplaceDefaults; const rows: unknown = JSON.parse(raw); if (!Array.isArray(rows)) throw new Error('Invalid stored marketplace sources'); return rows.map((value) => { const row = object(value); return { name: string(row, 'name', undefined, 128), index_url: string(row, 'index_url', undefined, 2048) }; }); }
 /** @param raw 服务端将访问的市场URL。 @returns 精确主机允许且无凭证/片段的URL；不接受重定向绕过。 */
 marketURL(raw: string): URL { let url: URL; try { url = new URL(raw); } catch { throw new BadRequestException('Invalid marketplace URL'); } const hosts = (process.env.PLUGIN_MARKETPLACE_ALLOWED_HOSTS ?? 'www.newapi.ai,raw.githubusercontent.com').split(',').map((value) => value.trim().toLowerCase()); if (!['https:', ...(url.hostname === '127.0.0.1' && hosts.includes('127.0.0.1') ? ['http:'] : [])].includes(url.protocol) || url.username || url.password || url.hash || !hosts.includes(url.hostname.toLowerCase())) throw new BadRequestException('Marketplace host is not allowed'); return url; }
 /** @param input root提交的来源数组。 @returns 已持久化列表，不接收任意下载地址。 */
 async saveSources(input:unknown,identity:AuthContext) { if (!Array.isArray(input) || input.length > 20) throw new BadRequestException('Invalid marketplace sources'); const rows = input.map((value) => { const row = object(value); const name = string(row, 'name', undefined, 128).trim(); const url = this.marketURL(string(row, 'index_url', undefined, 2048)); return { name, index_url: url.href }; }); if (new Set(rows.map((row) => row.index_url)).size !== rows.length) throw new BadRequestException('Duplicate marketplace source'); await this.transaction((client) => this.writeOptions(client, { TaskPluginMarketplaceSources: JSON.stringify(rows) }),identity); return rows; }
 /** @param url 已获允许的市场索引。 @returns 有界真实JSON；失败不写库。 */
 private async fetchIndex(url: URL): Promise<Input> {
  try { const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(10000) }); if (!response.ok || !response.body) { await response.body?.cancel(); throw new Error('Unavailable'); } const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let bytes = 0; try { while (true) { const next = await reader.read(); if (next.done) break; bytes += next.value.length; if (bytes > 2 * 1024 * 1024) throw new Error('Index too large'); chunks.push(next.value); } } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); } return object(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { throw new BadGatewayException('Marketplace index could not be fetched or validated'); }
 }
 /**
  * 编译真实源码并校验摘要；同key/version内容变化拒绝，首版本自动active。
  * @param input root上传源码、可选启用/图标/市场来源。
  * @returns 实际持久化详情，未承诺尚未实现的厂商执行。
  */
 async upload(input:unknown,identity:AuthContext) {
  const body = object(input); const source = string(body, 'source', undefined, 8 * 1024 * 1024); const hash = sourceHash(source); const inspected = await this.registry.engine.inspect(source); const meta = metadata(inspected);
  if (body.enabled !== undefined && typeof body.enabled !== 'boolean') throw new BadRequestException('enabled must be boolean');
  if (body.sourceSha256 !== undefined && (typeof body.sourceSha256 !== 'string' || body.sourceSha256.toLowerCase() !== hash)) throw new BadRequestException('Plugin source sha256 mismatch');
  const indexURL = body.marketplaceIndexUrl === undefined ? '' : string(body, 'marketplaceIndexUrl', '', 2048).trim();
  if (indexURL) {
   if (!(await this.sources()).some((row) => row.index_url === indexURL)) throw new BadRequestException('Marketplace source is not configured');
   if (!body.sourceSha256) throw new BadRequestException('Marketplace installation requires an index SHA256');
   const index = await this.fetchIndex(this.marketURL(indexURL)); if (!Array.isArray(index.plugins)) throw new BadGatewayException('Invalid marketplace index');
   const entry = index.plugins.map(object).find((row) => row.key === meta.key); const item = Array.isArray(entry?.versions) ? entry.versions.map(object).find((row) => row.version === meta.version) : undefined;
   if (!item || typeof item.sha256 !== 'string' || item.sha256.toLowerCase() !== hash) throw new BadRequestException('Plugin bytes do not match the configured marketplace index');
   if (!marketplaceDefaults.slice(0, 2).some((row) => row.index_url === indexURL) && (this.registry.factories.has(String(meta.key)) || !String(meta.key).includes('_'))) throw new BadRequestException('Community plugins require an author-prefixed key and cannot override builtins');
  }
  const icon = pluginIcon(body.icon); const remark = string(body, 'remark', '', 65536); const enabled = body.enabled ?? true;
  const row = await this.transaction(async (client) => {
   if (indexURL && !(await this.sources(await readGoOptions(client, this.registry.secrets))).some((entry) => entry.index_url === indexURL)) throw new ConflictException('Marketplace sources changed; try again');
   const versions=await readPluginSnapshot(client,String(meta.key),true),existing=versions.find(row=>row.version===meta.version);
   const old=existing?(await client.query('SELECT * FROM task_plugins WHERE id=$1',[existing.id])).rows[0]:undefined;
   if(old&&old.source_hash!==hash)throw new ConflictException('Plugin key and version already exist with different source');
   if(old){
    const expected={...old,enabled,remark,icon:icon||old.icon},result=await client.query(`UPDATE task_plugins SET enabled=$2,remark=$3,icon=CASE WHEN $4='' THEN icon ELSE $4 END WHERE id=$1 RETURNING ${pluginReturning}`,[old.id,enabled,remark,icon]);
    if(result.rowCount!==1)throw new Error('Plugin write was not applied');assertPluginStored(expected,result.rows[0]);
    await assertPluginSnapshot(client,String(meta.key),versions.map(row=>Number(row.id)===Number(old.id)?pluginSnapshotRow(result.rows[0]!):row));return result.rows[0]!;
   }
   const active=!versions.some(row=>row.active===true),created=Math.floor(Date.now()/1000),encodedMeta=JSON.stringify({...meta,__members:inspected.members});
   const result=await client.query(`INSERT INTO task_plugins(key,api_version,version,source,source_hash,icon,enabled,active,created_at,remark,meta,hooks) VALUES($1,1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11) RETURNING ${pluginReturning}`,[meta.key,meta.version,source,hash,icon,enabled,active,created,remark,encodedMeta,inspected.hooks]);
   if(result.rowCount!==1||!result.rows[0])throw new Error('Plugin installation was not applied');
   const row=result.rows[0],expected={id:row.id,key:meta.key,api_version:1,version:meta.version,source,source_hash:hash,icon,enabled,active,created_at:created,remark,meta:JSON.parse(encodedMeta) as Input,hooks:inspected.hooks};assertPluginStored(expected,row);
   await assertPluginSnapshot(client,String(meta.key),[...versions,pluginSnapshotRow(row)]);return row;
  },identity); return this.detailOf(this.registry.fromRow(row));
 }
 /** @param key 插件键。 @param client 可选当前事务。 @returns Go实际引用；不把历史终态视作运行任务。 */
 async usage(key: string, client = this.registry.database as Pick<SqlTransaction, 'query'>) { const channels = (await client.query('SELECT id,name,type,payload FROM channels WHERE status=1 ORDER BY id')).rows.filter((row) => this.registry.bound(row, key)).map((row) => ({ id: Number(row.id), name: row.name, type: Number(row.type) })); const inFlight = Number((await client.query("SELECT count(*)::text AS count FROM task_history WHERE platform=$1 AND status NOT IN('SUCCESS','FAILURE')", [key])).rows[0]!.count); return { channels, in_flight_count: inFlight }; }
 /** @param key 插件键。 @param version 明确目标版本。 @returns 已激活，无伪造pricing_issues。 */
 async activate(key:string,version:string,identity:AuthContext){pluginKey(key);await this.transaction(async client=>{
   const rows=await readPluginSnapshot(client,key,true),target=rows.find(row=>row.version===version);if(!target)throw new NotFoundException('Plugin version not found');
   const off=await client.query('UPDATE task_plugins SET active=false WHERE key=$1 RETURNING id',[key]);if(off.rowCount!==rows.length)throw new Error('Plugin deactivation was not applied');
   const on=await client.query('UPDATE task_plugins SET active=true,enabled=true WHERE id=$1 RETURNING id',[target.id]);if(on.rowCount!==1)throw new Error('Plugin activation was not applied');
   await assertPluginSnapshot(client,key,rows.map(row=>({...row,active:row.id===target.id,...(row.id===target.id?{enabled:true}:{})})));
  },identity);return null;}

 /**
  * 开关所有可服务层；被引用时返回Go业务失败，不隐式忽略cascade/force。
  * @param key 插件键。 @param enabled 目标状态。 @param cascade 是否真实解除/停用渠道。 @param force 是否允许已有任务继续持有旧快照。
  * @returns Go成功data或引用冲突信封。
  */
 async status(key:string,enabled:unknown,cascade:boolean,force:boolean,identity:AuthContext){
  pluginKey(key);if(typeof enabled!=='boolean')throw new BadRequestException('enabled is required');
  return this.transaction(async client=>{
   const versions=await readPluginSnapshot(client,key,true),active=versions.filter(row=>row.active===true);if(!active.length&&!this.registry.factories.has(key))throw new NotFoundException('Plugin not found');
   const usage=await this.usage(key,client);if(!enabled&&(usage.channels.length&&!cascade||usage.in_flight_count&&!force))return{success:false,message:'task plugin is still in use',data:usage};
   let disabled=0,unbound=0;const plannedChannels:Input[]=[];
   if(!enabled&&cascade)for(const channel of usage.channels){
    const row=(await client.query('SELECT * FROM channels WHERE id=$1 FOR UPDATE',[channel.id])).rows[0];if(!row)throw new ConflictException('Plugin channel references changed');
    const payload=row.payload as Input,settings=(payload.setting??{})as Input;let expected:Input,result;
    if(channel.type===60){const next={...settings};if(next.task_plugin_key===key)next.task_plugin_key='';if(Array.isArray(next.task_extend_plugin_keys))next.task_extend_plugin_keys=next.task_extend_plugin_keys.filter(entry=>entry!==key);expected={...row,payload:{...payload,setting:next}};result=await client.query('UPDATE channels SET payload=$2::jsonb WHERE id=$1 RETURNING *',[channel.id,JSON.stringify(expected.payload)]);unbound++;}
    else{expected={...row,status:2};result=await client.query('UPDATE channels SET status=2 WHERE id=$1 RETURNING *',[channel.id]);disabled++;}
    if(result.rowCount!==1)throw new Error('Plugin channel change was not applied');assertChannelStored(expected,result.rows[0]);plannedChannels.push(expected);
   }
   const options=await readGoOptions(client,this.registry.secrets),keys:unknown=JSON.parse(options.TaskPluginDisabledFactoryKeys??'[]');if(!Array.isArray(keys))throw new Error('Invalid factory setting');
   let optionPlan:Record<string,string>|undefined;if(this.registry.factories.has(key)){optionPlan={TaskPluginDisabledFactoryKeys:JSON.stringify(enabled?keys.filter(entry=>entry!==key):[...new Set([...keys,key])])};await this.writeOptions(client,optionPlan);}
   const result=await client.query('UPDATE task_plugins SET enabled=$2 WHERE key=$1 AND active RETURNING id',[key,enabled]);if(result.rowCount!==active.length)throw new Error('Plugin status change was not applied');
   await assertPluginSnapshot(client,key,versions.map(row=>row.active?{...row,enabled}:row));
   if(optionPlan)await this.assertOptions(client,optionPlan);await readChannelCollection(client,plannedChannels);
   return{success:true,message:'',data:{plugin_enabled:enabled,disabled_channels:disabled,unbound_channels:unbound}};
  },identity);
 }

 /** @param key 插件键。 @param version override版本。 @param force 明确允许移除仍引用版本。 @returns Go业务信封；工厂不可删除。 */
 async remove(key:string,version:string,force:boolean,identity:AuthContext){
  pluginKey(key);return this.transaction(async client=>{
   const versions=await readPluginSnapshot(client,key,true),row=versions.find(entry=>entry.version===version);if(!row)throw new NotFoundException('Override version not found; factory plugins cannot be deleted');
   if(row.active&&!this.registry.factories.has(key)&&!force){const usage=await this.usage(key,client);if(usage.channels.length||usage.in_flight_count)return{success:false,message:'task plugin is still in use',data:usage};}
   const deleted=await client.query('DELETE FROM task_plugins WHERE id=$1 RETURNING id',[row.id]);if(deleted.rowCount!==1)throw new Error('Plugin deletion was not applied');
   const remaining=versions.filter(entry=>entry.id!==row.id),fallback=row.active?[...remaining].sort((a,b)=>Number(b.created_at)-Number(a.created_at)||Number(b.id)-Number(a.id))[0]:undefined;
   if(fallback){const restored=await client.query('UPDATE task_plugins SET active=true WHERE id=$1 RETURNING id',[fallback.id]);if(restored.rowCount!==1)throw new Error('Plugin fallback was not applied');}
   await assertPluginSnapshot(client,key,remaining.map(entry=>entry.id===fallback?.id?{...entry,active:true}:entry));
   return{success:true,message:'',data:null};
  },identity);
 }

 /** @param key 插件键。 @param input Go hook/member/args表单。 @returns 实际隔离执行结果，不联网或修改额度。 */
 async dryrun(key: string, input: unknown) { const body = object(input); const plugin = await this.registry.get(pluginKey(key)); const hook = string(body, 'hook', undefined, 128); const member = body.member === undefined ? undefined : string(body, 'member', undefined, 128); if (!Array.isArray(body.args) || body.args.length > 20 || (member ? !plugin.members[hook]?.includes(member) : !plugin.hooks.includes(hook))) throw new BadRequestException('Unknown plugin hook or arguments'); return this.registry.engine.execute(plugin.source, { hook, ...(member ? { member } : {}), args: body.args as unknown[] }); }
}
