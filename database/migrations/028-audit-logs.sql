-- 审计独立于usage保留；owner可以删除，历史事件不级联也不按当前角色重写。
CREATE TABLE go_audit_import_receipts (
 fingerprint TEXT PRIMARY KEY REFERENCES go_imports(fingerprint) ON DELETE NO ACTION,
 source_count BIGINT NOT NULL CHECK(source_count>=0),
 source_digest TEXT NOT NULL CHECK(source_digest ~ '^[a-f0-9]{64}$'),
 imported_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE audit_logs (
 id BIGSERIAL PRIMARY KEY,
 event_id VARCHAR(64) NOT NULL UNIQUE,
 user_id BIGINT NOT NULL DEFAULT 0,
 username VARCHAR(64) NOT NULL DEFAULT '',
 actor_role INTEGER NOT NULL DEFAULT 0,
 created_at BIGINT NOT NULL DEFAULT floor(extract(epoch FROM clock_timestamp())),
 category VARCHAR(24) NOT NULL DEFAULT '',
 action VARCHAR(128) NOT NULL DEFAULT '',
 token_ref VARCHAR(64) NOT NULL DEFAULT '',
 auth_method VARCHAR(24) NOT NULL DEFAULT '',
 ip VARCHAR(64) NOT NULL DEFAULT '',
 user_agent VARCHAR(512) NOT NULL DEFAULT '',
 method VARCHAR(16) NOT NULL DEFAULT '',
 route VARCHAR(255) NOT NULL DEFAULT '',
 status INTEGER NOT NULL DEFAULT 0,
 success BOOLEAN NOT NULL DEFAULT false,
 request_id VARCHAR(64) NOT NULL DEFAULT '',
 content TEXT NOT NULL DEFAULT '',
 -- Go AuditOther原类型JSON；读取须other::text，保留RawMessage数字/重复键语义。
 other JSON NOT NULL DEFAULT '{}'::json,
 source_fingerprint TEXT REFERENCES go_audit_import_receipts(fingerprint) ON DELETE NO ACTION,
 source_ordinal INTEGER CHECK(source_ordinal IS NULL OR source_ordinal>=0),
 CHECK((source_fingerprint IS NULL)=(source_ordinal IS NULL))
);
CREATE UNIQUE INDEX audit_logs_source_ordinal ON audit_logs(source_fingerprint,source_ordinal) WHERE source_fingerprint IS NOT NULL;
CREATE INDEX audit_logs_time_event ON audit_logs(created_at DESC,event_id DESC);
CREATE INDEX audit_logs_owner_time ON audit_logs(user_id,created_at DESC,event_id DESC);
CREATE INDEX audit_logs_token_time ON audit_logs(token_ref,created_at DESC,event_id DESC);
CREATE INDEX audit_logs_request ON audit_logs(request_id);
CREATE INDEX audit_logs_username ON audit_logs(username);
COMMENT ON COLUMN audit_logs.actor_role IS 'Immutable role at event admission; unknown role is visible only to Root';
COMMENT ON COLUMN audit_logs.other IS 'Go structured metadata; protocol reads must select other::text to preserve numeric precision';
