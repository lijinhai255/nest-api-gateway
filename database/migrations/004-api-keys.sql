-- API Key 明文只在授权 reveal 中出现；数据库独立保存检索散列和 AES-GCM 密文。
CREATE TABLE api_keys (
  id BIGSERIAL PRIMARY KEY CHECK (id BETWEEN 1 AND 9007199254740991),
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name VARCHAR(256) NOT NULL CHECK (length(trim(name)) > 0),
  key_hash TEXT NOT NULL UNIQUE CHECK (key_hash ~ '^[a-f0-9]{64}$'),
  key_ciphertext TEXT NOT NULL,
  status INTEGER NOT NULL DEFAULT 1 CHECK (status IN (1,2)),
  remain_quota BIGINT NOT NULL DEFAULT 0 CHECK (remain_quota BETWEEN 0 AND 9007199254740991),
  used_quota BIGINT NOT NULL DEFAULT 0 CHECK (used_quota BETWEEN 0 AND 9007199254740991),
  unlimited_quota BOOLEAN NOT NULL DEFAULT false,
  expired_time BIGINT NOT NULL DEFAULT -1 CHECK (expired_time BETWEEN -1 AND 9007199254740991),
  created_time BIGINT NOT NULL CHECK (created_time BETWEEN 0 AND 9007199254740991),
  accessed_time BIGINT NOT NULL DEFAULT 0 CHECK (accessed_time BETWEEN 0 AND 9007199254740991),
  model_limits_enabled BOOLEAN NOT NULL DEFAULT false,
  model_limits TEXT NOT NULL DEFAULT '',
  group_name TEXT NOT NULL DEFAULT 'default' CHECK (group_name='default')
);
CREATE INDEX api_keys_user ON api_keys(user_id,id DESC);
