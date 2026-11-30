-- 仅增补真实测量，历史未知值保持 NULL；不能把取消/业务拒绝当成上游失败。
ALTER TABLE usage_logs ADD COLUMN perf_outcome TEXT CHECK (perf_outcome IN ('success','failure','ignored'));
ALTER TABLE usage_logs ADD COLUMN ttft_ms INTEGER CHECK (ttft_ms >= 0);
ALTER TABLE usage_logs ADD COLUMN generation_ms INTEGER CHECK (generation_ms >= 0);
CREATE INDEX usage_logs_perf_model_time ON usage_logs(model_name,created_at) WHERE perf_outcome IS DISTINCT FROM 'ignored';
