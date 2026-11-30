-- 独立长期管理凭证，原始 nap_ token 只签发一次，仅摘要可持久化。
CREATE TABLE user_access_tokens (
  id BIGSERIAL PRIMARY KEY CHECK(id BETWEEN 1 AND 9007199254740991),
  user_id BIGINT NOT NULL REFERENCES users(id),
  name VARCHAR(64) NOT NULL,
  token_hash VARCHAR(64) NOT NULL UNIQUE,
  token_hint VARCHAR(8) NOT NULL,
  scopes JSONB NOT NULL CHECK(jsonb_typeof(scopes)='array'),
  expires_at BIGINT NOT NULL DEFAULT 0 CHECK(expires_at BETWEEN 0 AND 9007199254740991),
  last_used_at BIGINT NOT NULL DEFAULT 0,
  last_used_ip VARCHAR(64) NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL
);
CREATE INDEX user_access_tokens_owner ON user_access_tokens(user_id,id);
-- 单次 proof 同时明确绑定凭证类型和当前用户认证版本；PAT 不能借用浏览器 proof。
ALTER TABLE auth_proofs ALTER COLUMN session_id DROP NOT NULL;
ALTER TABLE auth_proofs ADD COLUMN access_token_id BIGINT REFERENCES user_access_tokens(id) ON DELETE CASCADE;
ALTER TABLE auth_proofs ADD COLUMN user_auth_version BIGINT NOT NULL DEFAULT 1;
UPDATE auth_proofs p SET user_auth_version=u.auth_version FROM users u WHERE u.id=p.user_id;
ALTER TABLE auth_proofs ADD CONSTRAINT auth_proofs_one_actor CHECK ((session_id IS NOT NULL) <> (access_token_id IS NOT NULL));
