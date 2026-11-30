-- TOTP凭证按Go字段保留业务状态；秘密使用部署AES-GCM密钥加密，恢复码仅保存bcrypt。
CREATE TABLE two_fas (
  id BIGSERIAL PRIMARY KEY CHECK(id BETWEEN 1 AND 9007199254740991),
  user_id BIGINT NOT NULL UNIQUE REFERENCES users(id),
  secret_ciphertext TEXT NOT NULL,
  is_enabled BOOLEAN NOT NULL DEFAULT false,
  failed_attempts INTEGER NOT NULL DEFAULT 0 CHECK(failed_attempts>=0),
  locked_until TIMESTAMPTZ, last_used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), deleted_at TIMESTAMPTZ
);
CREATE TABLE two_fa_backup_codes (
  id BIGSERIAL PRIMARY KEY CHECK(id BETWEEN 1 AND 9007199254740991),
  user_id BIGINT NOT NULL REFERENCES users(id), code_hash VARCHAR(60) NOT NULL,
  is_used BOOLEAN NOT NULL DEFAULT false, used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), deleted_at TIMESTAMPTZ
);
CREATE INDEX two_fa_backup_owner ON two_fa_backup_codes(user_id,is_used);
-- flow只有摘要可被索引；payload统一加密，登录flow没有浏览器actor，enrollment有且仅有一个actor。
CREATE TABLE auth_flows (
  id BIGSERIAL PRIMARY KEY CHECK(id BETWEEN 1 AND 9007199254740991),
  token_hash VARCHAR(64) NOT NULL UNIQUE, purpose TEXT NOT NULL,
  user_id BIGINT NOT NULL REFERENCES users(id),
  session_id TEXT REFERENCES auth_sessions(id) ON DELETE CASCADE,
  access_token_id BIGINT REFERENCES user_access_tokens(id) ON DELETE CASCADE,
  user_auth_version BIGINT NOT NULL CHECK(user_auth_version BETWEEN 1 AND 9007199254740991),
  payload_ciphertext TEXT NOT NULL, expires_at TIMESTAMPTZ NOT NULL, consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((purpose='login_verification' AND session_id IS NULL AND access_token_id IS NULL) OR (purpose<>'login_verification' AND ((session_id IS NOT NULL)<>(access_token_id IS NOT NULL))))
);
CREATE INDEX auth_flows_owner ON auth_flows(user_id,purpose,expires_at);
