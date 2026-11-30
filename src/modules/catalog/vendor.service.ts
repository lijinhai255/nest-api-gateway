import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { integer, object, pagination, string, type Input } from '../../common/input.js';
import { CatalogVendorEntity } from '../../infrastructure/database/entities/catalog.entities.js';
import { CatalogService } from './catalog.service.js';
import { conflict, present, selection, vendorVersion, version, type SqlClient } from './catalog.helpers.js';

/** Go供应商CRUD、引用保护及预览后批量分配/合并/删除。 */
@Injectable()
export class VendorService {
  /** @param catalog 共享元数据事务锁和唯一数据库。 */
  constructor(private readonly catalog: CatalogService) {}
  /** @param client 可选事务连接。 @returns 活跃供应商及实际模型引用数。 */
  async records(client: SqlClient = this.catalog.database) {
    return (await client.query('SELECT v.*,(SELECT count(*)::int FROM models m WHERE m.vendor_id=v.id AND m.deleted_at IS NULL) AS model_count FROM vendors v WHERE v.deleted_at IS NULL ORDER BY v.id')).rows.map((raw) => { const row = present(raw); row.version = vendorVersion(row); return row; });
  }
  /** @param query 分页、keyword和linked/unlinked查询。 @returns Go分页信封data。 */
  async list(query: Record<string, string>) {
    const page = pagination(query); let rows = (await this.records()).reverse();
    if (query.keyword) rows = rows.filter((row) => [row.name, row.description].some((value) => String(value).toLowerCase().includes(query.keyword!.toLowerCase())));
    if (query.association === 'linked') rows = rows.filter((row) => Number(row.model_count) > 0);
    if (query.association === 'unlinked') rows = rows.filter((row) => Number(row.model_count) === 0);
    return { items: rows.slice(page.offset, page.offset + page.page_size), total: rows.length, page: page.page, page_size: page.page_size };
  }
  /** @param id 已验证主键。 @returns 供应商和并发版本。 */
  async get(id: number) { const exists = await this.catalog.database.repository(CatalogVendorEntity).findOneBy({ id }); if (!exists) throw new NotFoundException('Vendor not found'); return (await this.records()).find((row) => row.id === id)!; }
  /**
   * 保存供应商metadata；提交version时必须匹配，禁止静默覆盖并发修改。
   * @param input 名称、description/icon及可选version。
   * @param update 是否PUT。
   * @returns 保存后的Go供应商对象。
   */
  async save(input: unknown, update: boolean) {
    const body = object(input);
    return this.catalog.transaction(async (client) => {
      const old = update ? (await client.query('SELECT * FROM vendors WHERE id=$1 AND deleted_at IS NULL FOR UPDATE', [integer(body.id, 0, 1)])).rows[0] : undefined;
      if (update && !old) throw new NotFoundException('Vendor not found');
      if (old && body.version && body.version !== vendorVersion(present(old))) throw conflict();
      const name = string(body, 'name', undefined, 256).trim(); const icon = string(body, 'icon', '', 256).trim();
      if ([...name].length > 128 || [...icon].length > 128) throw new BadRequestException('vendor name and icon must not exceed 128 characters');
      if (!name) throw new BadRequestException('vendor name is required');
      const description = string(body, 'description', '', 1000000); const now = Math.floor(Date.now() / 1000);
      if ((await client.query('SELECT id FROM vendors WHERE deleted_at IS NULL AND lower(trim(name))=lower($1) AND id<>$2', [name, old?.id ?? 0])).rowCount) throw new BadRequestException('vendor name already exists');
      const saved = (await client.query(update ? 'UPDATE vendors SET name=$1,icon=$2,description=$3,updated_time=$4 WHERE id=$5 RETURNING *' : 'INSERT INTO vendors(name,icon,description,status,created_time,updated_time) VALUES($1,$2,$3,1,$4,$4) RETURNING *', update ? [name, icon, description, now, old!.id] : [name, icon, description, now])).rows[0]!;
      const row = present(saved); row.model_count = Number((await client.query('SELECT count(*)::int AS count FROM models WHERE vendor_id=$1 AND deleted_at IS NULL', [row.id])).rows[0]!.count); row.version = vendorVersion(row); return row;
    });
  }
  /**
   * 在同一事务快照内构造Go操作预览，不持久化任何变化。
   * @param input action与显式ID集合。
   * @param client 可选共享QueryRunner。
   * @returns sources/target/models/version。
   */
  async preview(input: unknown, client: SqlClient = this.catalog.database) {
    const body = object(input); const action = string(body, 'action');
    if (!['assign', 'merge', 'delete'].includes(action)) throw new BadRequestException('unsupported vendor operation');
    const ids = selection(action === 'assign' ? body.model_ids : body.vendor_ids);
    const targetId = integer(body.target_vendor_id, 0);
    const vendors = await this.records(client);
    const target = action === 'delete' || targetId === 0 ? null : vendors.find((row) => row.id === targetId) ?? null;
    if (action === 'merge' && targetId === 0) throw new BadRequestException('select a saved target vendor');
    if (action !== 'delete' && targetId !== 0 && !target) throw conflict('target vendor does not exist');
    if (action === 'merge' && ids.includes(targetId)) throw new BadRequestException('target vendor cannot also be a source');
    let sources = action === 'assign' ? [] : vendors.filter((row) => ids.includes(Number(row.id)));
    if (action !== 'assign' && sources.length !== ids.length) throw conflict('source vendor does not exist');
    const models = (await client.query(`SELECT * FROM models WHERE deleted_at IS NULL AND ${action === 'assign' ? 'id' : 'vendor_id'}=ANY($1::bigint[]) ORDER BY id`, [ids])).rows.map(present);
    if (action === 'assign' && models.length !== ids.length) throw conflict('a selected model no longer exists');
    if (action === 'assign') sources = vendors.filter((row) => models.some((model) => model.vendor_id === row.id));
    if (action === 'delete' && models.length) {
      const counts: Record<string, number> = {}; for (const row of models) counts[String(row.vendor_id)] = (counts[String(row.vendor_id)] ?? 0) + 1;
      throw new ConflictException({ success: false, code: 'VENDOR_REFERENCED', message: 'vendors are still referenced by models; transfer or clear their assignments first', reference_counts: counts });
    }
    const preview = { action, sources, target, models: models.map((row) => ({ id: row.id, model_name: row.model_name, name_rule: row.name_rule, vendor_id: row.vendor_id, vendor_name: vendors.find((vendor) => vendor.id === row.vendor_id)?.name ?? '', updated_time: row.updated_time })), version: '' };
    preview.version = version([preview, models]); return preview;
  }
  /**
   * 重建并校验整个预览版本后原子应用，任一冲突不写入任何模型/供应商。
   * @param input 原选择和expected_version，普通批量操作必需。
   * @param singleDelete 单条DELETE沿用Go无需先预览，但仍保护引用。
   * @returns 更新模型ID和软删除供应商ID。
   */
  async apply(input: unknown, singleDelete = false) {
    const body = object(input); if (!singleDelete && !body.expected_version) throw conflict();
    return this.catalog.transaction(async (client) => {
      const preview = await this.preview(body, client);
      if (body.expected_version && body.expected_version !== preview.version) throw conflict();
      const target = preview.action === 'delete' ? 0 : Number(preview.target?.id ?? 0);
      const updated = preview.models.filter((row) => row.vendor_id !== target).map((row) => Number(row.id));
      if (updated.length) await client.query('UPDATE models SET vendor_id=$2,updated_time=$3 WHERE id=ANY($1::bigint[])', [updated, target, Math.floor(Date.now() / 1000)]);
      const deleted = ['merge', 'delete'].includes(preview.action) ? preview.sources.map((row) => Number(row.id)) : [];
      if (deleted.length) await client.query('UPDATE vendors SET deleted_at=now() WHERE id=ANY($1::bigint[])', [deleted]);
      return { updated_models: updated, deleted_vendors: deleted };
    });
  }
}
