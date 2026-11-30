import type { SchemaObject } from '@nestjs/swagger';

/** performanceSummarySchema 是 Go Summary 的三字段契约，无健康样本时整个对象为null。 */
const performanceSummarySchema: SchemaObject = { type: 'object', nullable: true, required: ['avg_latency_ms', 'success_rate', 'avg_tps'], properties: { avg_latency_ms: { type: 'integer' }, success_rate: { type: 'number' }, avg_tps: { type: 'number' } } };
/** successPointSchema 表示非空小时的成功百分比，不填补缺失小时。 */
const successPointSchema: SchemaObject = { type: 'object', required: ['ts', 'success_rate'], properties: { ts: { type: 'integer' }, success_rate: { type: 'number' } } };
/** bucketSchema 与Go BucketPoint完全同名；TTFT无观测时按原协议为0。 */
const bucketSchema: SchemaObject = { type: 'object', required: ['ts', 'avg_ttft_ms', 'avg_latency_ms', 'success_rate', 'avg_tps'], properties: { ts: { type: 'integer' }, avg_ttft_ms: { type: 'integer' }, avg_latency_ms: { type: 'integer' }, success_rate: { type: 'number' }, avg_tps: { type: 'number' } } };
/** summaryResponseSchema 对应 Go SummaryAllResult，recent map按omitempty可省略。 */
export const summaryResponseSchema: SchemaObject = { type: 'object', required: ['success', 'data'], properties: { success: { type: 'boolean' }, data: { type: 'object', required: ['summary', 'models', 'window_start', 'window_end'], properties: {
  summary: performanceSummarySchema, window_start: { type: 'integer' }, window_end: { type: 'integer' },
  models: { type: 'array', items: { type: 'object', required: ['model_name', 'avg_latency_ms', 'success_rate', 'avg_tps'], properties: { model_name: { type: 'string' }, avg_latency_ms: { type: 'integer' }, success_rate: { type: 'number' }, avg_tps: { type: 'number' }, recent_success_series: { type: 'array', items: successPointSchema } } } },
  recent_success_series: { type: 'object', additionalProperties: { type: 'array', items: successPointSchema } },
} } } };
/** detailResponseSchema 保留 Go schema marker、稀疏曲线和组字段。 */
export const detailResponseSchema: SchemaObject = { type: 'object', required: ['success', 'data'], properties: { success: { type: 'boolean' }, data: { type: 'object', required: ['model_name', 'series_schema', 'summary', 'series', 'window_start', 'window_end', 'groups'], properties: {
  model_name: { type: 'string' }, series_schema: { type: 'string', example: 'dbcd0a3c01b55203' }, summary: performanceSummarySchema,
  series: { type: 'array', items: bucketSchema }, window_start: { type: 'integer' }, window_end: { type: 'integer' },
  groups: { type: 'array', items: { type: 'object', required: ['group', 'avg_ttft_ms', 'avg_latency_ms', 'success_rate', 'avg_tps', 'series'], properties: { group: { type: 'string' }, avg_ttft_ms: { type: 'integer' }, avg_latency_ms: { type: 'integer' }, success_rate: { type: 'number' }, avg_tps: { type: 'number' }, series: { type: 'array', items: bucketSchema } } } },
} } } };
/** syncResponseSchema 按Go返回真实节点和同步主题，不宣称存在分布式任务。 */
export const syncResponseSchema: SchemaObject = { type: 'object', required: ['success', 'message', 'data'], properties: { success: { type: 'boolean' }, message: { type: 'string' }, data: { type: 'object', required: ['topics', 'nodes'], properties: {
  topics: { type: 'array', items: { type: 'object', properties: { topic: { type: 'string' }, revision: { type: 'integer' }, updated_at: { type: 'integer' }, updated_by: { type: 'string' } } } },
  nodes: { type: 'array', items: { type: 'object', required: ['node_name', 'online', 'topics'], properties: { node_name: { type: 'string' }, online: { type: 'boolean' }, topics: { type: 'object', additionalProperties: { type: 'object', properties: { synced: { type: 'boolean' }, applied_at: { type: 'integer' }, error: { type: 'string' }, errors: { type: 'object', additionalProperties: { type: 'string' } } } } } } } },
} } } };
/** instancesResponseSchema 对齐Go实例外层，info为服务端白名单的实际本机资源结构。 */
export const instancesResponseSchema: SchemaObject = { type: 'object', required: ['success', 'message', 'data'], properties: { success: { type: 'boolean' }, message: { type: 'string' }, data: { type: 'array', items: { type: 'object', required: ['node_name', 'status', 'stale_after_seconds', 'started_at', 'last_seen_at', 'info'], properties: { node_name: { type: 'string' }, status: { type: 'string', enum: ['online', 'stale'] }, stale_after_seconds: { type: 'integer' }, started_at: { type: 'integer' }, last_seen_at: { type: 'integer' }, info: { type: 'object', additionalProperties: true } } } } } };
