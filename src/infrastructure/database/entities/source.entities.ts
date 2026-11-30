import { EntitySchema } from 'typeorm';
import { bigintColumn } from './scalars.js';

/** GoImportEntity记录只读快照指纹与逐表行数，不保存任何明文来源内容。 */
export const GoImportEntity = new EntitySchema<Record<string, unknown>>({ name: 'GoImport', tableName: 'go_imports', columns: {
  fingerprint: { type: 'text', primary: true }, source_counts: { type: 'jsonb' }, imported_at: { type: 'timestamptz', default: () => 'now()' },
} });
/** GoSourceEntity仅存加密的原始行，不能参与认证或返回浏览器。 */
export const GoSourceEntity = new EntitySchema<Record<string, unknown>>({ name: 'GoSourceRow', tableName: 'go_source_rows', columns: {
  source_table: { type: 'text', primary: true }, ordinal: { type: 'integer', primary: true }, row_ciphertext: { type: 'text' },
} });
/** GoQuotaEntity保留Go原聚合维度，供历史仪表盘与新流水分别聚合。 */
export const GoQuotaEntity = new EntitySchema<Record<string, unknown>>({ name: 'GoQuotaData', tableName: 'go_quota_data', columns: {
  id: bigintColumn({ primary: true }), user_id: bigintColumn(), token_id: bigintColumn({ default: 0 }), username: { type: 'text', default: '' }, node_name: { type: 'text', default: '' }, use_group: { type: 'text', default: 'default' }, channel_id: bigintColumn({ default: 0 }), created_at: bigintColumn(), model_name: { type: 'text', default: '' }, token_used: bigintColumn({ default: 0 }), count: bigintColumn({ default: 0 }), quota: bigintColumn({ default: 0 }), cache_read_tokens: bigintColumn({ default: 0 }), cache_creation_tokens: bigintColumn({ default: 0 }),
} });
/** GoPerformanceEntity保留Go采集器累计计数，不从历史耗时推算未知TTFT。 */
export const GoPerformanceEntity = new EntitySchema<Record<string, unknown>>({ name: 'GoPerformance', tableName: 'go_perf_metrics', columns: {
  id: bigintColumn({ primary: true }), group_name: { type: 'text' }, bucket_ts: bigintColumn(), model_name: { type: 'text' }, ttft_count: bigintColumn({ default: 0 }), ttft_sum_ms: bigintColumn({ default: 0 }), generation_ms: bigintColumn({ default: 0 }), output_tokens: bigintColumn({ default: 0 }), request_count: bigintColumn({ default: 0 }), success_count: bigintColumn({ default: 0 }), total_latency_ms: bigintColumn({ default: 0 }),
} });
