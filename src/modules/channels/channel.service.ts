import { BadGatewayException, BadRequestException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { performance } from 'node:perf_hooks';
import { DatabaseService } from '../../infrastructure/database/database.service.js';
import { ChannelEntity } from '../../infrastructure/database/entities/index.js';
import { SecretsService } from '../../common/secrets.service.js';
import { integer, object, pagination, string, unsupported, type Input } from '../../common/input.js';
import { ProviderService, validateBaseUrl, type ProviderChannel } from '../providers/provider.service.js';

/** channels 表记录，密文字段仅在服务内部使用。 */
type ChannelRow = Record<string, unknown> & {
  /** 参数 SQL 返回 BIGINT 文本，实体 Repository 返回已验证的安全整数。 */
  id: string | number;
  /** 管理员显示名称，不参与上游鉴权。 */
  name: string;
  /** 1 启用，0 手动禁用，2 上游鉴权失败自动禁用；路由只读取启用记录。 */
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

/**
 * 将 JSON 字符串配置解析为对象，空文本/null 视为空配置。
 * @param value 来自前端配置字段的 JSON 文本。
 * @returns 可校验的配置对象。
 * @throws BadRequestException 配置并非合法 JSON 对象时返回 400。
 */
function jsonObject(value: unknown): Input {
  if (value === undefined || value === null || value === '') return {};
  if (typeof value !== 'string' || value.length > 32_768) throw new BadRequestException('Invalid channel JSON configuration');
  try { return object(JSON.parse(value)); } catch { throw new BadRequestException('Invalid channel JSON configuration'); }
}

/**
 * 判断可选配置是否表达实际能力需求；空对象/空数组/false/0 均为默认关闭。
 * @param value 来自前端的单个可选字段。
 * @returns true 表示客户端要求启用非空配置，必须支持或明确拒绝。
 */
function configured(value: unknown): boolean {
  if (value === undefined || value === null || value === '' || value === false || value === 0) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object') return Object.keys(value).length > 0;
  return true;
}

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
      id: Number(row.id), type: 1, key: '********', name: row.name, status: row.status, base_url: row.base_url,
      models: row.models.join(','), group: 'default', priority: Number(row.priority), weight: 0,
      created_time: Number(row.created_time), test_time: Number(row.test_time), response_time: Number(row.response_time),
      balance: 0, balance_updated_time: Number(row.balance_updated_time), balance_detail: null, used_quota: 0,
      openai_organization: '', test_model: payload.test_model ?? '', model_mapping: JSON.stringify(payload.model_mapping ?? {}),
      status_code_mapping: '', auto_ban: payload.auto_ban ?? 1, tag: payload.tag ?? '', remark: payload.remark ?? '',
      other: '', other_info: '', setting: '{}', settings: '{}', param_override: '', header_override: '', max_input_tokens: 0,
      channel_info: { is_multi_key: false, multi_key_size: 0, multi_key_polling_index: 0, multi_key_mode: 'random' },
    };
  }

  /**
   * 校验前端渠道配置，拒绝当前不能执行的安全/厂商能力。
   * @param input 创建或更新的前端对象，更新调用前已与旧白名单字段合并。
   * @param existingKey 更新时可复用的旧密文；创建时省略，密钥必填。
   * @param preserveAutomaticStatus 更新未提交 status 且旧值为 2 时允许保留自动禁用状态；默认 false。
   * @returns 仅含可持久化字段的规范化对象；不会包含输入原文。
   * @throws BadRequestException 输入非法；NotImplementedException 请求未支持能力。
   */
  private validate(input: Input, existingKey?: string, preserveAutomaticStatus = false) {
    if (integer(input.type, 1, 1, 1000) !== 1) unsupported('Only OpenAI-compatible channel type 1 is supported');
    if (string(input, 'group', 'default') !== 'default') unsupported('Only the default group is supported');
    // allowed 只列出当前前端提交字段；未知非空字段不会被静默忽略。
    const allowed = new Set(['id', 'type', 'name', 'status', 'base_url', 'key', 'models', 'group', 'priority', 'weight', 'model_mapping', 'test_model', 'tag', 'remark', 'auto_ban', 'setting', 'settings', 'other', 'other_info', 'openai_organization', 'status_code_mapping', 'param_override', 'header_override', 'max_input_tokens']);
    for (const [field, value] of Object.entries(input)) {
      if (!allowed.has(field) && configured(value)) unsupported(`Channel option ${field} is not supported`);
    }
    for (const field of ['openai_organization', 'other', 'other_info', 'weight', 'max_input_tokens']) {
      if (configured(input[field])) unsupported(`Channel option ${field} is not supported`);
    }
    for (const field of ['param_override', 'header_override', 'status_code_mapping']) {
      if (Object.keys(jsonObject(input[field])).length) unsupported(`Channel option ${field} is not supported`);
    }
    for (const field of ['setting', 'settings']) {
      // options 仅接受默认关闭值；任何已开启代理/TLS跳过/插件/转换等设置都返回 501。
      const options = jsonObject(input[field]);
      for (const [option, value] of Object.entries(options)) if (configured(value)) unsupported(`Channel option ${option} is not supported`);
    }
    // baseUrl 为空时使用 OpenAI 官方默认前缀；配置仍须通过部署者的白名单。
    let baseUrl: string;
    try { baseUrl = validateBaseUrl(string({ base_url: input.base_url ?? '' }, 'base_url', '', 2048) || 'https://api.openai.com/v1'); }
    catch { throw new BadRequestException('Invalid channel base URL or host not allowed'); }
    // models 按逗号拆分并去重；不允许空白、过长或含换行的公开模型名。
    const models = [...new Set(string(input, 'models', undefined, 32_768).split(',').map((model) => model.trim()))];
    if (!models.length || models.length > 1000 || models.some((model) => !model || model.length > 256 || /[\r\n]/u.test(model))) throw new BadRequestException('Invalid channel models');
    // mapping 的键和值都是单个模型 ID；禁止原型键，避免原型污染或隐藏映射。
    const mapping = jsonObject(input.model_mapping);
    for (const [publicModel, upstreamModel] of Object.entries(mapping)) {
      if (!publicModel.trim() || publicModel.length > 256 || ['__proto__', 'prototype', 'constructor'].includes(publicModel)
        || typeof upstreamModel !== 'string' || !upstreamModel.trim() || upstreamModel.length > 256) throw new BadRequestException('Invalid model mapping');
    }
    // key 来自创建/编辑表单；编辑时空值或固定掩码保留旧密文，绝不存入 payload。
    const key = string({ key: input.key ?? '' }, 'key', '', 16_384);
    if (/[\r\n]/u.test(key)) unsupported('Multi-key channels are not supported');
    if ((!key.trim() || key === '********') && !existingKey) throw new BadRequestException('Channel key is required');
    return {
      name: string(input, 'name', undefined, 128), base_url: baseUrl, models,
      status: integer(input.status, 1, 0, preserveAutomaticStatus ? 2 : 1), priority: integer(input.priority ?? undefined, 0, -2_147_483_648, 2_147_483_647),
      key_ciphertext: !key.trim() || key === '********' ? existingKey! : this.secrets.encrypt(key),
      payload: { model_mapping: mapping, test_model: string({ test_model: input.test_model ?? '' }, 'test_model', '', 256),
        tag: string({ tag: input.tag ?? '' }, 'tag', '', 128), remark: string({ remark: input.remark ?? '' }, 'remark', '', 4096),
        auto_ban: integer(input.auto_ban ?? undefined, 1, 0, 1) },
    };
  }

  /**
   * 单渠道创建，凭证明文仅用于加密，SQL JSON 只接收白名单配置。
   * @param body 前端 {mode:'single',channel:{...}} 包装。
   * @returns 新增渠道 ID 数组；不返回凭证。
   * @throws 不支持批量/多密钥模式时返回 501，输入无效时返回 400。
   */
  async create(body: Input): Promise<{ ids: number[] }> {
    if (body.mode !== 'single' || configured(body.multi_key_mode) || configured(body.batch_add_set_key_prefix_2_name)) unsupported('Only single-key, single-channel creation is supported');
    // channel 来自 HTTP body，先做严格字段校验再执行单次 INSERT。
    const channel = this.validate(object(body.channel));
    // result 仅返回新主键，原请求正文不会进入数据库。
    const result = await this.database.query('INSERT INTO channels(name,status,base_url,models,priority,key_ciphertext,payload) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb) RETURNING id', [channel.name, channel.status, channel.base_url, channel.models, channel.priority, channel.key_ciphertext, JSON.stringify(channel.payload)]);
    return { ids: [Number(result.rows[0]!.id)] };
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
      // result/old 在事务行锁下读取，避免并发编辑导致密钥或元数据丢失。
      const result = await client.query<ChannelRow>('SELECT * FROM channels WHERE id=$1 FOR UPDATE', [channelId]);
      const old = result.rows[0];
      if (!old) throw new NotFoundException('Channel not found');
      // merged 只合并可编辑字段；统计/健康字段不从客户端接受。
      const merged = { type: 1, name: old.name, status: old.status, base_url: old.base_url, models: old.models.join(','), group: 'default', priority: Number(old.priority),
        model_mapping: JSON.stringify(old.payload.model_mapping ?? {}), test_model: old.payload.test_model, tag: old.payload.tag, remark: old.payload.remark, auto_ban: old.payload.auto_ban, ...input };
      const channel = this.validate(merged, old.key_ciphertext, old.status === 2 && input.status === undefined);
      await client.query('UPDATE channels SET name=$2,status=$3,base_url=$4,models=$5,priority=$6,key_ciphertext=$7,payload=$8::jsonb WHERE id=$1', [channelId, channel.name, channel.status, channel.base_url, channel.models, channel.priority, channel.key_ciphertext, JSON.stringify(channel.payload)]);
      // updated 使用事务内新记录，响应不会混入并发写入的数据。
      const updated = await client.query<ChannelRow>('SELECT * FROM channels WHERE id=$1', [channelId]);
      return this.serialize(updated.rows[0]!);
    });
  }

  /**
   * 持久化启用状态；后续 select 每次查询数据库，禁用立即生效。
   * @param channelId 已校验主键。
   * @param status 0 禁用或 1 启用。
   * @returns true 表示记录已更新。
   */
  async setStatus(channelId: number, status: unknown): Promise<boolean> {
    // result 用受影响行数区分不存在的渠道。
    const result = await this.database.query('UPDATE channels SET status=$2 WHERE id=$1 RETURNING id', [channelId, integer(status, -1, 0, 1)]);
    if (!result.rowCount) throw new NotFoundException('Channel not found');
    return true;
  }

  /**
   * 记录已确认的上游鉴权失败；仅开启 auto_ban 的启用渠道自动设为状态 2。
   * @param channelId 本次实际调用的渠道主键。
   * @param upstreamStatus 明确收到的上游 HTTP 状态；仅 401/403 触发自动禁用。
   * @returns 状态更新完成；网络未知、429、5xx、已禁用或已删除渠道均不改变状态。
   */
  async recordFailure(channelId: number, upstreamStatus: number): Promise<void> {
    if (upstreamStatus !== 401 && upstreamStatus !== 403) return;
    await this.database.query("UPDATE channels SET status=2 WHERE id=$1 AND status=1 AND payload->>'auto_ban'='1'", [channelId]);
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
    if (query.tag_mode === 'true') unsupported('Tag grouping is not supported');
    if (query.status) {
      // status 兼容前端 enabled/disabled 与数字字符串，其他值不隐式放宽筛选。
      if (query.status === 'disabled') where.push('status<>1');
      else {
        const status = ({ enabled: 1, '1': 1, '0': 0, '2': 2 } as Record<string, number>)[query.status];
        if (status === undefined) throw new BadRequestException('Invalid channel status filter');
        params.push(status); where.push(`status=$${params.length}`);
      }
    }
    if (query.type) { params.push(Number(query.type)); where.push(`type=$${params.length}`); }
    if (query.group) { params.push(query.group); where.push(`$${params.length}=ANY(group_names)`); }
    if (query.model) { params.push(query.model); where.push(`$${params.length}=ANY(models)`); }
    if (query.keyword) { params.push(`%${query.keyword.slice(0, 256)}%`); where.push(`(name ILIKE $${params.length} OR id::text=$${params.length})`); }
    // condition 只由固定片段组成；排序字段通过白名单映射，禁止 SQL 字符串注入。
    const condition = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const sorts: Record<string, string> = { id: 'id', name: 'name', priority: 'priority', response_time: 'response_time', test_time: 'test_time' };
    const sort = query.sort_by ? sorts[query.sort_by] : query.id_sort === 'true' ? 'id' : 'priority';
    if (!sort || (query.sort_order && !['asc', 'desc'].includes(query.sort_order))) throw new BadRequestException('Invalid channel sort');
    const direction = query.sort_order === 'asc' ? 'ASC' : 'DESC';
    // total 与 rows 使用同一筛选条件，不向查询结果输出密钥。
    const total = await this.database.query(`SELECT count(*)::int AS total FROM channels ${condition}`, params);
    const rows = await this.database.query<ChannelRow>(`SELECT * FROM channels ${condition} ORDER BY ${sort} ${direction},id ASC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`, [...params, paging.page_size, paging.offset]);
    return { items: rows.rows.map((row) => this.serialize(row)), total: total.rows[0]!.total, page: paging.page, page_size: paging.page_size, type_counts: { '1': total.rows[0]!.total } };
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
    return { id: Number(row.id), name: row.name, base_url: row.base_url, key: this.secrets.decrypt(row.key_ciphertext), model_mapping: row.payload.model_mapping as Record<string, string> | undefined };
  }

  /**
   * 选择启用、支持模型和分组的渠道；按优先级倒序、ID 正序确定性路由。
   * @param model 调用方请求的公开模型名。
   * @param group 当前调用身份允许的分组。
   * @returns 只含渠道身份与出站配置的对象。
   * @throws ServiceUnavailableException 无可用渠道时返回 503，不尝试其他分组。
   */
  async select(model: string, group: string): Promise<ProviderChannel & { id: number; name: string }> {
    // result 每次直接读取启用状态，不缓存已禁用的渠道。
    const result = await this.database.query<ChannelRow>('SELECT * FROM channels WHERE status=1 AND $1=ANY(models) AND $2=ANY(group_names) ORDER BY priority DESC,id ASC LIMIT 1', [model, group]);
    if (!result.rows[0]) throw new ServiceUnavailableException('No enabled channel supports this model and group');
    return this.providerChannel(result.rows[0]);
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
