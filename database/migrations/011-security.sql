-- 安全切片 A：绑定用户认证版本，防止旧会话越过密码/安全设置变更。
ALTER TABLE auth_sessions ADD COLUMN user_auth_version BIGINT NOT NULL DEFAULT 1 CHECK(user_auth_version BETWEEN 1 AND 9007199254740991);
UPDATE auth_sessions s SET user_auth_version=u.auth_version FROM users u WHERE u.id=s.user_id;
ALTER TABLE auth_proofs ADD COLUMN method TEXT NOT NULL DEFAULT 'password';
CREATE TABLE security_audit_events (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id),
  event_key TEXT NOT NULL,
  params_json JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX security_audit_user_time ON security_audit_events(user_id,created_at DESC);
