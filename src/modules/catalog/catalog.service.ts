import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../../infrastructure/database/database.service.js';
import { SecretsService } from '../../common/secrets.service.js';
import { GO_OPTIONS_LOCK, readGoOptions, writeGoOptions } from '../../infrastructure/settings/go-options.js';
import { CatalogModelEntity } from '../../infrastructure/database/entities/catalog.entities.js';
import { object, integer, pagination, string, type Input } from '../../common/input.js';
import { assertVendor, capabilities, matches, metadataLock, modelInput, present, selection, type SqlClient } from './catalog.helpers.js';

/** 模型元数据和预填组；不会伪造渠道或修改历史账务。 */
@Injectable()
export class CatalogService {
  /** @param database 唯一TypeORM数据源的SQL/Repository入口。 */
  constructor(readonly database: DatabaseService, private readonly secrets: SecretsService) {}

  /**
   * 串行化元数据引用变更，创建/更新/删除共享同一事务锁。
   * @param change 同一QueryRunner上的业务回调。
   * @returns 已提交业务结果；失败整体回滚。
   */
  transaction<T>(change: (client: SqlClient) => Promise<T>, pricingLock = false): Promise<T> { return this.database.transaction(async (client) => { if (pricingLock) await client.query('SELECT pg_advisory_xact_lock($1)', [GO_OPTIONS_LOCK]); await client.query('SELECT pg_advisory_xact_lock($1)', [metadataLock]); return change(client); }); }

  /**
   * 从现有渠道、元数据和价格推导模型界面状态，不读取凭证。
   * @param records 本次要展示的持久化或临时元数据。
   * @returns Go运行字段与确定性排序的模型记录。
   */
  async enrich(records: Input[]): Promise<Input[]> {
    const channels = (await this.database.query('SELECT id,name,type,status,models,group_names FROM channels ORDER BY id')).rows;
    const policies = (await this.database.query('SELECT * FROM models WHERE deleted_at IS NULL ORDER BY id')).rows.map(present);
    // 固定次数价命中ModelPrice时为1，其余启用模型与Go一样按token计费为0。
    const options = await readGoOptions(this.database, this.secrets);
    const fixedPrices = options.ModelPrice === undefined ? {} : object(JSON.parse(options.ModelPrice));
    const names = [...new Set(channels.flatMap((row) => row.models as string[]))].sort();
    /** exact→prefix→suffix→contains顺序与Go一致，同类按较小id优先。 */
    const policy = (name: string) => [0, 1, 3, 2].flatMap((rule) => policies.filter((row) => row.name_rule === rule && matches(row, name)))[0];
    /** 单个真实模型的可见性由适用元数据和启用路由决定。 */
    const statesByName = new Map<string, string>();
    const state = (name: string) => { if (statesByName.has(name)) return statesByName.get(name)!; const row = policy(name); const value = row && row.status !== 1 ? 'hidden' : channels.some((channel) => channel.status === 1 && (channel.models as string[]).includes(name)) ? 'visible' : 'unavailable'; statesByName.set(name, value); return value; };
    return records.map((source) => {
      const row = present(source);
      const configured = channels.filter((channel) => (channel.models as string[]).some((name) => matches(row, name)));
      const enabled = configured.filter((channel) => channel.status === 1);
      const matched = names.filter((name) => matches(row, name));
      const activeNames = [...new Set(enabled.flatMap((channel) => (channel.models as string[]).filter((name) => matches(row, name))))].sort();
      const states = matched.map(state);
      row.capabilities ??= []; row.has_metadata = Number(row.id) > 0; row.configured_channel_count = configured.length;
      row.square_state = row.name_rule === 0 ? state(String(row.model_name)) : !states.length ? row.status === 1 ? 'unavailable' : 'hidden' : states.every((value) => value === 'hidden') ? 'hidden' : states.every((value) => value === 'visible') ? 'visible' : states.some((value) => value === 'visible') ? 'partial' : 'unavailable';
      if (enabled.length) {
        row.bound_channels = enabled.map((channel) => ({ name: String(channel.name), type: Number(channel.type) })).sort((a, b) => a.name.localeCompare(b.name) || a.type - b.type);
        row.enable_groups = [...new Set(enabled.flatMap((channel) => channel.group_names as string[]))].sort();
        const endpointTypes = new Set<string>();
        for (const channel of enabled) { if ([1, 26, 45].includes(Number(channel.type))) endpointTypes.add('openai'); else if (channel.type === 24) { endpointTypes.add('gemini'); endpointTypes.add('openai'); } }
        // Go将实际匹配元数据中的端点对象键合并进协议集合，数组只作为保存格式。
        for (const name of activeNames) { const metadata = policy(name); if (typeof metadata?.endpoints === 'string' && metadata.endpoints.trim()) { const configuredEndpoints: unknown = JSON.parse(metadata.endpoints); if (configuredEndpoints && typeof configuredEndpoints === 'object' && !Array.isArray(configuredEndpoints)) for (const endpoint of Object.keys(configuredEndpoints)) endpointTypes.add(endpoint); } }
        if (endpointTypes.size) row.supported_endpoints = [...endpointTypes].sort();
        row.quota_types = [...new Set(activeNames.map((name) => Object.hasOwn(fixedPrices, name) ? 1 : 0))].sort();
      }
      if (row.name_rule !== 0 && activeNames.length) { row.matched_models = activeNames; row.matched_count = activeNames.length; }
      return row;
    });
  }

