import { BadGatewayException, BadRequestException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { GO_OPTIONS_LOCK, readGoOptions } from '../../infrastructure/settings/go-options.js';
import { parseStatusRanges } from '../settings/settings.validation.js';
import { performance } from 'node:perf_hooks';
import { channelConfigured, editableChannel, parseChannelInput, settingsSupported } from './channel.input.js';
import { validateParameterOverrides } from '../providers/provider.options.js';
import { chooseChannel } from './channel-selection.js';
import type { SqlTransaction } from '../../infrastructure/database/database.types.js';
import { DatabaseService } from '../../infrastructure/database/database.service.js';
import { ChannelEntity } from '../../infrastructure/database/entities/index.js';
import { SecretsService } from '../../common/secrets.service.js';
import { integer, object, pagination, string, unsupported, type Input } from '../../common/input.js';
import { ProviderService, validateBaseUrl, type ProviderChannel } from '../providers/provider.service.js';

/** channels 表记录，密文字段仅在服务内部使用。 */
type ChannelRow = Record<string, unknown> & {
  /** 参数 SQL 返回 BIGINT 文本，实体 Repository 返回已验证的安全整数。 */
  id: string | number;
  /** 已适配的Go厂商类型。 */
  type: number;
  /** 可服务的一个或多个Go分组。 */
  group_names: string[];
  /** 管理员显示名称，不参与上游鉴权。 */
  name: string;
  /** 1启用，2手动禁用，3上游鉴权失败自动禁用；路由只读取启用记录。 */
  status: number;
  /** 经过主机白名单校验的上游地址。 */
  base_url: string;
  /** AES-GCM 密文，不出现在普通管理接口响应。 */
  key_ciphertext: string;
  /** 对外模型名数组，用于匹配可服务模型。 */
  models: string[];
  /** 已验证的模型映射、备注等非凭证元数据。 */
  payload: Input;
};

/** 渠道管理与确定性路由；不管理用户权限、额度或模型价格。 */
@Injectable()
export class ChannelService {
  /**
   * 注入数据库、服务端加密和 OpenAI 协议适配器。
   * @param database 参数化数据库访问。
   * @param secrets 凭证加解密服务。
   * @param provider 无自动重试的上游 HTTP 适配器。
   */
  constructor(private readonly database: DatabaseService, private readonly secrets: SecretsService, private readonly provider: ProviderService) {}

  /**
   * 读取渠道内部记录，不对外返回密文字段。
   * @param channelId 已验证的渠道主键。
   * @returns 唯一渠道记录。
   * @throws NotFoundException ID 不存在时返回 404。
   */
  private async row(channelId: number): Promise<ChannelRow> {
    // row 通过实体 Repository 查询精确主键，仍只经业务白名单序列化输出。
    const row = await this.database.repository(ChannelEntity).findOneBy({ id: channelId });
    if (!row) throw new NotFoundException('Channel not found');
    return row;
  }

  /**
   * 输出 New API 前端需要的完整白名单结构，key 始终掩码。
   * @param row 内部数据库渠道行。
   * @returns 不含明文密钥或密文的管理端渠道数据。
   */
  private serialize(row: ChannelRow): Input {
    // payload 只包含 validate 明确挑选过的非凭证字段，仍逐字段输出以避免未来扩表泄密。
    const payload = row.payload;
    return {
      id: Number(row.id), type: Number(row.type), key: '********', name: row.name, status: row.status, base_url: row.base_url,
      models: row.models.join(','), group: row.group_names.join(','), priority: row.priority === null ? null : Number(row.priority), weight: Number(payload.weight ?? 0),
      created_time: Number(row.created_time), test_time: Number(row.test_time), response_time: Number(row.response_time),
      balance: Number(payload.balance ?? 0), balance_updated_time: Number(row.balance_updated_time), balance_detail: payload.balance_detail ?? null, used_quota: Number(payload.used_quota ?? 0),
      openai_organization: payload.openai_organization ?? '', test_model: payload.test_model ?? '', model_mapping: JSON.stringify(payload.model_mapping ?? {}),
      status_code_mapping: JSON.stringify(payload.status_code_mapping ?? {}), auto_ban: payload.auto_ban ?? 1, tag: payload.tag ?? '', remark: payload.remark ?? '',
      other: payload.other ?? '', other_info: payload.other_info ?? '', setting: JSON.stringify(payload.setting ?? {}), settings: JSON.stringify(payload.settings ?? {}), param_override: JSON.stringify(payload.param_override ?? {}), header_override: JSON.stringify(payload.header_override ?? {}), max_input_tokens: Number(payload.max_input_tokens ?? 0),
      channel_info: payload.channel_info ?? { is_multi_key: false, multi_key_size: 0, multi_key_polling_index: 0, multi_key_mode: 'random' },
    };
  }

  /**
   * 持Go配置锁后的当前实例引用检查，与Go渠道表单语义一致；不禁止以后删除实例。
   * @param client 同一创建/更新事务，调用方已先取GO_OPTIONS_LOCK。
   * @param setting 已完成同步类型/重复检查的渠道设置。
   * @returns 绑定在当前配置中存在；允许绑定disabled实例，运行时按Go跳过。
   */
  private async assertRequestBindings(client:SqlTransaction,setting:Input):Promise<void>{const ids=setting.request_plugins as string[]|null|undefined;if(!ids?.length)return;const options=await readGoOptions(client,this.secrets);const instances:unknown=JSON.parse(options['request_plugin_setting.instances']??'[]');if(!Array.isArray(instances))throw new ServiceUnavailableException('Request plugin configuration is unavailable');const existing=new Set(instances.map(value=>object(value).id));if(ids.some(id=>!existing.has(id)))throw new BadRequestException('Request plugin instance binding does not exist');}

  /**
   * 单渠道创建，凭证明文仅用于加密，SQL JSON 只接收白名单配置。
   * @param body 前端 {mode:'single',channel:{...}} 包装。
   * @returns 新增渠道 ID 数组；不返回凭证。
   * @throws 不支持批量/多密钥模式时返回 501，输入无效时返回 400。
   */
  async create(body: Input): Promise<{ ids: number[] }> {
    if (body.mode !== 'single' || channelConfigured(body.multi_key_mode) || channelConfigured(body.batch_add_set_key_prefix_2_name)) unsupported('Only single-key, single-channel creation is supported');
    // channel 来自 HTTP body，先做严格字段校验再执行单次 INSERT。
    const channel = parseChannelInput(object(body.channel), this.secrets);
    return this.database.transaction(async(client)=>{
      // 创建也先锁配置；不能以验证前的旧实例快照向管理员报告绑定保存成功。
      await client.query('SELECT pg_advisory_xact_lock($1)',[GO_OPTIONS_LOCK]);
      await this.assertRequestBindings(client,object(channel.payload.setting??{}));
      const result = await client.query('INSERT INTO channels(type,name,status,base_url,models,group_names,priority,key_ciphertext,payload) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb) RETURNING id', [channel.type, channel.name, channel.status, channel.base_url, channel.models, channel.group_names, channel.priority, channel.key_ciphertext, JSON.stringify(channel.payload)]);
      return { ids: [Number(result.rows[0]!.id)] };
    });
  }

  /**
   * 返回单个渠道的安全前端结构。
   * @param channelId 已校验主键。
   * @returns 密钥固定掩码的渠道对象。
   */
  async get(channelId: number): Promise<Input> { return this.serialize(await this.row(channelId)); }

  /**
   * 更新已有渠道，省略字段保持不变，空密钥不替换。
   * @param channelId 已校验主键。
   * @param input 编辑表单的部分字段。
   * @returns 提交后的掩码渠道对象。
   * @throws ID 不存在 404，输入无效 400，未实现选项 501。
   */
  async update(channelId: number, input: Input): Promise<Input> {
    return this.database.transaction(async (client) => {
      // 锁顺序固定Go配置→渠道行，与实例配置替换/插件管理事务一致。
      await client.query('SELECT pg_advisory_xact_lock($1)',[GO_OPTIONS_LOCK]);
      // result/old 在事务行锁下读取，避免并发编辑导致密钥或元数据丢失。
      const result = await client.query<ChannelRow>('SELECT * FROM channels WHERE id=$1 FOR UPDATE', [channelId]);
      const old = result.rows[0];
      if (!old) throw new NotFoundException('Channel not found');
      // merged 只合并可编辑字段；统计/健康字段不从客户端接受。
      const merged = { ...editableChannel(old), ...input };
      const channel = parseChannelInput(merged, this.secrets, old.key_ciphertext, old.status === 3 && input.status === undefined);
      await this.assertRequestBindings(client,object(channel.payload.setting??{}));
      await client.query('UPDATE channels SET type=$2,name=$3,status=$4,base_url=$5,models=$6,group_names=$7,priority=$8,key_ciphertext=$9,payload=$10::jsonb WHERE id=$1', [channelId, channel.type, channel.name, channel.status, channel.base_url, channel.models, channel.group_names, channel.priority, channel.key_ciphertext, JSON.stringify({ ...old.payload, ...channel.payload })]);
      // updated 使用事务内新记录，响应不会混入并发写入的数据。
      const updated = await client.query<ChannelRow>('SELECT * FROM channels WHERE id=$1', [channelId]);
      return this.serialize(updated.rows[0]!);
    });
  }

  /**
   * 持久化启用状态；后续 select 每次查询数据库，禁用立即生效。
   * @param channelId 已校验主键。
   * @param status Go的2手动禁用或1启用，旧0作为2的兼容别名。
   * @returns true 表示记录已更新。
   */
  async setStatus(channelId: number, status: unknown): Promise<boolean> {
    // result 用受影响行数区分不存在的渠道。
    const result = await this.database.query('UPDATE channels SET status=$2 WHERE id=$1 RETURNING id', [channelId, status === 0 ? 2 : integer(status, -1, 1, 2)]);
    if (!result.rowCount) throw new NotFoundException('Channel not found');
    return true;
  }

  /**
   * 记录已确认上游HTTP失败；Go全局开关默认关闭，状态范围默认401。
   * @param channelId 本次真实出站渠道。
   * @param upstreamStatus 明确收到的HTTP响应码，网络/本地失败不得调用。
   * @returns 仅全局开启、状态命中且渠道auto_ban=1时标记3，不修改手动禁用状态。
   */
  async recordFailure(channelId: number, upstreamStatus: number): Promise<void> {
    const options=await readGoOptions(this.database,this.secrets);
    if(options.AutomaticDisableChannelEnabled!=='true'||!parseStatusRanges(options.AutomaticDisableStatusCodes??'401').some(([start,end])=>upstreamStatus>=start&&upstreamStatus<=end))return;
    await this.database.query("UPDATE channels SET status=3,payload=payload||jsonb_build_object('other_info',jsonb_build_object('status_reason','Upstream HTTP failure','status_time',$2::bigint)::text) WHERE id=$1 AND status=1 AND payload->>'auto_ban'='1'", [channelId, Math.floor(Date.now() / 1000)]);
  }

  /**
   * 删除指定渠道；不影响历史用量或其他渠道。
   * @param channelId 已校验主键。
   * @returns 删除成功后完成。
   * @throws NotFoundException 渠道不存在时返回 404。
   */
  async delete(channelId: number): Promise<void> {
    // result 只执行精确主键删除，不级联业务日志。
    const result = await this.database.query('DELETE FROM channels WHERE id=$1 RETURNING id', [channelId]);
    if (!result.rowCount) throw new NotFoundException('Channel not found');
  }

  /**
   * 分页查询渠道，支持关键词、模型、状态和类型筛选。
   * @param query 来自 HTTP URL 的前端筛选参数。
   * @returns 含总数、分页元数据和掩码列表的前端结构。
   */
  async list(query: Record<string, string>) {
    // paging 统一限制每页最多 100；params/where 仅拼接服务定义的 SQL 片段。
    const paging = pagination(query);
    const params: unknown[] = [];
    const where: string[] = [];
    if (Object.values(query).some(value => typeof value !== 'string')) throw new BadRequestException('Invalid channel filter');
    if (query.tag) { params.push(query.tag); where.push(`payload->>'tag'=$${params.length}`); }
    if (query.status) {
      // status 兼容前端 enabled/disabled 与数字字符串，其他值不隐式放宽筛选。
      if (query.status === 'disabled' || query.status === '0') where.push('status<>1');
      else {
        const status = ({ enabled: 1, '1': 1, '2': 2, '3': 3 } as Record<string, number>)[query.status];
        if (status === undefined) throw new BadRequestException('Invalid channel status filter');
        params.push(status); where.push(`status=$${params.length}`);
      }
    }
    if (query.type && query.type !== '-1') {
      if (!/^\d+$/u.test(query.type)) throw new BadRequestException('Invalid channel type filter');
      params.push(integer(Number(query.type), 0, 0, 1000)); where.push(`type=$${params.length}`);
    }
    if (query.group) { params.push(query.group); where.push(`$${params.length}=ANY(group_names)`); }
    if (query.model) { params.push(query.model); where.push(`$${params.length}=ANY(models)`); }
    if (query.keyword) { params.push(`%${query.keyword.slice(0, 256)}%`); where.push(`(name ILIKE $${params.length} OR id::text ILIKE $${params.length})`); }
    // condition 只由固定片段组成；排序字段通过白名单映射，禁止 SQL 字符串注入。
    const condition = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const sorts: Record<string, string> = { id: 'id', name: 'name', priority: 'COALESCE(priority,0)', weight: "COALESCE((payload->>'weight')::bigint,0)", response_time: 'response_time', test_time: 'test_time' };
    const sort = query.sort_by ? sorts[query.sort_by] : query.id_sort === 'true' ? 'id' : 'COALESCE(priority,0)';
    if (!sort || (query.sort_order && !['asc', 'desc'].includes(query.sort_order))) throw new BadRequestException('Invalid channel sort');
    const direction = query.sort_order === 'asc' ? 'ASC' : 'DESC';
    if (query.tag_mode === 'true') {
      // Go标签模式按标签分页，再返回这些标签下全部渠道；无标签记录不进入标签页。
      const tagCondition = `${condition}${condition ? ' AND' : 'WHERE'} COALESCE(payload->>'tag','')<>''`;
      const total = await this.database.query(`SELECT count(DISTINCT payload->>'tag')::int AS total FROM channels ${tagCondition}`, params);
      const selected = await this.database.query(`SELECT DISTINCT payload->>'tag' AS tag FROM channels ${tagCondition} ORDER BY tag LIMIT $${params.length + 1} OFFSET $${params.length + 2}`, [...params, paging.page_size, paging.offset]);
      const tags = selected.rows.map(row => row.tag);
      const rows = await this.database.query<ChannelRow>(`SELECT * FROM channels ${tagCondition} AND payload->>'tag'=ANY($${params.length + 1}::text[]) ORDER BY payload->>'tag',${sort} ${direction},id ASC LIMIT 10001`, [...params, tags]);
      if (rows.rows.length > 10000) throw new BadRequestException('Tag page contains too many channels');
      const counts = await this.database.query(`SELECT type,count(*)::int AS count FROM channels ${condition} GROUP BY type`, params);
      return { items: rows.rows.map(row => this.serialize(row)), total: total.rows[0]!.total, page: paging.page, page_size: paging.page_size, type_counts: Object.fromEntries(counts.rows.map(row => [String(row.type), row.count])) };
    }
    // total 与 rows 使用同一筛选条件，不向查询结果输出密钥。
    const total = await this.database.query(`SELECT count(*)::int AS total FROM channels ${condition}`, params);
    const rows = await this.database.query<ChannelRow>(`SELECT * FROM channels ${condition} ORDER BY ${sort} ${direction},id ASC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`, [...params, paging.page_size, paging.offset]);
    const counts = await this.database.query(`SELECT type,count(*)::int AS count FROM channels ${condition} GROUP BY type`, params);
    return { items: rows.rows.map((row) => this.serialize(row)), total: total.rows[0]!.total, page: paging.page, page_size: paging.page_size, type_counts: Object.fromEntries(counts.rows.map(row => [String(row.type), row.count])) };
  }

  /**
   * 只对 root 完成 proof 消费后调用，解密渠道凭证供明确查看。
   * @param channelId proof 绑定的渠道主键。
   * @returns 仅包含本次授权密钥的对象；控制器设置 no-store。
   */
  async revealKey(channelId: number): Promise<{ key: string }> { return { key: this.secrets.decrypt((await this.row(channelId)).key_ciphertext) }; }

  /**
   * 将内部渠道记录转换为出站配置，明文仅保存在请求生命周期内。
   * @param row 已从数据库取得的内部渠道。
   * @returns Relay/Provider 可用的服务端配置。
   */
  private providerChannel(row: ChannelRow): ProviderChannel & { id: number; name: string } {
    // 导入也可能绕过表单校验；在Relay预留之前拒绝无法执行的配置，而非出站后静默忽略。
    settingsSupported(object(row.payload.setting ?? {}), object(row.payload.settings ?? {}), Number(row.type));
    validateParameterOverrides(row.payload.param_override as Input | undefined, Number(row.type));
    if (Object.keys(object(row.payload.header_override ?? {})).length) unsupported('Channel header overrides are not supported');
    if (Object.keys(object(row.payload.status_code_mapping ?? {})).length) unsupported('Channel status code mapping is not supported');
    return { id: Number(row.id), name: row.name, type: Number(row.type), groups: [...row.group_names], base_url: row.base_url, key: this.secrets.decrypt(row.key_ciphertext), model_mapping: row.payload.model_mapping as Record<string, string> | undefined, setting: row.payload.setting as Input | undefined, settings: row.payload.settings as Input | undefined, param_override: row.payload.param_override as Input | undefined, openai_organization: String(row.payload.openai_organization ?? '') };
  }

  /**
   * 选择启用、支持模型和分组的最高优先级层，按Go权重规则抽签。
   * @param model 调用方请求的公开模型名。
   * @param group 当前调用身份允许的分组。
   * @returns 只含渠道身份与出站配置的对象。
   * @throws ServiceUnavailableException 无可用渠道时返回 503，不尝试其他分组。
   */
  async select(model: string, group = 'default'): Promise<ProviderChannel & { id: number; name: string }> {
    // result 每次直接读取启用状态，不缓存已禁用的渠道。
    const result = await this.database.query<ChannelRow>('SELECT * FROM channels WHERE status=1 AND $1=ANY(models) AND $2=ANY(group_names) AND COALESCE(priority,0)=(SELECT max(COALESCE(priority,0)) FROM channels WHERE status=1 AND $1=ANY(models) AND $2=ANY(group_names)) ORDER BY id ASC LIMIT 10001', [model, group]);
    if (!result.rows[0]) throw new ServiceUnavailableException('No enabled channel supports this model and group');
    if (result.rows.length > 10000) throw new ServiceUnavailableException('Channel candidate limit exceeded');
    return this.providerChannel(chooseChannel(result.rows));
  }

  /**
   * 返回可用的公开模型名，按字母顺序稳定去重。
   * @param group 默认为 default；只读取该组启用渠道。
   * @returns 唯一模型名数组，无渠道时为空数组。
   */
  async listModels(group = 'default'): Promise<string[]> {
    // result 在 SQL 层展开模型数组并去重，不依赖尚未建立的模型/费率表。
    const result = await this.database.query<{ model: string }>('SELECT DISTINCT unnest(models) AS model FROM channels WHERE status=1 AND $1=ANY(group_names) ORDER BY model', [group]);
    return result.rows.map((row) => row.model);
  }

  /**
   * 管理端显式请求上游实时模型列表，不伪造目录。
   * @param channelId root 指定的渠道主键，即使渠道禁用也可诊断。
   * @returns 上游真实模型 ID。
   * @throws BadGatewayException 上游失败时仅返回去敏错误。
   */
  async fetchModels(channelId: number): Promise<string[]> {
    // channel 必须存在；404 不被转换为上游失败。
    const channel = this.providerChannel(await this.row(channelId));
    try { return await this.provider.listModels(channel); }
    catch { throw new BadGatewayException('Upstream model discovery failed'); }
  }

  /**
   * 查询未保存渠道的实际模型；可在root授权下复用已有渠道凭证。
   * @param input 草稿类型/地址/密钥，或用于复用密钥的channel_id。
   * @returns 真实模型列表，不保存草稿且不返回凭证。
   * @throws 输入非法400，未知渠道404，未支持能力501，上游失败502。
   */
  async fetchDraftModels(input: Input): Promise<string[]> {
    // old 只按明确ID查询；空草稿key可以复用服务端密文，仍重新校验目标host。
    const old = input.channel_id === undefined ? undefined : await this.row(integer(input.channel_id, 0, 1));
    const candidate = parseChannelInput({ type: input.type ?? old?.type ?? 1, name: 'Model discovery draft', models: 'discovery', group: 'default', base_url: input.base_url ?? old?.base_url,
      key: input.key ?? '', header_override: input.header_override, setting: JSON.stringify({ proxy: input.proxy ?? '' }),
      ...((input.task_plugin_key || input.advanced_custom) ? { task_plugin_key: input.task_plugin_key, advanced_custom: input.advanced_custom } : {}) }, this.secrets, old?.key_ciphertext);
    try { return await this.provider.listModels({ type: candidate.type, base_url: candidate.base_url, key: this.secrets.decrypt(candidate.key_ciphertext) }); }
    catch { throw new BadGatewayException('Upstream model discovery failed'); }
  }

  /**
   * 对指定渠道发起一次最小非流式聊天测试，记录实际完成耗时。
   * @param channelId root 明确指定的渠道。
   * @param query 来自测试按钮的 model/endpoint_type/stream 参数。
   * @returns 秒单位 time 与毫秒 response_time；只在有效成功响应后报告成功。
   * @throws 未支持端点/流测试 501，无效输入 400，上游失败 502。
   */
  async test(channelId: number, query: Record<string, string>) {
    if ((query.stream && query.stream !== 'false') || (query.endpoint_type && query.endpoint_type !== 'chat_completions')) unsupported('Only non-stream chat completion tests are supported');
    // row/model 来源于渠道配置或管理员显式测试参数，保留模型映射能力。
    const row = await this.row(channelId);
    const model = string({ model: query.model ?? (row.payload.test_model || row.models[0]) }, 'model');
    const started = performance.now();
    try {
      // response 限制为 8 个输出 token；解析前额外限制 64 KiB，防止诊断接口无限读入。
      const response = await this.provider.complete(this.providerChannel(row), { model, messages: [{ role: 'user', content: 'Reply OK.' }], max_tokens: 8, stream: false });
      const reader = response.body?.getReader();
      if (!reader) throw new Error('Missing body');
      const chunks: Uint8Array[] = [];
      let bytes = 0;
      try {
        while (true) {
          // chunk/bytes 记录真实响应读取；上游超时信号持续生效。
          const chunk = await reader.read();
          if (chunk.done) break;
          bytes += chunk.value.byteLength;
          if (bytes > 65_536) { await reader.cancel(); throw new Error('Response too large'); }
          chunks.push(chunk.value);
        }
      } finally { reader.releaseLock(); }
      // document 必须是非错误 OpenAI 聊天对象，避免上游以 HTTP 200 返回业务失败。
      const document: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!document || typeof document !== 'object' || !('choices' in document) || !Array.isArray(document.choices) || !document.choices.length || 'error' in document) throw new Error('Invalid chat response');
      // elapsed 使用单调时钟，单位毫秒；test_time 使用 Unix 秒。
      const elapsed = Math.max(0, Math.round(performance.now() - started));
      await this.database.query('UPDATE channels SET test_time=$2,response_time=$3 WHERE id=$1', [channelId, Math.floor(Date.now() / 1000), elapsed]);
      return { success: true, message: '', time: elapsed / 1000, data: { response_time: elapsed } };
    } catch {
      await this.database.query('UPDATE channels SET test_time=$2 WHERE id=$1', [channelId, Math.floor(Date.now() / 1000)]);
      throw new BadGatewayException('Channel upstream test failed');
    }
  }
}
