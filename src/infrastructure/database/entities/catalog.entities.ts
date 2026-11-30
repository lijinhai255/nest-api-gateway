import { EntitySchema } from 'typeorm';
import { bigintColumn } from './scalars.js';

/** CatalogModelEntity 保留Go原字段和vendor_id=0哨兵；此逻辑引用不自动生成FK或级联删除。 */
export const CatalogModelEntity = new EntitySchema<Record<string, unknown>>({ name: 'CatalogModel', tableName: 'models', columns: {
  id: bigintColumn({ primary: true, generated: 'increment' }), model_name: { type: 'varchar', length: 128 },
  description: { type: 'text', default: '' }, icon: { type: 'varchar', length: 128, default: '' }, tags: { type: 'varchar', length: 255, default: '' },
  capabilities: { type: 'jsonb', nullable: true }, vendor_id: bigintColumn({ default: 0 }), endpoints: { type: 'text', default: '' },
  status: { type: 'integer', default: 1 }, sync_official: { type: 'integer', default: 1 }, name_rule: { type: 'integer', default: 0 },
  created_time: bigintColumn(), updated_time: bigintColumn(), deleted_at: { type: 'timestamptz', nullable: true, deleteDate: true },
} });
/** CatalogVendorEntity 对应导入的Go供应商元数据，不建立指向历史账务的关系。 */
export const CatalogVendorEntity = new EntitySchema<Record<string, unknown>>({ name: 'CatalogVendor', tableName: 'vendors', columns: {
  id: bigintColumn({ primary: true, generated: 'increment' }), name: { type: 'varchar', length: 128 }, description: { type: 'text', default: '' }, icon: { type: 'varchar', length: 128, default: '' },
  status: { type: 'integer', default: 1 }, created_time: bigintColumn(), updated_time: bigintColumn(), deleted_at: { type: 'timestamptz', nullable: true, deleteDate: true },
} });
/** CatalogPrefillEntity 直接存JSON数组或字符串，输出不二次编码为JSON文本。 */
export const CatalogPrefillEntity = new EntitySchema<Record<string, unknown>>({ name: 'CatalogPrefill', tableName: 'prefill_groups', columns: {
  id: bigintColumn({ primary: true, generated: 'increment' }), name: { type: 'varchar', length: 64 }, type: { type: 'varchar', length: 32 }, items: { type: 'jsonb', nullable: true }, description: { type: 'varchar', length: 255, default: '' },
  created_time: bigintColumn(), updated_time: bigintColumn(), deleted_at: { type: 'timestamptz', nullable: true, deleteDate: true },
} });
/** catalogEntities 由root统一追加到唯一DataSource实体列表，模块不能自行创建第二个池。 */
export const catalogEntities = [CatalogModelEntity, CatalogVendorEntity, CatalogPrefillEntity];