  /**
   * 模型分页/搜索，规则过滤在候选集上完成，临时渠道行不持久化。
   * @param query Go/前端查询对象。
   * @returns items/total/page/page_size/vendor_counts。
   */
  async models(query: Record<string, string>) {
    const page = pagination(query); if (!Number.isSafeInteger(page.offset)) throw new BadRequestException('Invalid pagination');
    if (query.square_state && !['visible', 'hidden', 'partial', 'unavailable'].includes(query.square_state)) throw new BadRequestException('Invalid model square state');
    const wanted = query.capabilities ? query.capabilities.split(',') : [];
    if (wanted.some((value) => !capabilities.includes(value))) throw new BadRequestException('Invalid model capabilities');
    let records = (await this.database.query('SELECT m.* FROM models m WHERE deleted_at IS NULL ORDER BY id DESC')).rows.map(present);
    const keyword = (query.keyword ?? '').toLowerCase();
    records = records.filter((row) => !keyword || [row.model_name, row.description, row.tags].some((value) => String(value).toLowerCase().includes(keyword)));
    if (query.vendor) {
      if (/^\d+$/.test(query.vendor)) records = records.filter((row) => row.vendor_id === Number(query.vendor));
      else { const vendors = (await this.database.query('SELECT id FROM vendors WHERE deleted_at IS NULL AND name ILIKE $1', [`%${query.vendor}%`])).rows.map((row) => Number(row.id)); records = records.filter((row) => vendors.includes(Number(row.vendor_id))); }
    }
    /** status/sync过滤沿用Go别名；非法字符串表示不筛选。 */
    const filter = (raw: string | undefined, yes: string, no: string) => raw === yes ? 1 : raw === no ? 0 : raw && /^-?\d+$/.test(raw) ? Number(raw) : undefined;
    const status = filter(query.status?.trim().toLowerCase(), 'enabled', 'disabled');
    const sync = filter(query.sync_official?.trim().toLowerCase(), 'yes', 'no');
    if (status !== undefined) records = records.filter((row) => row.status === status);
    if (sync !== undefined) records = records.filter((row) => row.sync_official === sync);
    if (query.include_channel_models === 'true' && status === undefined && sync === undefined && (!query.vendor || query.vendor === '0')) {
      const exact = new Set((await this.database.query('SELECT model_name FROM models WHERE deleted_at IS NULL AND name_rule=0')).rows.map((row) => String(row.model_name)));
      const names = (await this.database.query('SELECT DISTINCT unnest(models) AS name FROM channels ORDER BY name')).rows.map((row) => String(row.name));
      for (const name of names) if (!exact.has(name) && (!keyword || name.toLowerCase().includes(keyword))) records.push({ id: 0, model_name: name, name_rule: 0, status: 0, sync_official: 0, created_time: 0, updated_time: 0, capabilities: [] });
    }
    if (wanted.length) records = records.filter((row) => wanted.some((value) => (row.capabilities as string[] | null)?.includes(value)));
    if (query.square_state) records = (await this.enrich(records)).filter((row) => row.square_state === query.square_state);
    const counts = (await this.database.query('SELECT vendor_id,count(*)::int AS count FROM models WHERE deleted_at IS NULL GROUP BY vendor_id')).rows;
    return { items: query.square_state ? records.slice(page.offset, page.offset + page.page_size) : await this.enrich(records.slice(page.offset, page.offset + page.page_size)), total: records.length, page: page.page, page_size: page.page_size, vendor_counts: Object.fromEntries(counts.map((row) => [row.vendor_id, row.count])) };
  }

  /** @param modelId 已验证主键。 @returns Go富化后的元数据；不存在时404。 */
  async model(modelId: number) { const row = await this.database.repository(CatalogModelEntity).findOneBy({ id: modelId }); if (!row) throw new NotFoundException('Model not found'); return (await this.enrich([row]))[0]; }

