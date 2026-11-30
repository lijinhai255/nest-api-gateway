import { BadRequestException, ConflictException, Injectable, NotFoundException, ServiceUnavailableException, type OnModuleInit } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import type { SqlTransaction } from '../../infrastructure/database/database.types.js';
import { DatabaseService } from '../../infrastructure/database/database.service.js';
import { SecretsService } from '../../common/secrets.service.js';
import { integer, object, type Input } from '../../common/input.js';
import { GO_OPTIONS_LOCK, readGoOptions } from '../../infrastructure/settings/go-options.js';
import { ChannelService } from '../channels/channel.service.js';
import { chooseChannel } from '../channels/channel-selection.js';
import { BillingService } from '../billing/billing.service.js';
import { PricingService } from '../pricing/pricing.service.js';
import type { TaskTerminalEvidence, TaskUsageFacts } from '../pricing/task-pricing.types.js';
import { PluginRegistryService } from '../plugins/plugin-registry.service.js';
import type { PluginVersion } from '../plugins/plugin.types.js';
import { TaskHttpService, TaskRequestFailure } from './task-http.service.js';
import type { ObservedResponse, PinnedTaskPayload, TaskChannel, TaskClaim, TaskIdentity, TaskSubmission } from './task-runtime.types.js';

/** seed3dModel是当前完整JSON/固定requests计费/ZIP任务的原始Go模型。 */
const seed3dModel = 'doubao-seed3d-2-0-260328';
/** jobColumns只用于内部SELECT，所有私密JSON整体加密，不通过公共DTO透传。 */
const jobColumns = 'j.*';
/** @param value 已完成JSON校验的对象。 @returns 按固定UTF16 code-unit键序列的幂等文本，不依赖部署语言或ICU版本。 */
function canonical(value: unknown): string { if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`; if (value && typeof value === 'object') return `{${Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`; return JSON.stringify(value); }
/** @param text 只在服务端使用的来源。 @returns 不含秘密明文的SHA256。 */
function hash(text: string): string { return createHash('sha256').update(text).digest('hex'); }

/** 新任务durable queue；提交POST最多一次，所有资金/历史终态与job状态共享事务。 */
@Injectable()
export class TaskJobsService implements OnModuleInit {
 /** owner是本进程租约归属，绝不用其替代lease_token fencing。 */ private readonly owner = `nest-worker-${process.pid}-${randomUUID()}`;
 /** @param database 唯一TypeORM池。 @param secrets 整体快照加密。 @param registry 已固定源码。 @param pricing 真实任务报价。 @param billing 唯一额度入口。 @param http 单次受限出站。 @param channels 明确收到上游HTTP后使用的全局渠道禁用策略。 */
 constructor(readonly database: DatabaseService, readonly secrets: SecretsService, readonly registry: PluginRegistryService, private readonly pricing: PricingService, private readonly billing: BillingService, private readonly http: TaskHttpService, private readonly channels: ChannelService) {}
 /** @returns 注册当前真实完整任务宿主，不建立反向DI依赖。 */
 onModuleInit(): void { this.registry.registerTaskHost((plugin) => this.supports(plugin)); }
 /** @param plugin 已编译插件。 @returns 当前是否有真实JSON/计费/查询/结果宿主；不注册未实现协议。 */
 supports(plugin: PluginVersion): boolean { return plugin.key === 'seed3d' && plugin.meta.fetchMode === 'per_task' && Array.isArray(plugin.meta.models) && plugin.meta.models.length === 1 && plugin.meta.models[0] === seed3dModel && ['buildSubmitRequest', 'parseSubmitResponse', 'buildQueryRequest', 'parseTaskResult', 'extractUsage'].every((hook) => plugin.hooks.includes(hook)); }
 /** @param input 外部或宿主UUID。 @returns 规范幂等UUID。 */
 requestId(input?: string): string { const value = input ?? randomUUID(); if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu.test(value)) throw new BadRequestException('Idempotency key must be a UUID'); return value.toLowerCase(); }
 /** @param plugin 实际服务版本。 @param body 输入JSON。 @returns 原始native decoder的已校验model/action/requestBody。 */
 async decode(plugin: PluginVersion, body: Input): Promise<{ model: string; action: string; body: Input }> { if (!this.supports(plugin) || !plugin.members.native?.includes('createTask')) throw new BadRequestException('Task plugin protocol is not executable'); const decoded = object(await this.registry.engine.execute(plugin.source, { hook: 'native', member: 'createTask', args: [{ body: { kind: 'json', value: body }, path: '/seed3d/v1/tasks', method: 'POST', params: {} }] })); if (decoded.kind !== 'submit' || decoded.model !== seed3dModel || typeof decoded.action !== 'string') throw new BadRequestException('Invalid task decode result'); return { model: decoded.model, action: decoded.action, body: object(decoded.requestBody) }; }
 /** @param model 规范对外模型。 @param group 已授权组。 @param plugin 固定平台。 @returns 已选择的同组/同厂商渠道，凭证只进入加密快照。 */
 private async channel(model: string, group: string, plugin: PluginVersion): Promise<TaskChannel> {
  const types = (plugin.meta.channelTypes as number[] | null ?? []).filter((type) => [1, 24, 26, 45].includes(type));
  const rows = (await this.database.query('SELECT * FROM channels WHERE status=1 AND $1=ANY(models) AND $2=ANY(group_names) AND type=ANY($3::integer[]) ORDER BY id', [model, group, types])).rows;
  const selected = chooseChannel(rows); const payload = object(selected.payload); for (const field of ['param_override', 'header_override', 'status_code_mapping']) if (Object.keys(object(payload[field] ?? {})).length) throw new BadRequestException('This task host cannot apply channel override rules');
  const mapping = object(payload.model_mapping ?? {}); const upstreamModel = mapping[model] === undefined ? model : mapping[model]; if (typeof upstreamModel !== 'string' || upstreamModel !== seed3dModel) throw new BadRequestException('Task model mapping is not declared by the selected plugin');
  const baseUrl = String(selected.base_url || plugin.meta.baseUrl || (selected.type === 45 ? 'https://ark.cn-beijing.volces.com' : '')); if (!baseUrl) throw new BadRequestException('Task channel requires a base URL');
  return { id: Number(selected.id), type: Number(selected.type), baseUrl: baseUrl.replace(/\/+$/u, ''), key: this.secrets.decrypt(String(selected.key_ciphertext)), upstreamModel };
 }
 /** @param payload 已解密固定快照。 @param taskId 可选固定原上游ID。 @returns 不把ownership/ledger/配置泄露给插件的任务ctx。 */
 private context(payload: PinnedTaskPayload, taskId?: string): Input { return { model: payload.submission.model, upstreamModel: payload.channel.upstreamModel, action: payload.submission.action, requestBody: payload.submission.body, baseUrl: payload.channel.baseUrl, apiKey: payload.channel.key, upstream: { kind: 'vendor' }, ...(taskId ? { taskId } : {}) }; }
 /** @param descriptor 真实构造结果。 @param payload 固定3D上下文。 @param taskId 查询时的原厂商ID。 @returns 同origin且精确绑定已报价操作/模型的JSON请求。 */
 private request(descriptor: unknown, payload: PinnedTaskPayload, taskId?: string) { const request = this.http.validate(descriptor, payload.channel, taskId !== undefined); const expected = payload.channel.baseUrl + '/api/v3/contents/generations/tasks' + (taskId === undefined ? '' : '/' + encodeURIComponent(taskId)); if (request.url.href !== new URL(expected).href || taskId === undefined && object(JSON.parse(request.body ?? '{}')).model !== payload.channel.upstreamModel) throw new TaskRequestFailure(false); return request; }
 /** @param claim 固定job。 @returns 校验过来源hash/JSON的加密上下文。 */
 private payload(claim: TaskClaim): PinnedTaskPayload { const value = JSON.parse(this.secrets.decrypt(claim.payload_ciphertext)) as PinnedTaskPayload; if (hash(value.plugin.source) !== claim.source_hash || value.plugin.source_hash !== claim.source_hash || value.price.kind !== 'task') throw new Error('Invalid pinned task context'); return value; }
 /**
  * 在唯一事务内预留并插入history/job；幂等重试优先返回已有job而不重新报价。
  * @param input 经原始decoder校验的JSON及固定请求UUID。
  * @param identity 当前API Key认证身份，不能来自body。
  * @returns 创建或已有任务，尚不代表上游已接受。
  */
 async enqueue(input: TaskSubmission, identity: TaskIdentity): Promise<Input> {
  input.requestId = this.requestId(input.requestId); if (Buffer.byteLength(JSON.stringify(input.body)) > 2 * 1024 * 1024) throw new BadRequestException('Task request exceeds limit');
  const submissionHash = hash(canonical({ userId: identity.userId, keyId: identity.keyId ?? null, group: identity.group, pluginKey: input.pluginKey, model: input.model, action: input.action, body: input.body }));
  const existing = (await this.database.query('SELECT j.*,t.* FROM plugin_jobs j JOIN task_history t ON t.id=j.task_history_id WHERE j.request_id=$1', [input.requestId])).rows[0]; if (existing) { if (existing.submission_hash !== submissionHash) throw new ConflictException('Idempotency key is already used by a different task'); return existing; }
  const options = await this.registry.options(); if ((options.TaskPluginEnabled ?? 'true') !== 'true') throw new ServiceUnavailableException('Task plugins are disabled'); const plugin = await this.registry.effective(input.pluginKey, options); if (!plugin || !this.supports(plugin)) throw new BadRequestException('Task plugin is not executable');
  const channel = await this.channel(input.model, identity.group, plugin);
  // Seed3D一次提交严格生成一份任务；requests=1是宿主可证明事实，绝不把诊断宽高乘入按次价。
  const candidate = object(await this.registry.engine.execute(plugin.source, { hook: 'extractUsage', args: [{ model: input.model, upstreamModel: channel.upstreamModel, requestBody: input.body, action: input.action, usagePurpose: 'submit' }] })); if (candidate.requests !== 1 || Object.keys(candidate).some((key) => key !== 'requests')) throw new BadRequestException('Task usage cannot be bounded by this host');
  const quote = await this.pricing.quoteTask({ model: input.model, mappedModel: channel.upstreamModel, group: identity.group, userGroup: identity.userGroup, pluginKey: plugin.key, pluginVersion: plugin.version, sourceHash: plugin.source_hash, facts: candidate, bounds: { requests: { min: 1, max: 1 } } });
  const payload: PinnedTaskPayload = { plugin, identity, submission: input, channel, price: quote.snapshot, facts: quote.snapshot.task.submissionFacts };
  // build/URL校验在预留前执行，不支持的宿主能力绝不触发收费或网络。
  const descriptor = await this.registry.engine.execute(plugin.source, { hook: 'buildSubmitRequest', args: [this.context(payload)] }); this.request(descriptor, payload);
  return this.database.transaction(async (client) => {
   await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,739201018))', [input.requestId]); const old = (await client.query('SELECT j.*,t.* FROM plugin_jobs j JOIN task_history t ON t.id=j.task_history_id WHERE j.request_id=$1 FOR UPDATE OF j', [input.requestId])).rows[0]; if (old) { if (old.submission_hash !== submissionHash) throw new ConflictException('Idempotency key is already used by a different task'); return old; }
   await this.billing.reserveTask({ requestId: input.requestId, userId: identity.userId, ...(identity.keyId ? { keyId: identity.keyId } : {}), channelId: channel.id, model: input.model, amount: quote.amount, priceSnapshot: quote.snapshot, groupName: identity.group, logIdentity: identity.logIdentity }, client);
   const now = Math.floor(Date.now() / 1000); const publicId = `task_${randomUUID().replaceAll('-', '')}`;
   const privateData = { key: channel.key, execution: { request_id: input.requestId, request_path: input.path, task_plugin: { key: plugin.key, name: plugin.meta.name, version: plugin.version, author: plugin.meta.author, api_version: 1, generation: 1 } }, node_name: process.env.NODE_ID ?? 'nest-single-node' };
   const task = (await client.query("INSERT INTO task_history(created_at,updated_at,task_id,platform,user_id,group_name,channel_id,quota,action,status,submit_time,progress,properties,private_data_ciphertext,is_historical) VALUES($1,$1,$2,$3,$4,$5,$6,$7,$8,'QUEUED',$1,'0%',$9::jsonb,$10,false) RETURNING *", [now, publicId, plugin.key, identity.userId, identity.group, channel.id, quote.amount, input.action, JSON.stringify({ input: '' }), this.secrets.encrypt(JSON.stringify(privateData))])).rows[0]!;
   await client.query("INSERT INTO plugin_jobs(request_id,task_history_id,plugin_key,plugin_version,source_hash,submission_hash,payload_ciphertext,state) VALUES($1,$2,$3,$4,$5,$6,$7,'queued')", [input.requestId, task.id, plugin.key, plugin.version, plugin.source_hash, submissionHash, this.secrets.encrypt(JSON.stringify(payload))]);
   return { ...task, request_id: input.requestId, state: 'queued' };
  });
 }
 /** @param taskId 原公开任务ID。 @param userId 当前API用户。 @param admin true仅管理会话可跨用户。 @returns 真实历史，调用方不得直接返回私密列。 */
 async task(taskId: string, userId: number, admin = false): Promise<Input> { if (!taskId || taskId.length > 191) throw new NotFoundException('Task not found'); const rows = (await this.database.query(`SELECT * FROM task_history WHERE task_id=$1 ${admin ? '' : 'AND user_id=$2'} ORDER BY id LIMIT 2`, admin ? [taskId] : [taskId, userId])).rows; if (rows.length !== 1) throw new NotFoundException('Task not found'); return rows[0]!; }
 /** @param row 已经过本人/admin权限检查的历史。 @returns 新任务的固定加密上下文；历史记录没有新job时undefined。 */
 async pinned(row: Input): Promise<PinnedTaskPayload | undefined> { const job = (await this.database.query('SELECT * FROM plugin_jobs WHERE task_history_id=$1', [row.id])).rows[0]; return job ? this.payload(job as TaskClaim) : undefined; }
 /** @param row 已授权任务。 @param member 原始native presenter函数。 @returns 真实固定源码呈现结果，未知/历史缺少源码时明确失败。 */
 async native(row: Input, member: string): Promise<unknown> { const payload = await this.pinned(row); if (!payload || !payload.plugin.members.native?.includes(member)) throw new BadRequestException('Pinned native task renderer is unavailable'); return this.registry.engine.execute(payload.plugin.source, { hook: 'native', member, args: [{ path: payload.submission.path, method: 'GET', params: { task_id: row.task_id } }, this.pluginView(row)] }); }
 /** @param row 内部任务行。 @returns Go通用GET/v1/tasks只读形状，不含原始data或私密ID。 */
 view(row: Input): Input { return { task_id: row.task_id, platform: row.platform, status: row.status, progress: row.progress, fail_reason: row.fail_reason, created_at: Number(row.created_at || row.submit_time), finished_at: Number(row.finish_time) }; }
 /** @param row 内部任务行。 @returns 插件Go TaskView，始终排除用户/渠道/额度/私密ID。 */
 pluginView(row: Input): Input { return { created_at: Number(row.created_at), data: row.data ?? {}, fail_reason: row.fail_reason, finished_at: Number(row.finish_time), platform: row.platform, progress: row.progress, status: row.status, task_id: row.task_id, updated_at: Number(row.updated_at) }; }
 /** @param client 当前事务。 @param claim 租约。 @returns 仍属于本worker且未终结的行，否则undefined。 */
 private async locked(client: SqlTransaction, claim: TaskClaim): Promise<Input | undefined> { return (await client.query("SELECT * FROM plugin_jobs WHERE request_id=$1 AND lease_token=$2 AND state IN('submitting','polling','pending') FOR UPDATE", [claim.request_id, claim.lease_token])).rows[0]; }
 /**
  * 插件构造和URL校验后，在短事务中决定本次POST是否仍可发出；锁不跨网络。
  * @param claim 原worker租约，不能用owner或最新租约代替原fencing token。
  * @param payload 原加密提交快照，只读取其资金归属与渠道ID。
  * @returns true表示该有界单次提交先于删除获得准入；false不出站，由原租约尝试安全终结。
  * @throws 数据库/设置损坏交未分派失败路径，不自动重发或伪造上游终态。
  */
 private async admitSubmission(claim:TaskClaim,payload:PinnedTaskPayload):Promise<boolean>{
  return this.database.transaction(async client=>{
   // 顺序GO→job→user→Key与现终结job→ledger→user→Key兼容；生命周期不得反向取job。
   await client.query('SELECT pg_advisory_xact_lock_shared($1)',[GO_OPTIONS_LOCK]);
   // current只承认仍有效的原submitting租约；已恢复UNKNOWN/过期/新fence均不能POST。
   const current=(await client.query("SELECT request_id FROM plugin_jobs WHERE request_id=$1 AND lease_token=$2 AND state='submitting' AND lease_until>clock_timestamp() AND deadline_at>clock_timestamp() FOR UPDATE",[claim.request_id,claim.lease_token])).rows[0];
   if(!current)return false;
   // owner/Key锁把准入与删除排成先后；只读金融空壳不能重新获得活身份。
   const owner=(await client.query('SELECT status,deleted_at FROM users WHERE id=$1 FOR UPDATE',[payload.identity.userId])).rows[0];
   if(!owner||owner.status!==1||owner.deleted_at)return false;
   if(payload.identity.keyId){
    const key=(await client.query('SELECT status,deleted_at,expired_time FROM api_keys WHERE id=$1 AND user_id=$2 FOR UPDATE',[payload.identity.keyId,payload.identity.userId])).rows[0];
    if(!key||key.status!==1||key.deleted_at||Number(key.expired_time)!==-1&&Number(key.expired_time)<=Date.now()/1000)return false;
   }
   // options/channel是准入时当前业务开关，不把构造前的旧读当作最终检查。
   const options=await this.registry.options(client),channel=(await client.query('SELECT status FROM channels WHERE id=$1',[payload.channel.id])).rows[0];
   if((options.TaskPluginEnabled??'true')!=='true'||channel?.status!==1)return false;
   // admitted在所有可能等待的锁/读取后按DB实时时钟末核；不能沿用等待user前的WHERE时钟。
   const admitted=await client.query("SELECT 1 FROM plugin_jobs WHERE request_id=$1 AND lease_token=$2 AND state='submitting' AND lease_until>clock_timestamp() AND deadline_at>clock_timestamp() AND($3::bigint IS NULL OR EXISTS(SELECT 1 FROM api_keys WHERE id=$3 AND user_id=$4 AND status=1 AND deleted_at IS NULL AND(expired_time=-1 OR expired_time>extract(epoch FROM clock_timestamp()))))",[claim.request_id,claim.lease_token,payload.identity.keyId??null,payload.identity.userId]);
   return admitted.rowCount===1;
  });
 }
 /** @param requestId 可选指定job。 @returns 已被本worker独占的任务；没有就绪job为undefined。 */
 private async claim(requestId?: string): Promise<TaskClaim | undefined> {
  return this.database.transaction(async (client) => {
   // params只绑定可选UUID；就绪/历史/租约筛选均为固定SQL，不能让客户端选择状态。
   const params: unknown[] = []; if (requestId) params.push(requestId);
   const row = (await client.query(`SELECT ${jobColumns} FROM plugin_jobs j JOIN task_history t ON t.id=j.task_history_id WHERE NOT t.is_historical AND j.state IN('queued','polling','pending') AND (j.state<>'pending' OR j.upstream_task_id_ciphertext IS NOT NULL) AND j.next_run_at<=now() AND (j.lease_until IS NULL OR j.lease_until<now()) ${requestId ? 'AND j.request_id=$1' : ''} ORDER BY j.next_run_at,j.created_at LIMIT 1 FOR UPDATE OF j SKIP LOCKED`, params)).rows[0]; if (!row) return undefined;
   // token是本次唯一fencing；只有领取事务提交后才可进入出站，旧worker不能凭owner覆盖新租约。
   const token = randomUUID(); return (await client.query("UPDATE plugin_jobs SET state=CASE WHEN state='queued' THEN 'submitting' ELSE state END,submit_started_at=CASE WHEN state='queued' THEN now() ELSE submit_started_at END,lease_owner=$2,lease_token=$3,lease_until=now()+interval '60 seconds',attempts=attempts+1,poll_attempts=poll_attempts+CASE WHEN state='queued' THEN 0 ELSE 1 END,updated_at=now() WHERE request_id=$1 RETURNING *", [row.request_id, this.owner, token])).rows[0] as TaskClaim;
  });
 }
 /** @param claim 当前租约。 @param code 不含供应商原文的错误分类。 @param retry true仅只读poll可重试；false保留预算等待对账。 @returns 状态更新完成。 */
 private async uncertain(claim: TaskClaim, code: string, retry: boolean): Promise<void> {
  await this.database.transaction(async (client) => { const row = await this.locked(client, claim); if (!row) return;
   if (retry && Number(row.poll_attempts) < Number(row.max_poll_attempts) && new Date(row.deadline_at as string).getTime() > Date.now()) { await client.query("UPDATE plugin_jobs SET lease_owner=NULL,lease_token=NULL,lease_until=NULL,next_run_at=now()+interval '10 seconds',last_error_code=$2,updated_at=now() WHERE request_id=$1", [claim.request_id, code]); return; }
   await this.billing.finalizeTask(claim.request_id, 'uncertain', undefined, 0, client); await client.query("UPDATE plugin_jobs SET state='pending',lease_owner=NULL,lease_token=NULL,lease_until=NULL,next_run_at=NULL,last_error_code=$2,updated_at=now() WHERE request_id=$1", [claim.request_id, code]); await client.query("UPDATE task_history SET status='UNKNOWN',fail_reason='Task result or charge requires provider reconciliation',updated_at=$2 WHERE id=$1", [row.task_history_id, Math.floor(Date.now() / 1000)]);
  });
 }
 /** @param requestId 指定即将过期的提交可选。 @returns 恢复数量；提交从不重试POST，已知ID可后台GET对账。 */
 async recoverExpired(requestId?: string): Promise<number> {
  return this.database.transaction(async (client) => { const rows = (await client.query(`SELECT * FROM plugin_jobs WHERE state='submitting' AND lease_until<now() ${requestId ? 'AND request_id=$1' : ''} ORDER BY lease_until LIMIT 20 FOR UPDATE SKIP LOCKED`, requestId ? [requestId] : [])).rows; for (const row of rows) { await this.billing.finalizeTask(String(row.request_id), 'uncertain', undefined, 0, client); await client.query("UPDATE plugin_jobs SET state='pending',lease_owner=NULL,lease_token=NULL,lease_until=NULL,next_run_at=CASE WHEN upstream_task_id_ciphertext IS NULL THEN NULL ELSE now() END,last_error_code='submission_lease_expired',updated_at=now() WHERE request_id=$1", [row.request_id]); await client.query("UPDATE task_history SET status='UNKNOWN',fail_reason='Submission result requires provider reconciliation',updated_at=$2 WHERE id=$1", [row.task_history_id, Math.floor(Date.now() / 1000)]); } return rows.length; });
 }
 /** @param claim 当前提交租约。 @param payload 固定上下文。 @param parsed 源码确认接受的ID和taskData。 @returns 接受记录是否写入；晚到结果只允许补齐pending映射，绝不重扣或重发。 */
 private async accepted(claim: TaskClaim, payload: PinnedTaskPayload, parsed: Input): Promise<void> {
  await this.database.transaction(async (client) => { const row = (await client.query('SELECT * FROM plugin_jobs WHERE request_id=$1 FOR UPDATE', [claim.request_id])).rows[0]; if (!row || !['submitting', 'pending'].includes(String(row.state))) return;
   const taskId = String(parsed.taskId); if (row.upstream_task_id_ciphertext && this.secrets.decrypt(String(row.upstream_task_id_ciphertext)) !== taskId) throw new ConflictException('Provider task identity changed');
   // current要求原提交租约仍有效；否则仅允许首次迟到ID补齐UNKNOWN，绝不重扣或改变已有ID。
   const current = row.lease_token === claim.lease_token && row.state === 'submitting'; if (!current && (row.state !== 'pending' || row.upstream_task_id_ciphertext)) return;
   const task = (await client.query('SELECT private_data_ciphertext FROM task_history WHERE id=$1 FOR UPDATE', [row.task_history_id])).rows[0]!; const data = JSON.parse(this.secrets.decrypt(String(task.private_data_ciphertext))) as Input; data.upstream_task_id = taskId;
   await client.query("UPDATE plugin_jobs SET state=CASE WHEN state='pending' THEN state ELSE 'polling' END,upstream_task_id_ciphertext=$2,accepted_at=now(),lease_owner=NULL,lease_token=NULL,lease_until=NULL,next_run_at=now(),last_error_code='',updated_at=now() WHERE request_id=$1", [claim.request_id, this.secrets.encrypt(taskId)]);
   await client.query("UPDATE task_history SET status=$2,data=$3::jsonb,private_data_ciphertext=$4,updated_at=$5 WHERE id=$1", [row.task_history_id, current ? 'SUBMITTED' : 'UNKNOWN', JSON.stringify(parsed.taskData ?? {}), this.secrets.encrypt(JSON.stringify(data)), Math.floor(Date.now() / 1000)]);
  });
 }
 /** @param claim 当前租约。 @param payload 固定上下文。 @param outcome 可靠终态。 @param facts 校验前候选事实。 @param response 完整查询响应，pending对账必需。 @returns 账本/任务同事务终结。 */
 private async terminal(claim: TaskClaim, payload: PinnedTaskPayload, outcome: 'success' | 'failure', facts: Record<string, unknown> | undefined, response?: ObservedResponse): Promise<void> {
  await this.database.transaction(async (client) => { const row = await this.locked(client, claim); if (!row) return; const elapsed = Math.max(0, Date.now() - new Date(row.submit_started_at as string).getTime());
   // pending已保留预算并创建原日志，必须用真实provider-terminal证据对账；reserved则正常首次终结。
   const pending = (await client.query('SELECT state FROM billing_ledger WHERE request_id=$1', [claim.request_id])).rows[0]?.state === 'pending'; let financial: { state: string; quota: number };
   if (pending) { if (!response || response.status < 200 || response.status >= 300 || !row.upstream_task_id_ciphertext) return; const evidence: TaskTerminalEvidence = { kind: 'provider-terminal', pluginKey: payload.plugin.key, pluginVersion: payload.plugin.version, sourceHash: payload.plugin.source_hash, providerTaskIdHash: hash(this.secrets.decrypt(String(row.upstream_task_id_ciphertext))), responseHash: response.responseHash, terminalStatus: outcome === 'success' ? 'SUCCESS' : 'FAILURE', httpStatus: response.status, observedAt: Date.now() }; financial = await this.billing.reconcileTask(claim.request_id, outcome, facts, elapsed, evidence, client); }
   else financial = await this.billing.finalizeTask(claim.request_id, outcome, facts, elapsed, client);
   const state = financial.state === 'pending' ? 'pending' : outcome === 'success' ? 'succeeded' : 'failed'; const now = Math.floor(Date.now() / 1000);
   await client.query("UPDATE plugin_jobs SET state=$2,lease_owner=NULL,lease_token=NULL,lease_until=NULL,next_run_at=CASE WHEN $2='pending' AND upstream_task_id_ciphertext IS NOT NULL THEN now()+interval '60 seconds' ELSE NULL END,finished_at=CASE WHEN $2='pending' THEN NULL ELSE now() END,last_error_code=CASE WHEN $2='pending' THEN 'charge_pending' ELSE '' END,updated_at=now() WHERE request_id=$1", [claim.request_id, state]);
   await client.query("UPDATE task_history SET status=$2,quota=$3,progress=$4,finish_time=$5,updated_at=$6,fail_reason=$7,data=COALESCE($8::jsonb,data) WHERE id=$1", [row.task_history_id, state === 'pending' ? 'UNKNOWN' : outcome === 'success' ? 'SUCCESS' : 'FAILURE', state === 'pending' ? payload.price.task.quotedQuota : financial.quota, state === 'succeeded' ? '100%' : state === 'pending' ? 'unknown' : '0%', state === 'pending' ? 0 : now, now, state === 'pending' ? 'Task charge requires provider reconciliation' : state === 'failed' ? response ? 'Task provider failed the task' : 'Task was rejected before provider acceptance' : '', response ? JSON.stringify(response.body) : null]);
  });
 }
 /**
  * 处理最多一个就绪job；领取与所有终态均受lease_token CAS保护。
  * @param requestId 可选指定请求；不接受客户端任意price/state。
  * @returns true表示本轮处理了job或恢复过期提交；false表示无就绪任务。
  */
 async processOne(requestId?: string): Promise<boolean> {
  const recovered = await this.recoverExpired(requestId); const claim = await this.claim(requestId); if (!claim) return recovered > 0;
  // payload来自AES-GCM固定快照；dispatched只在精确URL检查成功、进入单次出站前置为true。
  let payload: PinnedTaskPayload; let dispatched = false;
  try {
   payload = this.payload(claim); if (new Date(claim.deadline_at as string).getTime() <= Date.now()) { if (claim.state === 'submitting') await this.terminal(claim, payload, 'failure', undefined); else await this.uncertain(claim, 'poll_deadline', false); return true; } const taskId = claim.upstream_task_id_ciphertext ? this.secrets.decrypt(claim.upstream_task_id_ciphertext) : undefined;
   if (claim.state === 'submitting') {
    const liveOptions = await this.registry.options(); const liveChannel = (await this.database.query('SELECT status FROM channels WHERE id=$1', [payload.channel.id])).rows[0];
    const active = (await this.database.query('SELECT status,deleted_at FROM users WHERE id=$1', [payload.identity.userId])).rows[0]; const key = payload.identity.keyId ? (await this.database.query('SELECT status,deleted_at,expired_time FROM api_keys WHERE id=$1 AND user_id=$2', [payload.identity.keyId, payload.identity.userId])).rows[0] : undefined;
    if ((liveOptions.TaskPluginEnabled ?? 'true') !== 'true' || !liveChannel || liveChannel.status !== 1 || !active || active.status !== 1 || active.deleted_at || payload.identity.keyId && (!key || key.status !== 1 || key.deleted_at || Number(key.expired_time) !== -1 && Number(key.expired_time) <= Date.now() / 1000)) { await this.terminal(claim, payload, 'failure', undefined); return true; }
    const descriptor = await this.registry.engine.execute(payload.plugin.source, { hook: 'buildSubmitRequest', args: [this.context(payload)] }); const request = this.request(descriptor, payload);
    if(!await this.admitSubmission(claim,payload)){await this.terminal(claim,payload,'failure',undefined);return true;}
    dispatched = true; const response = await this.http.send(request, claim.request_id);
    if (response.status < 200 || response.status >= 300) { await this.channels.recordFailure(payload.channel.id, response.status); if (response.status >= 400 && response.status < 500) await this.terminal(claim, payload, 'failure', undefined); else await this.uncertain(claim, 'submit_http_unconfirmed', false); return true; }
    const parsed = object(await this.registry.engine.execute(payload.plugin.source, { hook: 'parseSubmitResponse', args: [this.context(payload), { statusCode: response.status, headers: response.headers, body: response.body }] })); if (typeof parsed.taskId !== 'string' || !parsed.taskId.trim() || parsed.taskId.length > 512) throw new TaskRequestFailure(true); await this.accepted(claim, payload, parsed); return true;
   }
   if (!taskId) { await this.uncertain(claim, 'provider_task_id_unknown', false); return true; }
   const descriptor = await this.registry.engine.execute(payload.plugin.source, { hook: 'buildQueryRequest', args: [this.context(payload, taskId)] }); const response = await this.http.send(this.request(descriptor, payload, taskId), claim.request_id); if (response.status < 200 || response.status >= 300) throw new TaskRequestFailure(true, response.status);
   const parsed = object(await this.registry.engine.execute(payload.plugin.source, { hook: 'parseTaskResult', args: [this.context(payload, taskId), response.body, { statusCode: response.status, headers: response.headers }] }));
   if (parsed.status === 'SUCCESS' || parsed.status === 'FAILURE') { let facts: Record<string, unknown> | undefined = payload.facts; if (parsed.status === 'SUCCESS' && payload.plugin.hooks.includes('extractUsageOnComplete')) facts = object(await this.registry.engine.execute(payload.plugin.source, { hook: 'extractUsageOnComplete', args: [{ taskId, model: payload.submission.model, data: response.body }, parsed, response.body] })); await this.terminal(claim, payload, parsed.status === 'SUCCESS' ? 'success' : 'failure', facts, response); return true; }
   if (!['QUEUED', 'SUBMITTED', 'IN_PROGRESS', 'NOT_START', 'UNKNOWN'].includes(String(parsed.status))) throw new Error('Invalid provider state');
   await this.database.transaction(async (client) => { const row = await this.locked(client, claim); if (!row) return; await client.query("UPDATE task_history SET status=$2,data=$3::jsonb,start_time=CASE WHEN start_time=0 AND $2='IN_PROGRESS' THEN $4 ELSE start_time END,updated_at=$4 WHERE id=$1", [row.task_history_id, row.state === 'pending' ? 'UNKNOWN' : parsed.status, JSON.stringify(response.body), Math.floor(Date.now() / 1000)]); await client.query("UPDATE plugin_jobs SET lease_owner=NULL,lease_token=NULL,lease_until=NULL,next_run_at=now()+interval '10 seconds',updated_at=now() WHERE request_id=$1", [claim.request_id]); });
   if (Number(claim.poll_attempts) >= claim.max_poll_attempts) await this.recoverPollingLimit(claim.request_id); return true;
  } catch (error) {
   // 已取得4xx响应为明确拒绝；其他提交在dispatched后只保留预算，不将网络异常解释成失败退款。
   if (claim.state === 'submitting' && error instanceof TaskRequestFailure && error.status && error.status >= 400 && error.status < 500) { const pinned = this.payload(claim); if ([401, 403].includes(error.status)) await this.channels.recordFailure(pinned.channel.id, error.status); await this.terminal(claim, pinned, 'failure', undefined); return true; }
   if (claim.state === 'submitting' && !dispatched && !(error instanceof TaskRequestFailure && error.dispatched)) { try { await this.terminal(claim, this.payload(claim), 'failure', undefined); } catch { await this.uncertain(claim, 'pre_dispatch_failure', false); } }
   else await this.uncertain(claim, claim.state === 'submitting' ? 'submission_unconfirmed' : 'poll_unconfirmed', claim.state !== 'submitting'); return true;
  }
 }
 /** @param requestId 已达轮询上限的job。 @returns 保留预算、停止自动GET，等待明确服务器对账请求。 */
 private async recoverPollingLimit(requestId: string): Promise<void> { await this.database.transaction(async (client) => { const row = (await client.query("SELECT * FROM plugin_jobs WHERE request_id=$1 AND state IN('polling','pending') AND lease_token IS NULL FOR UPDATE", [requestId])).rows[0]; if (!row) return; await this.billing.finalizeTask(requestId, 'uncertain', undefined, 0, client); await client.query("UPDATE plugin_jobs SET state='pending',next_run_at=NULL,last_error_code='poll_limit' WHERE request_id=$1", [requestId]); await client.query("UPDATE task_history SET status='UNKNOWN',fail_reason='Task polling requires provider reconciliation' WHERE id=$1", [row.task_history_id]); }); }
 /** @param requestId 可信后台明确要重新查询的已知任务。 @returns 下一次只读查询；无ID的提交不能重试。 */
 async reconcile(requestId: string): Promise<void> { const row = (await this.database.query("UPDATE plugin_jobs SET next_run_at=now(),deadline_at=GREATEST(deadline_at,now()+interval '1 minute') WHERE request_id=$1 AND state='pending' AND upstream_task_id_ciphertext IS NOT NULL RETURNING request_id", [this.requestId(requestId)])).rows[0]; if (!row) throw new ConflictException('Only an unknown task with a confirmed provider identity can be reconciled'); await this.processOne(requestId); }
 /** @param requestId 已认证调用方自己的job UUID。 @param userId 当前本人ID。 @returns queued取消真实退额；已发送任务不假称厂商已取消。 */
 async cancelQueued(requestId: string, userId: number): Promise<void> { await this.database.transaction(async (client) => { const row = (await client.query('SELECT j.* FROM plugin_jobs j JOIN task_history t ON t.id=j.task_history_id WHERE j.request_id=$1 AND t.user_id=$2 FOR UPDATE OF j', [this.requestId(requestId), userId])).rows[0]; if (!row) throw new NotFoundException('Task not found'); if (row.state === 'cancelled') return; if (row.state !== 'queued') throw new ConflictException('Provider cancellation is not confirmed; task cannot be refunded'); const financial = await this.billing.finalizeTask(requestId, 'failure', undefined, 0, client);
   // financial是同事务的真实退款结果；溢出不能被写成已经退额/取消，保留人工对账入口。
   if (financial.state === 'pending') { await client.query("UPDATE plugin_jobs SET state='pending',next_run_at=NULL,last_error_code='cancellation_refund_pending',updated_at=now() WHERE request_id=$1", [requestId]); await client.query("UPDATE task_history SET status='UNKNOWN',fail_reason='Cancellation refund requires reconciliation',updated_at=$2 WHERE id=$1", [row.task_history_id, Math.floor(Date.now() / 1000)]); return; }
   await client.query("UPDATE plugin_jobs SET state='cancelled',next_run_at=NULL,finished_at=now(),updated_at=now() WHERE request_id=$1", [requestId]); await client.query("UPDATE task_history SET status='FAILURE',quota=0,finish_time=$2,updated_at=$2,fail_reason='Task cancelled before submission' WHERE id=$1", [row.task_history_id, Math.floor(Date.now() / 1000)]); }); }
}
