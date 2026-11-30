-- 所有额度使用整数；500000 单位为 1 USD。渠道/令牌删除不删除历史账务。
CREATE TABLE model_prices (
  model_name TEXT PRIMARY KEY,
  input_rate INTEGER NOT NULL CHECK (input_rate BETWEEN 1 AND 1000000),
  output_rate INTEGER NOT NULL CHECK (output_rate BETWEEN 1 AND 1000000)
);
CREATE TABLE billing_ledger (
  id BIGSERIAL PRIMARY KEY,
  request_id UUID NOT NULL UNIQUE,
  user_id BIGINT NOT NULL REFERENCES users(id),
  key_id BIGINT,
  channel_id BIGINT NOT NULL,
  model_name TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('reserved','settled','refunded','pending')),
  reserved BIGINT NOT NULL CHECK(reserved BETWEEN 1 AND 9007199254740991),
  quota BIGINT NOT NULL DEFAULT 0 CHECK(quota BETWEEN 0 AND 9007199254740991),
  input_rate INTEGER NOT NULL,
  output_rate INTEGER NOT NULL,
  is_stream BOOLEAN NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finalized_at TIMESTAMPTZ
);
CREATE TABLE usage_logs (
  id BIGSERIAL PRIMARY KEY,
  request_id UUID NOT NULL UNIQUE REFERENCES billing_ledger(request_id),
  user_id BIGINT NOT NULL REFERENCES users(id),
  token_id BIGINT,
  channel BIGINT NOT NULL,
  model_name TEXT NOT NULL,
  type INTEGER NOT NULL,
  quota BIGINT NOT NULL,
  prompt_tokens INTEGER NOT NULL,
  completion_tokens INTEGER NOT NULL,
  use_time DOUBLE PRECISION NOT NULL,
  is_stream BOOLEAN NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL DEFAULT extract(epoch FROM now())::bigint
);
CREATE INDEX usage_logs_user_time ON usage_logs(user_id,created_at DESC);