  /**
   * 保存已校验元数据；所有引用校验和写入同一串行事务。
   * @param input 外部JSON。
   * @param update true表示PUT，false表示POST。
   * @param statusOnly 仅改可见性，保留其它字段。
   * @returns 已保存元数据，不透传未知字段。
   */
  async saveModel(input: unknown, update: boolean, statusOnly = false) {
    const body = object(input);
    const row = await this.transaction(async (client) => {
      const old = update ? (await client.query('SELECT * FROM models WHERE id=$1 AND deleted_at IS NULL FOR UPDATE', [integer(body.id, 0, 1)])).rows[0] : undefined;
      if (update && !old) throw new NotFoundException('Model not found');
      if (statusOnly) return (await client.query('UPDATE models SET status=$2 WHERE id=$1 RETURNING *', [old!.id, integer(body.status, 0, 0, 1)])).rows[0]!;
      const fields = modelInput(body, old); await assertVendor(client, Number(fields.vendor_id));
      const now = Math.floor(Date.now() / 1000);
      const values = [fields.model_name, fields.description, fields.icon, fields.tags, fields.capabilities === null ? null : JSON.stringify(fields.capabilities), fields.vendor_id, fields.endpoints, fields.status, fields.sync_official, fields.name_rule, now];
      if (update) return (await client.query('UPDATE models SET model_name=$1,description=$2,icon=$3,tags=$4,capabilities=$5::jsonb,vendor_id=$6,endpoints=$7,status=$8,sync_official=$9,name_rule=$10,updated_time=$11 WHERE id=$12 RETURNING *', [...values, old!.id])).rows[0]!;
      return (await client.query('INSERT INTO models(model_name,description,icon,tags,capabilities,vendor_id,endpoints,status,sync_official,name_rule,created_time,updated_time) VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,$11,$11) RETURNING *', values)).rows[0]!;
    });
    return (await this.enrich([row]))[0];
  }

  /**
   * 原子软删除元数据，并按显式选项移除渠道模型和价格；不删除历史日志/账务。
   * @param ids 待删除ID，集合重复会拒绝。
   * @param removeChannels 是否从所有渠道移除精确名称。
   * @param removePricing 是否删除价格，控制器必须先验证root。
   * @returns Go ModelDeleteResult。
   */
  async deleteModels(ids: unknown, removeChannels: boolean, removePricing: boolean) {
    if (Array.isArray(ids) && ids.length > 1000) throw new BadRequestException('select between 1 and 1000 models');
    const selected = selection(Array.isArray(ids) ? [...new Set(ids)] : ids);
    return this.transaction(async (client) => {
      const rows = (await client.query('SELECT * FROM models WHERE id=ANY($1::bigint[]) AND deleted_at IS NULL ORDER BY id FOR UPDATE', [selected])).rows;
      if (rows.length !== selected.length) throw new ConflictException('selected models changed; reload before deleting');
      if (removeChannels && rows.some((row) => row.name_rule !== 0)) throw new BadRequestException('only exact-match models can be removed from channels');
      const names = rows.map((row) => String(row.model_name)); let updatedChannels = 0;
      if (removeChannels) {
        const channels = (await client.query('SELECT id,models FROM channels ORDER BY id FOR UPDATE')).rows;
        for (const channel of channels) {
          const remaining = (channel.models as string[]).filter((name) => !names.includes(name.trim()));
          if (remaining.length !== (channel.models as string[]).length) { await client.query('UPDATE channels SET models=$2 WHERE id=$1', [channel.id, remaining]); updatedChannels++; }
        }
      }
      if (removePricing) {
        // 与Go设置写入遵循同一锁顺序，损坏JSON/密文必须整体回滚，不能只清一半价格。
        const options = await readGoOptions(client, this.secrets);
        const changed: Record<string, string> = {};
        for (const key of ['AudioCompletionRatio', 'AudioRatio', 'CacheRatio', 'CompletionRatio', 'CreateCacheRatio', 'ImageRatio', 'ModelPrice', 'ModelRatio', 'billing_setting.billing_expr', 'billing_setting.billing_mode', 'billing_setting.plugin_billing_expr']) {
          if (options[key] === undefined) continue;
          let map: Input; try { map = object(JSON.parse(options[key])); } catch { throw new BadRequestException('Invalid stored model pricing map'); }
          let dirty = false;
          for (const name of Object.keys(map)) if (names.includes(name) || key === 'billing_setting.plugin_billing_expr' && name.includes('::') && names.includes(name.slice(name.indexOf('::') + 2))) { delete map[name]; dirty = true; }
          if (dirty) changed[key] = JSON.stringify(map, (_key, value: unknown) => { if (typeof value === 'number' && !Number.isFinite(value)) throw new BadRequestException('Invalid stored model pricing map'); return value; });
        }
        await writeGoOptions(client, this.secrets, changed);
        await client.query('DELETE FROM model_prices WHERE model_name=ANY($1::text[])', [names]);
      }
      await client.query('UPDATE models SET deleted_at=now() WHERE id=ANY($1::bigint[])', [selected]);
      return { deleted_count: rows.length, updated_channels: updatedChannels };
    }, removePricing);
  }

