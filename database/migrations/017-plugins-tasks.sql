-- 插件原始源码及版本持久化；同key仅一条active记录，内置工厂不伪造数据库行。
CREATE TABLE task_plugins (
 id BIGSERIAL PRIMARY KEY CHECK(id BETWEEN 1 AND 9007199254740991),
 key VARCHAR(128) NOT NULL, api_version INTEGER NOT NULL CHECK(api_version=1),
 version VARCHAR(64) NOT NULL, source TEXT NOT NULL, source_hash TEXT NOT NULL CHECK(source_hash ~ '^[a-f0-9]{64}$'),
 icon TEXT NOT NULL DEFAULT '', enabled BOOLEAN NOT NULL, active BOOLEAN NOT NULL,
 created_at BIGINT NOT NULL, remark TEXT NOT NULL DEFAULT '', meta JSONB NOT NULL, hooks TEXT[] NOT NULL,
 UNIQUE(key,version)
);
CREATE UNIQUE INDEX task_plugins_one_active ON task_plugins(key) WHERE active;
-- 历史任务是展示来源，不能自动变为可执行job，也不级联删除历史额度/日志。
CREATE TABLE task_history (
 id BIGSERIAL PRIMARY KEY CHECK(id BETWEEN 1 AND 9007199254740991),
 created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL, task_id TEXT NOT NULL, platform VARCHAR(128) NOT NULL,
 user_id BIGINT NOT NULL, group_name TEXT NOT NULL DEFAULT 'default', channel_id BIGINT NOT NULL DEFAULT 0,
 quota BIGINT NOT NULL DEFAULT 0 CHECK(quota BETWEEN 0 AND 9007199254740991), action TEXT NOT NULL DEFAULT '',
 status TEXT NOT NULL CHECK(status IN('NOT_START','SUBMITTED','QUEUED','IN_PROGRESS','FAILURE','SUCCESS','UNKNOWN')),
 fail_reason TEXT NOT NULL DEFAULT '', submit_time BIGINT NOT NULL DEFAULT 0, start_time BIGINT NOT NULL DEFAULT 0,
 finish_time BIGINT NOT NULL DEFAULT 0, progress TEXT NOT NULL DEFAULT '', properties JSONB, data JSONB,
 private_data_ciphertext TEXT, is_historical BOOLEAN NOT NULL DEFAULT false
);
CREATE INDEX task_history_owner_time ON task_history(user_id,id DESC);
CREATE INDEX task_history_platform_status ON task_history(platform,status);
CREATE INDEX task_history_task_id ON task_history(task_id);
