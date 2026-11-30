import { BadGatewayException, BadRequestException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { GO_OPTIONS_LOCK, readGoOptions } from '../../infrastructure/settings/go-options.js';
import {channelAuditResult} from './channel-management-audit.service.js';
import {ChannelAuthorizationService,type ChannelAccess} from './channel-authorization.service.js';
import type {AuthContext} from '../auth/auth.types.js';
import {captureChannelMutation,channelSensitiveChanges,channelRequiresBind,channelNonRawPatch,channelTaskBindings} from './channel-permission.policy.js';
import {captureChannelSourcePatch,projectChannelSource,decodeChannelSourceForm,encodeChannelSourceForm,resolveChannelSourceCreate,resolveChannelSourceUpdate,channelSourceUpdateWrites,type KnownSourceValues} from '../../common/channel-source-form.js';
import {assertChannelStored,readChannelStored} from './channel-write-integrity.js';
import {channelOperationFingerprint,createChannelOperation,consumeChannelOperation,type ChannelOperation} from './channel-operation-admission.js';
import {ConflictException} from '@nestjs/common';
import { parseStatusRanges } from '../settings/settings.validation.js';
import { performance } from 'node:perf_hooks';
import { channelConfigured, editableChannel, parseChannelInput, channelJson, settingsSupported } from './channel.input.js';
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
  constructor(private readonly database: DatabaseService, private readonly secrets: SecretsService, private readonly provider: ProviderService, private readonly management:ChannelAuthorizationService) {}

  /**
   * 读取渠道内部记录，不对外返回密文字段。
   * @param channelId 已验证的渠道主键。
   * @returns 唯一渠道记录。
   * @throws NotFoundException ID 不存在时返回 404。
   */
  private async row(channelId: number,client?:SqlTransaction): Promise<ChannelRow> {
    if(client){const row=(await client.query<ChannelRow>('SELECT * FROM channels WHERE id=$1',[channelId])).rows[0];if(!row)throw new NotFoundException('Channel not found');return row;}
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
  async create(body: Input,identity:AuthContext): Promise<{ ids: number[] }> {
    // snapshot在首次await前固定，SQL只接白名单；新基线与配置必须一起提交。
    const snapshot=structuredClone(body);
    return this.management.run(identity,[{resource:'channel',action:'sensitive_write'}],async access=>{
      const {client}=access;
      if(snapshot.mode!=='single'||channelConfigured(snapshot.multi_key_mode)||channelConfigured(snapshot.batch_add_set_key_prefix_2_name))unsupported('Only single-key, single-channel creation is supported');
      const input=object(snapshot.channel),raw=captureChannelSourcePatch(input);
      if(input.type===61||channelTaskBindings(channelJson(raw.setting?.value)).length)await this.management.require(access,[{resource:'task_plugin',action:'bind'}]);
      const channel=parseChannelInput(input,this.secrets);
      const candidateSetting=object(channel.payload.setting);
      if(candidateSetting.task_plugin_key||Array.isArray(candidateSetting.task_extend_plugin_keys)&&candidateSetting.task_extend_plugin_keys.length)await this.management.require(access,[{resource:'task_plugin',action:'bind'}]);
      await this.assertRequestBindings(client,candidateSetting);
      const result=await client.query<ChannelRow>('INSERT INTO channels(type,name,status,base_url,models,group_names,priority,key_ciphertext,payload) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb) RETURNING *',[channel.type,channel.name,channel.status,channel.base_url,channel.models,channel.group_names,channel.priority,channel.key_ciphertext,JSON.stringify(channel.payload)]);
      if(result.rowCount!==1||result.rows.length!==1)throw new Error('Channel creation was not applied');
      const inserted=result.rows[0]!,expected={...inserted,...channel};assertChannelStored(expected,inserted);
      const stored=await readChannelStored(client,expected),projection=projectChannelSource({base_url:channel.base_url,payload:channel.payload});
      const known=resolveChannelSourceCreate({submitted:raw,expectedAfter:projection,storedAfter:projectChannelSource(stored as unknown as {base_url:string;payload:Input})});
      await this.sealSource(client,stored,known);return channelAuditResult({ids:[Number(stored.id)]},'channel.create',{name:channel.name,type:channel.type,count:1});
    });
  }

  /** @param client 活动交易。 @param row 已核实配置行。 @param known 实际Go stored raw。 @returns 已验证私有列写入；故障整笔回滚。 */
  private async sealSource(client:SqlTransaction,row:Input,known:KnownSourceValues):Promise<void>{
    const ciphertext=encodeChannelSourceForm({channelId:Number(row.id),createdTime:Number(row.created_time)},projectChannelSource(row as unknown as {base_url:string;payload:Input}),known,this.secrets);
    const updated=await client.query('UPDATE channels SET go_form_ciphertext=$2 WHERE id=$1 RETURNING go_form_ciphertext',[row.id,ciphertext]);
    if(updated.rowCount!==1||updated.rows[0]?.go_form_ciphertext!==ciphertext)throw new Error('Channel source form was not applied');
    const stored=await readChannelStored(client,{...row,go_form_ciphertext:ciphertext});if(stored.go_form_ciphertext!==ciphertext)throw new Error('Channel source form was not applied');
  }

  /**
   * 返回单个渠道的安全前端结构。
   * @param channelId 已校验主键。
   * @returns 密钥固定掩码的渠道对象。
   */
  async get(channelId: number,client?:SqlTransaction): Promise<Input> { return this.serialize(await this.row(channelId,client)); }

  /**
   * 更新已有渠道，省略字段保持不变，空密钥不替换。
   * @param channelId 已校验主键。
   * @param input 编辑表单的部分字段。
   * @returns 提交后的掩码渠道对象。
   * @throws ID 不存在 404，输入无效 400，未实现选项 501。
   */
  async update(channelId: number,input:Input,identity:AuthContext):Promise<Input>{
    // 原presence与有效保存patch分离；null的权限条件不得被Go零值skip删除。
    const snapshot=structuredClone(input);
    return this.management.run(identity,[{resource:'channel',action:'write'}],async access=>{
      const {client}=access,mutation=captureChannelMutation(snapshot);
      const old=(await client.query<ChannelRow>('SELECT * FROM channels WHERE id=$1 FOR UPDATE',[channelId])).rows[0];if(!old)throw new NotFoundException('Channel not found');
      const before=projectChannelSource(old),hasRaw=Object.keys(mutation.raw).length>0,previous=decodeChannelSourceForm(hasRaw?old.go_form_ciphertext as string|null:null,{channelId:Number(old.id),createdTime:Number(old.created_time)},before,this.secrets);
      // Go任务绑定Can先于敏感字段Can，保留两种固定业务拒绝的优先级。
      if(channelRequiresBind(mutation,object(old.payload.setting??{})))await this.management.require(access,[{resource:'task_plugin',action:'bind'}]);
      if(channelSensitiveChanges(mutation,Number(old.type),this.secrets.decrypt(old.key_ciphertext),previous))await this.management.require(access,[{resource:'channel',action:'sensitive_write'}]);
      const effective=channelNonRawPatch(mutation),writes=channelSourceUpdateWrites(mutation.raw);
      for(const [field,fact]of Object.entries(writes))effective[field]=fact.value;
      // Go原ChannelInfo由服务器复制，不以请求对象替换多key运行状态。
      delete effective.channel_info;
      const channel=parseChannelInput({...editableChannel(old),...effective},this.secrets,old.key_ciphertext,Number(old.status)===3);
      await this.assertRequestBindings(client,object(channel.payload.setting??{}));
      const payload:Input={...old.payload,...channel.payload};
      // 未写的raw配置保留真实canonical值，不能因重新校验默认值意外改配置或使基线失效。
      for(const field of ['openai_organization','header_override','param_override','setting','other','settings'] as const)if(!Object.hasOwn(writes,field)){if(Object.hasOwn(old.payload,field))payload[field]=old.payload[field];else delete payload[field];}
      const expected={...old,...channel,base_url:Object.hasOwn(writes,'base_url')?channel.base_url:old.base_url,payload};
      const result=await client.query('UPDATE channels SET type=$2,name=$3,status=$4,base_url=$5,models=$6,group_names=$7,priority=$8,key_ciphertext=$9,payload=$10::jsonb WHERE id=$1 RETURNING *',[channelId,channel.type,channel.name,channel.status,expected.base_url,channel.models,channel.group_names,channel.priority,channel.key_ciphertext,JSON.stringify(expected.payload)]);
      if(result.rowCount!==1)throw new Error('Channel update was not applied');assertChannelStored(expected,result.rows[0]);
      const stored=await readChannelStored(client,expected),after=projectChannelSource(expected);
      if(hasRaw){const known=resolveChannelSourceUpdate({previous,submitted:mutation.raw,before,expectedAfter:after,storedAfter:projectChannelSource(stored as unknown as {base_url:string;payload:Input})});await this.sealSource(client,stored,known);}
      // Go Channel.Update在审计前First重读，比较实际落库配置；不以请求零值发明变更。
      const changed:string[]=[];
      if((stored.models as string[]).join(',')!==old.models.join(','))changed.push('models');
      if((stored.group_names as string[]).join(',')!==old.group_names.join(','))changed.push('group');
      if(Number(stored.type)!==Number(old.type))changed.push('type');
      if(Object.hasOwn(writes,'base_url')){
        // 只有本次确实写URL才需旧Go指针；legacy未知不能猜null/空串，改走generic。
        if(previous.base_url.state!=='known')return this.serialize(stored as ChannelRow);
        if(writes.base_url!.value!==previous.base_url.value)changed.push('base_url');
      }
      if(this.secrets.decrypt(stored.key_ciphertext as string)!==this.secrets.decrypt(old.key_ciphertext))changed.push('key');
      return channelAuditResult(this.serialize(stored as ChannelRow),'channel.update',{id:channelId,name:stored.name,changed_fields:changed});
    });
  }

  /**
   * 持久化启用状态；后续 select 每次查询数据库，禁用立即生效。
   * @param channelId 已校验主键。
   * @param status Go的2手动禁用或1启用，旧0作为2的兼容别名。
   * @returns true 表示记录已更新。
   */
  async setStatus(channelId:number,status:unknown,identity:AuthContext):Promise<boolean>{
    const next=status===0?2:integer(status,-1,1,2);
    return this.management.run(identity,[{resource:'channel',action:'operate'}],async({client})=>{
      const old=(await client.query('SELECT * FROM channels WHERE id=$1 FOR UPDATE',[channelId])).rows[0];if(!old)throw new NotFoundException('Channel not found');
      // Go单key状态相同时不写、不声称changed；不会改私有基线或健康。
      if(Number(old.status)===next)return false;
      const result=await client.query('UPDATE channels SET status=$2 WHERE id=$1 RETURNING *',[channelId,next]);if(result.rowCount!==1)throw new Error('Channel status was not applied');
      const expected={...old,status:next};assertChannelStored(expected,result.rows[0]);await readChannelStored(client,expected);return true;
    });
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
  async delete(channelId:number,identity:AuthContext):Promise<{name:string}>{
    return this.management.run(identity,[{resource:'channel',action:'sensitive_write'}],async({client})=>{
      const old=(await client.query('SELECT id,name FROM channels WHERE id=$1 FOR UPDATE',[channelId])).rows[0];if(!old)throw new NotFoundException('Channel not found');
      const deleted=await client.query('DELETE FROM channels WHERE id=$1 RETURNING id',[channelId]);if(deleted.rowCount!==1||(await client.query('SELECT id FROM channels WHERE id=$1',[channelId])).rowCount)throw new Error('Channel deletion was not applied');
      return channelAuditResult({name:String(old.name)},'channel.delete',{id:channelId,name:old.name});
    });
  }

  /**
   * 分页查询渠道，支持关键词、模型、状态和类型筛选。
   * @param query 来自 HTTP URL 的前端筛选参数。
   * @returns 含总数、分页元数据和掩码列表的前端结构。
   */
  async list(query: Record<string, string>,client?:SqlTransaction) {
    const reader=client??this.database;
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
      const total = await reader.query(`SELECT count(DISTINCT payload->>'tag')::int AS total FROM channels ${tagCondition}`, params);
      const selected = await reader.query(`SELECT DISTINCT payload->>'tag' AS tag FROM channels ${tagCondition} ORDER BY tag LIMIT $${params.length + 1} OFFSET $${params.length + 2}`, [...params, paging.page_size, paging.offset]);
      const tags = selected.rows.map(row => row.tag);
      const rows = await reader.query<ChannelRow>(`SELECT * FROM channels ${tagCondition} AND payload->>'tag'=ANY($${params.length + 1}::text[]) ORDER BY payload->>'tag',${sort} ${direction},id ASC LIMIT 10001`, [...params, tags]);
      if (rows.rows.length > 10000) throw new BadRequestException('Tag page contains too many channels');
      const counts = await reader.query(`SELECT type,count(*)::int AS count FROM channels ${condition} GROUP BY type`, params);
      return { items: rows.rows.map(row => this.serialize(row)), total: total.rows[0]!.total, page: paging.page, page_size: paging.page_size, type_counts: Object.fromEntries(counts.rows.map(row => [String(row.type), row.count])) };
    }
    // total 与 rows 使用同一筛选条件，不向查询结果输出密钥。
    const total = await reader.query(`SELECT count(*)::int AS total FROM channels ${condition}`, params);
    const rows = await reader.query<ChannelRow>(`SELECT * FROM channels ${condition} ORDER BY ${sort} ${direction},id ASC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`, [...params, paging.page_size, paging.offset]);
    const counts = await reader.query(`SELECT type,count(*)::int AS count FROM channels ${condition} GROUP BY type`, params);
    return { items: rows.rows.map((row) => this.serialize(row)), total: total.rows[0]!.total, page: paging.page, page_size: paging.page_size, type_counts: Object.fromEntries(counts.rows.map(row => [String(row.type), row.count])) };
  }

  /**
   * 只对 root 完成 proof 消费后调用，解密渠道凭证供明确查看。
   * @param channelId proof 绑定的渠道主键。
   * @returns 仅包含本次授权密钥的对象；控制器设置 no-store。
   */
  async revealKey(channelId:number,identity:AuthContext):Promise<{key:string}>{return this.management.run(identity,[],async({client})=>{const row=await this.row(channelId,client);return channelAuditResult({key:this.secrets.decrypt(row.key_ciphertext)},'channel.key_view',{id:channelId,name:row.name});},{go:'shared',root:true});}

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
  async listModels(group = 'default',client?:SqlTransaction): Promise<string[]> {
    const reader=client??this.database;
    // result 在 SQL 层展开模型数组并去重，不依赖尚未建立的模型/费率表。
    const result = await reader.query<{ model: string }>('SELECT DISTINCT unnest(models) AS model FROM channels WHERE status=1 AND $1=ANY(group_names) ORDER BY model', [group]);
    return result.rows.map((row) => row.model);
  }

  /**
   * 管理端显式请求上游实时模型列表，不伪造目录。
   * @param channelId root 指定的渠道主键，即使渠道禁用也可诊断。
   * @returns 上游真实模型 ID。
   * @throws BadGatewayException 上游失败时仅返回去敏错误。
   */
  async fetchModels(channelId:number,identity:AuthContext,signal?:AbortSignal):Promise<string[]>{
    const command=await this.management.run(identity,[{resource:'channel',action:'operate'}],async({client})=>{
      const row=await this.row(channelId,client);return createChannelOperation(this.providerChannel(row),channelOperationFingerprint(row),channelId);
    },{go:'shared'});
    const admitted=consumeChannelOperation(command,signal);
    let models:string[];try{models=await this.provider.listModels(admitted.channel,admitted.signal);}catch{throw new BadGatewayException('Upstream model discovery failed');}
    await this.finishOperation(admitted);return models;
  }

  /** @param input 草稿。 @param identity 真实actor。 @param signal 客户端取消。 @returns 真实模型；借用凭证须sensitive并固定原配置。 */
  async fetchDraftModels(input:Input,identity:AuthContext,signal?:AbortSignal):Promise<string[]>{
    const snapshot=structuredClone(input);
    const command=await this.management.run(identity,[{resource:'channel',action:'sensitive_write'}],async({client})=>{
      const old=snapshot.channel_id===undefined?undefined:await this.row(integer(snapshot.channel_id,0,1),client);
      const candidate=parseChannelInput({type:snapshot.type??old?.type??1,name:'Model discovery draft',models:'discovery',group:'default',base_url:snapshot.base_url??old?.base_url,key:snapshot.key??'',header_override:snapshot.header_override,setting:JSON.stringify({proxy:snapshot.proxy??''}),...((snapshot.task_plugin_key||snapshot.advanced_custom)?{task_plugin_key:snapshot.task_plugin_key,advanced_custom:snapshot.advanced_custom}:{})},this.secrets,old?.key_ciphertext);
      return createChannelOperation({type:candidate.type,base_url:candidate.base_url,key:this.secrets.decrypt(candidate.key_ciphertext)},old?channelOperationFingerprint(old):'',old?Number(old.id):undefined);
    },{go:'shared'});
    const admitted=consumeChannelOperation(command,signal);
    let models:string[];try{models=await this.provider.listModels(admitted.channel,admitted.signal);}catch{throw new BadGatewayException('Upstream model discovery failed');}
    await this.finishOperation(admitted);return models;
  }

  /** @param admitted 此进程一次性准入事实。 @param timing 测试结果；省略表示fetch仅验证原配置仍匹配。 @returns 有界短交易CAS；不持policy/user锁跨网络。 */
  private async finishOperation(admitted:ReturnType<typeof consumeChannelOperation>,timing?:{time:number;elapsed?:number}):Promise<void>{
    if(admitted.channelId===undefined)return;
    await this.database.transaction(async client=>{
      const old=(await client.query('SELECT * FROM channels WHERE id=$1 FOR UPDATE',[admitted.channelId])).rows[0];
      if(!old||channelOperationFingerprint(old)!==admitted.fingerprint)throw new ConflictException('Channel configuration changed during the operation');
      if(!timing)return;
      const expected={...old,test_time:timing.time,...(timing.elapsed===undefined?{}:{response_time:timing.elapsed})};
      const result=await client.query('UPDATE channels SET test_time=$2,response_time=$3 WHERE id=$1 RETURNING *',[old.id,expected.test_time,expected.response_time]);
      if(result.rowCount!==1)throw new Error('Channel test result was not applied');assertChannelStored(expected,result.rows[0]);await readChannelStored(client,expected);
    });
  }

  /** @param channelId 明确测试目标。 @param query 固定测试参数。 @param identity actor。 @param signal 客户端取消。 @returns 实测结果，不伪造成功/usage。 */
  async test(channelId:number,query:Record<string,string>,identity:AuthContext,signal?:AbortSignal){
    const snapshot=structuredClone(query);
    const prepared=await this.management.run(identity,[{resource:'channel',action:'operate'}],async({client})=>{
      if(snapshot.stream&&snapshot.stream!=='false'||snapshot.endpoint_type&&snapshot.endpoint_type!=='chat_completions')unsupported('Only non-stream chat completion tests are supported');
      const row=await this.row(channelId,client),model=string({model:snapshot.model??(row.payload.test_model||row.models[0])},'model');
      return{command:createChannelOperation(this.providerChannel(row),channelOperationFingerprint(row),channelId),model};
    },{go:'shared'});
    const admitted=consumeChannelOperation(prepared.command,signal),started=performance.now();let elapsed:number|undefined;
    try{
      const response=await this.provider.complete(admitted.channel,{model:prepared.model,messages:[{role:'user',content:'Reply OK.'}],max_tokens:8,stream:false},admitted.signal),reader=response.body?.getReader();
      if(!reader)throw new Error('Missing body');
      const chunks:Uint8Array[]=[];let bytes=0;
      try{while(true){const chunk=await reader.read();if(chunk.done)break;bytes+=chunk.value.byteLength;if(bytes>65536)throw new Error('Response too large');chunks.push(chunk.value);}}finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}
      const document:unknown=JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if(!document||typeof document!=='object'||!('choices'in document)||!Array.isArray(document.choices)||!document.choices.length||'error'in document)throw new Error('Invalid chat response');
      elapsed=Math.max(0,Math.round(performance.now()-started));
    }catch{
      await this.finishOperation(admitted,{time:Math.floor(Date.now()/1000)});throw new BadGatewayException('Channel upstream test failed');
    }
    await this.finishOperation(admitted,{time:Math.floor(Date.now()/1000),elapsed});
    return{success:true,message:'',time:elapsed/1000,data:{response_time:elapsed}};
  }
}