  /** @returns 已配置且没有精确元数据的名称，与Go GetMissingModels一致。 */
  async missing() { return (await this.database.query('SELECT DISTINCT unnest(c.models) AS name FROM channels c WHERE status=1 EXCEPT SELECT model_name FROM models WHERE deleted_at IS NULL ORDER BY name')).rows.map((row) => String(row.name)); }

  /** @param days 最近天数，Go默认7且上限30。 @returns 模型广场的实际请求/token统计。 */
  async squareUsage(days: string | undefined) {
    const rawDays = days ?? '7'; if (!['1', '7', '30'].includes(rawDays)) throw new BadRequestException('Invalid model square order setting');
    const metadata = (await this.database.query('SELECT * FROM models WHERE deleted_at IS NULL ORDER BY id')).rows.map(present);
    const names = (await this.database.query('SELECT DISTINCT unnest(models) AS name FROM channels WHERE status=1 ORDER BY name')).rows.map((row) => String(row.name));
    const concrete = names.map((name) => {
      const policy = [0, 1, 3, 2].flatMap((rule) => metadata.filter((row) => row.name_rule === rule && matches(row, name)))[0];
      return { ...(policy ?? {}), model_name: name, name_rule: 0, id: policy?.id ?? 0, capabilities: policy?.capabilities ?? [], status: policy?.status ?? 1 };
    });
    const rows = (await this.enrich(concrete)).filter((row) => row.square_state === 'visible');
    const usage = (await this.database.query('SELECT model_name,count(*)::text AS requests,sum(prompt_tokens::bigint+completion_tokens::bigint)::text AS tokens FROM usage_logs WHERE created_at >= $1 AND type=2 GROUP BY model_name', [Math.floor(Date.now() / 1000) - Number(rawDays) * 86400])).rows;
    const vendors = (await this.database.query('SELECT id,name,icon FROM vendors WHERE deleted_at IS NULL')).rows;
    return rows.map((row) => { const stats = usage.find((value) => value.model_name === row.model_name); const vendor = vendors.find((value) => Number(value.id) === row.vendor_id); return { model_name: row.model_name, ...(row.icon ? { icon: row.icon } : {}), ...(vendor?.name ? { vendor_name: vendor.name } : {}), ...(vendor?.icon ? { vendor_icon: vendor.icon } : {}), requests: Number(stats?.requests ?? 0), tokens: Number(stats?.tokens ?? 0) }; });
  }

  /** @param type 可选预填类型。 @returns 真实预填组，保持items JSON原类型。 */
  async prefill(type?: string) { return (await this.database.query(`SELECT * FROM prefill_groups WHERE deleted_at IS NULL ${type ? 'AND type=$1' : ''} ORDER BY updated_time DESC,id DESC`, type ? [type] : [])).rows.map(present); }
  /** @param input 预填表单。 @param update 是否更新。 @returns 已提交记录。 */
  async savePrefill(input: unknown, update: boolean) {
    const body = object(input);
    return this.transaction(async (client) => {
      const old = update ? (await client.query('SELECT * FROM prefill_groups WHERE id=$1 AND deleted_at IS NULL FOR UPDATE', [integer(body.id, 0, 1)])).rows[0] : undefined;
      if (update && !old) throw new NotFoundException('Group not found');
      const name = string(body, 'name', old?.name as string | undefined, 64); const type = string(body, 'type', old?.type as string | undefined, 32);
      const items = body.items === undefined ? old?.items ?? null : body.items;
      if (items !== null && typeof items !== 'string' && !(Array.isArray(items) && items.every((value) => typeof value === 'string'))) throw new BadRequestException('Invalid prefill items');
      const description = string(body, 'description', old?.description as string | undefined ?? '', 255); const now = Math.floor(Date.now() / 1000);
      const values = [name, type, JSON.stringify(items), description, now];
      return present((await client.query(update ? 'UPDATE prefill_groups SET name=$1,type=$2,items=$3::jsonb,description=$4,updated_time=$5 WHERE id=$6 RETURNING *' : 'INSERT INTO prefill_groups(name,type,items,description,created_time,updated_time) VALUES($1,$2,$3::jsonb,$4,$5,$5) RETURNING *', update ? [...values, old!.id] : values)).rows[0]!);
    });
  }
  /** @param id 预填主键。 @returns 删除完成，无财务副作用。 */
  async deletePrefill(id: number) { const result = await this.database.query('UPDATE prefill_groups SET deleted_at=now() WHERE id=$1 AND deleted_at IS NULL', [id]); if (!result.rowCount) throw new NotFoundException('Group not found'); return null; }
}
