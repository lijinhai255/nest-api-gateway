-- Go 历史没有 Nest reservation，不伪造 billing_ledger；保留原请求编号和展示快照。
ALTER TABLE usage_logs ALTER COLUMN request_id DROP NOT NULL;
ALTER TABLE usage_logs
  ADD COLUMN is_historical BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN source_request_id TEXT NOT NULL DEFAULT '',
  ADD COLUMN upstream_request_id TEXT NOT NULL DEFAULT '',
  ADD COLUMN group_name TEXT NOT NULL DEFAULT 'default',
  ADD COLUMN source_username TEXT NOT NULL DEFAULT '',
  ADD COLUMN source_token_name TEXT NOT NULL DEFAULT '',
  ADD COLUMN source_channel_name TEXT NOT NULL DEFAULT '',
  ADD COLUMN ip TEXT NOT NULL DEFAULT '',
  ADD COLUMN other TEXT NOT NULL DEFAULT '{}';
ALTER TABLE usage_logs ADD CONSTRAINT usage_logs_live_reservation CHECK(is_historical OR request_id IS NOT NULL);
CREATE INDEX usage_logs_source_request ON usage_logs(source_request_id) WHERE is_historical;
CREATE INDEX usage_logs_group_time ON usage_logs(group_name,created_at DESC);

-- 私有原始行全部加密，包含旧会话的记录仅存档，不能用来认证 Nest。
CREATE TABLE go_imports (
  fingerprint TEXT PRIMARY KEY CHECK(fingerprint ~ '^[a-f0-9]{64}$'),
  source_counts JSONB NOT NULL,
  imported_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE go_source_rows (
  source_table TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK(ordinal>=0),
  row_ciphertext TEXT NOT NULL,
  PRIMARY KEY(source_table,ordinal)
);
-- Go 的 quota_data 是原仪表盘聚合，不能用日志重新计算后丢失来源维度。
CREATE TABLE go_quota_data (
  id BIGINT PRIMARY KEY, user_id BIGINT NOT NULL, token_id BIGINT NOT NULL DEFAULT 0,
  username TEXT NOT NULL DEFAULT '', node_name TEXT NOT NULL DEFAULT '',
  use_group TEXT NOT NULL DEFAULT 'default', channel_id BIGINT NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL, model_name TEXT NOT NULL DEFAULT '',
  token_used BIGINT NOT NULL DEFAULT 0, count BIGINT NOT NULL DEFAULT 0, quota BIGINT NOT NULL DEFAULT 0,
  cache_read_tokens BIGINT NOT NULL DEFAULT 0, cache_creation_tokens BIGINT NOT NULL DEFAULT 0
);
CREATE INDEX go_quota_data_user_time ON go_quota_data(user_id,created_at);
-- 已采集的性能桶保留原始计数；未知TTFT不从历史use_time推断。
CREATE TABLE go_perf_metrics (
  id BIGINT PRIMARY KEY, group_name TEXT NOT NULL, bucket_ts BIGINT NOT NULL,
  model_name TEXT NOT NULL, ttft_count BIGINT NOT NULL DEFAULT 0, ttft_sum_ms BIGINT NOT NULL DEFAULT 0,
  generation_ms BIGINT NOT NULL DEFAULT 0, output_tokens BIGINT NOT NULL DEFAULT 0,
  request_count BIGINT NOT NULL DEFAULT 0, success_count BIGINT NOT NULL DEFAULT 0, total_latency_ms BIGINT NOT NULL DEFAULT 0
);
CREATE INDEX go_perf_metrics_time ON go_perf_metrics(bucket_ts,model_name,group_name);
