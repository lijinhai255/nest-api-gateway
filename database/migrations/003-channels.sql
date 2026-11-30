-- 上游凭证单独加密存储；payload 只允许业务服务明确挑选的非凭证配置。
CREATE TABLE channels (
  id BIGSERIAL PRIMARY KEY,
  type INTEGER NOT NULL DEFAULT 1 CHECK (type=1),
  name VARCHAR(128) NOT NULL,
  status INTEGER NOT NULL DEFAULT 1 CHECK (status IN (0,1,2)),
  key_ciphertext TEXT NOT NULL,
  base_url TEXT NOT NULL,
  models TEXT[] NOT NULL,
  group_names TEXT[] NOT NULL DEFAULT ARRAY['default']::TEXT[] CHECK (group_names=ARRAY['default']::TEXT[]),
  priority INTEGER NOT NULL DEFAULT 0,
  created_time BIGINT NOT NULL DEFAULT floor(extract(epoch FROM now())),
  test_time BIGINT NOT NULL DEFAULT 0,
  response_time INTEGER NOT NULL DEFAULT 0,
  balance_updated_time BIGINT NOT NULL DEFAULT 0,
  payload JSONB NOT NULL DEFAULT '{}'::JSONB
);
CREATE INDEX channels_enabled_priority ON channels(status,priority DESC,id ASC);
CREATE INDEX channels_models ON channels USING GIN(models);
