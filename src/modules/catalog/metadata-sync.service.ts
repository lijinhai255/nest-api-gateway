import { BadGatewayException, BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { object, string, integer, type Input } from '../../common/input.js';
import { CatalogService } from './catalog.service.js';
import { VendorService } from './vendor.service.js';
import { metadataFields, modelInput, present, version, type SqlClient } from './catalog.helpers.js';

/** 有真实网络来源和选择性应用的官方元数据同步，不把本地表假装上游目录。 */
@Injectable()
export class MetadataSyncService {
  /** @param catalog 元数据事务入口。 @param vendors 真实供应商记录。 */
  constructor(private readonly catalog: CatalogService, private readonly vendors: VendorService) {}

  /**
   * 获取固定目录的JSON，限制重定向/超时/体积，失败不得产生同步写入。
   * @param url 部署配置和固定协议路径形成的地址。
   * @returns 实际上游数组。
   */
  private async fetchRows(url: string): Promise<Input[]> {
    try {
      const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15000) });
      if (!response.ok || !response.body) { await response.body?.cancel(); throw new Error('Source unavailable'); }
      const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let bytes = 0;
      try { while (true) { const chunk = await reader.read(); if (chunk.done) break; bytes += chunk.value.byteLength; if (bytes > 10 * 1024 * 1024) throw new Error('Metadata exceeds size limit'); chunks.push(chunk.value); } }
      finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
      const parsed = object(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      if (parsed.success !== true || !Array.isArray(parsed.data) || parsed.data.length > 50000) throw new Error('Invalid source envelope');
      return parsed.data.map(object);
    } catch { throw new BadGatewayException('Official metadata source could not be fetched or validated'); }
  }

  /**
   * 根据Go目录路径和语言读取实际上游；URL不能来自HTTP body/query。
   * @param rawLocale zh/en/ja，空或zh-cn归一为zh。
   * @returns 规范来源版本、模型和供应商。
   */
  async source(rawLocale = '') {
    const locale = ['', 'zh', 'zh-cn'].includes(rawLocale.trim().toLowerCase()) ? 'zh' : rawLocale.trim().toLowerCase();
    if (!['zh', 'en', 'ja'].includes(locale)) throw new BadRequestException('unsupported metadata language');
    let base: URL; try { base = new URL(process.env.SYNC_UPSTREAM_BASE ?? 'https://basellm.github.io/llm-metadata'); } catch { throw new BadRequestException('Invalid metadata source configuration'); }
    const hosts = (process.env.METADATA_SYNC_ALLOWED_HOSTS ?? 'basellm.github.io').split(',').map((host) => host.trim().toLowerCase());
    if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash || !hosts.includes(base.hostname.toLowerCase())) throw new BadRequestException('Invalid metadata source configuration');
    const modelsURL = `${base.href.replace(/\/+$/u, '')}/api/i18n/${locale}/newapi/models.json`;
    const vendorsURL = `${base.href.replace(/\/+$/u, '')}/api/i18n/${locale}/newapi/vendors.json`;
    const [modelRows, vendorRows] = await Promise.all([this.fetchRows(modelsURL), this.fetchRows(vendorsURL)]);
    const models = new Map<string, Input>(); const vendors = new Map<string, Input>();
    for (const row of vendorRows) {
      const name = string(row, 'name', '', 128).trim(); if (!name) continue;
      vendors.set(name, { name, description: string(row, 'description', '', 1000000), icon: string(row, 'icon', '', 128), status: integer(row.status, 1, 0, 1) });
    }
    for (const row of modelRows) {
      const name = string(row, 'model_name', '', 128); if (!name.trim()) continue;
      if (models.has(name)) throw new BadGatewayException('Duplicate upstream model');
      const endpoint = row.endpoints === null || row.endpoints === undefined ? '' : typeof row.endpoints === 'string' ? row.endpoints : JSON.stringify(row.endpoints);
      const normalized = modelInput({ model_name: name, description: row.description, icon: row.icon, tags: row.tags, name_rule: row.name_rule, status: row.status, endpoints: endpoint });
      models.set(name, { description: normalized.description, icon: normalized.icon, tags: normalized.tags, vendor: string(row, 'vendor_name', '', 128).trim(), endpoints: normalized.endpoints, name_rule: normalized.name_rule, status: normalized.status });
    }
    const source = { locale, models_url: modelsURL, vendors_url: vendorsURL, version: version([locale, [...models].sort(([a], [b]) => a.localeCompare(b)), [...vendors].sort(([a], [b]) => a.localeCompare(b))]) };
    return { source, models, vendors };
  }

  /**
   * 构造来自当前数据库和真实上游的候选差异。
   * @param upstream 本次已校验的真实目录。
   * @param client 可选元数据事务连接，用于应用前重建版本。
   * @returns Go MetadataSyncPreview。
   */
  private async candidates(upstream: Awaited<ReturnType<MetadataSyncService['source']>>, client: SqlClient = this.catalog.database) {
    const locals = (await client.query('SELECT * FROM models WHERE deleted_at IS NULL ORDER BY id')).rows.map(present);
    const vendors = await this.vendors.records(client);
    const siteNames = new Set([...locals.map((row) => String(row.model_name)), ...(await client.query('SELECT DISTINCT unnest(models) AS name FROM channels WHERE status=1')).rows.map((row) => String(row.name))]);
    const names = [...new Set([...siteNames, ...upstream.models.keys()])].sort();
    const candidates = names.map((name) => {
      const local = locals.find((row) => row.model_name === name); const up = upstream.models.get(name);
      const localVendor = vendors.find((row) => row.id === local?.vendor_id);
      const matchedVendor = up ? vendors.find((row) => String(row.name).trim().toLowerCase() === String(up.vendor).trim().toLowerCase()) : undefined;
      const candidate: Input = { model_name: name, kind: 'create', scope: siteNames.has(name) ? 'site' : 'catalog', record_version: '', fields: [] };
      if (!up) { candidate.kind = 'missing_upstream'; return candidate; }
      candidate.upstream = up; candidate.record_version = version([local ?? null, localVendor ?? null, matchedVendor ?? null]);
      if (local?.sync_official === 0) { candidate.kind = 'blocked'; return candidate; }
      if (up.vendor && !matchedVendor) { if (!upstream.vendors.has(String(up.vendor))) { candidate.kind = 'missing_vendor'; return candidate; } candidate.vendor_to_create = up.vendor; }
      const values = { description: local?.description ?? '', icon: local?.icon ?? '', tags: local?.tags ?? '', vendor: localVendor?.name ?? '', endpoints: local?.endpoints ?? '', name_rule: local?.name_rule ?? 0, status: local?.status ?? 0 } as Input;
      candidate.fields = metadataFields.filter((field) => !local || values[field] !== up[field]).map((field) => ({ field, local: values[field], upstream: up[field] }));
      if (local) candidate.kind = (candidate.fields as unknown[]).length ? 'update' : 'unchanged';
      return candidate;
    });
    return { source: upstream.source, candidates };
  }
  /** @param locale 请求语言。 @returns 真实差异预览，不写数据库。 */
  async preview(locale?: string) { return this.candidates(await this.source(locale)); }

  /**
   * 重新获取来源并校验source_version/每记录version，整个选择集先验证再写入。
   * @param input 前端预览后明确选择的字段与创建标识。
   * @returns 实际创建模型/供应商与更新选择；任何失败全部回滚。
   */
  async apply(input: unknown) {
    const body = object(input);
    if (!Array.isArray(body.selections) || body.selections.length < 1 || body.selections.length > 1000 || !body.source_version) throw new BadRequestException('Preview and select metadata changes before applying');
    const upstream = await this.source(string(body, 'locale', ''));
    if (body.source_version !== upstream.source.version) throw new ConflictException('Upstream metadata changed; preview again');
    return this.catalog.transaction(async (client) => {
      const preview = await this.candidates(upstream, client);
      const selections = (body.selections as unknown[]).map((value) => { const row = object(value); return { model_name: row.model_name, record_version: row.record_version, create: row.create, fields: row.fields === undefined && row.create === true ? [] : row.fields } as Input; }); const seen = new Set<string>();
      for (const entry of selections) {
        const name = string(entry, 'model_name'); const candidate = preview.candidates.find((row) => row.model_name === name);
        if (seen.has(name) || typeof entry.create !== 'boolean' || !Array.isArray(entry.fields) || entry.fields.some((field) => !metadataFields.includes(field))) throw new BadRequestException('invalid or duplicate model selection'); seen.add(name);
        if (!entry.record_version || entry.record_version !== candidate?.record_version) throw new ConflictException('metadata changed; preview again before applying');
        if (!candidate || ['blocked', 'missing_vendor', 'missing_upstream'].includes(String(candidate.kind))) throw new BadRequestException('Selected model cannot be synchronized');
        if (entry.create !== (candidate.kind === 'create')) throw new ConflictException('metadata changed; preview again before applying');
        if (!entry.create && !entry.fields.length) throw new BadRequestException('select fields to update');
      }
      const result: { created_models: string[]; updated_models: Input[]; created_vendors: string[] } = { created_models: [], updated_models: [], created_vendors: [] };
      for (const entry of selections) {
        const name = String(entry.model_name); const values = upstream.models.get(name)!;
        const fields = (entry.create ? metadataFields : entry.fields) as string[];
        const patch: Input = {};
        for (const field of fields) if (field !== 'vendor') patch[field] = values[field];
        if (fields.includes('vendor')) {
          let vendorId = 0; const vendorName = String(values.vendor);
          if (vendorName) {
            let vendor = (await client.query('SELECT id FROM vendors WHERE deleted_at IS NULL AND lower(trim(name))=lower($1)', [vendorName])).rows[0];
            if (!vendor) {
              const source = upstream.vendors.get(vendorName); if (!source) throw new BadRequestException('upstream vendor not found');
              const now = Math.floor(Date.now() / 1000);
              vendor = (await client.query('INSERT INTO vendors(name,description,icon,status,created_time,updated_time) VALUES($1,$2,$3,1,$4,$4) RETURNING id', [vendorName, source.description, source.icon, now])).rows[0]!; result.created_vendors.push(vendorName);
            }
            vendorId = Number(vendor.id);
          }
          patch.vendor_id = vendorId;
        }
        const now = Math.floor(Date.now() / 1000);
        if (entry.create) {
          await client.query('INSERT INTO models(model_name,description,icon,tags,vendor_id,endpoints,name_rule,status,sync_official,created_time,updated_time,capabilities) VALUES($1,$2,$3,$4,$5,$6,$7,$8,1,$9,$9,\'[]\'::jsonb)', [name, patch.description, patch.icon, patch.tags, patch.vendor_id ?? 0, patch.endpoints, patch.name_rule, patch.status, now]); result.created_models.push(name);
        } else {
          const entries = Object.entries(patch); const parameters = entries.map(([, value]) => value);
          await client.query(`UPDATE models SET ${entries.map(([field], index) => `${field}=$${index + 1}`).join(',')},updated_time=$${entries.length + 1} WHERE model_name=$${entries.length + 2} AND deleted_at IS NULL`, [...parameters, now, name]); result.updated_models.push(entry);
        }
      }
      return result;
    });
  }
}
