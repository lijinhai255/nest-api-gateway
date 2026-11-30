-- users 仅存口令派生值；额度上限保持 JavaScript Number 可精确表示。
CREATE TABLE users (
  id BIGSERIAL PRIMARY KEY,
  username VARCHAR(64) NOT NULL UNIQUE,
  display_name VARCHAR(128) NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  role INTEGER NOT NULL DEFAULT 1 CHECK (role IN (1,10,100)),
  status INTEGER NOT NULL DEFAULT 1 CHECK (status IN (1,2)),
  quota BIGINT NOT NULL DEFAULT 0 CHECK (quota BETWEEN 0 AND 9007199254740991),
  used_quota BIGINT NOT NULL DEFAULT 0 CHECK (used_quota BETWEEN 0 AND 9007199254740991),
  request_count BIGINT NOT NULL DEFAULT 0 CHECK (request_count BETWEEN 0 AND 9007199254740991),
  group_name TEXT NOT NULL DEFAULT 'default',
  email TEXT NOT NULL DEFAULT '',
  remark TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- 只允许一个 root；setup 的事务锁同时保护空库检测与创建。
CREATE UNIQUE INDEX users_single_root ON users(role) WHERE role=100;
CREATE TABLE auth_sessions (
  id TEXT PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  access_hash TEXT NOT NULL UNIQUE,
  refresh_hash TEXT NOT NULL UNIQUE,
  access_expires_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_active_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  login_method TEXT NOT NULL DEFAULT 'password',
  ip TEXT NOT NULL,
  user_agent TEXT NOT NULL,
  revoked BOOLEAN NOT NULL DEFAULT false
);
CREATE INDEX auth_sessions_user ON auth_sessions(user_id);
CREATE TABLE auth_proofs (
  proof_hash TEXT PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES auth_sessions(id) ON DELETE CASCADE,
  scope TEXT NOT NULL,
  context_json TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ
);
-- 计数落库，保证多进程与进程重启后仍然执行节流。
CREATE TABLE auth_throttles (
  bucket TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL,
  window_start TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE gateway_settings (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL
);
