-- 新快照保留Go十进制倍率，旧整数预览费率继续可读，不改写历史账单。
ALTER TABLE model_prices DROP CONSTRAINT IF EXISTS model_prices_input_rate_check;
ALTER TABLE model_prices DROP CONSTRAINT IF EXISTS model_prices_output_rate_check;
ALTER TABLE model_prices ADD CONSTRAINT model_prices_input_rate_check CHECK(input_rate BETWEEN 0 AND 1000000);
ALTER TABLE model_prices ADD CONSTRAINT model_prices_output_rate_check CHECK(output_rate BETWEEN 0 AND 1000000);
-- 显式零价也创建真实预留与用量记录，不能把免费请求绕过认证/并发控制。
ALTER TABLE billing_ledger DROP CONSTRAINT IF EXISTS billing_ledger_reserved_check;
ALTER TABLE billing_ledger ADD CONSTRAINT billing_ledger_reserved_check CHECK(reserved BETWEEN 0 AND 9007199254740991);
ALTER TABLE billing_ledger
  ADD COLUMN price_snapshot JSONB,
  ADD COLUMN group_name TEXT NOT NULL DEFAULT 'default',
  ADD COLUMN usage JSONB;
ALTER TABLE billing_ledger ADD CONSTRAINT billing_ledger_price_snapshot_check CHECK(price_snapshot IS NULL OR jsonb_typeof(price_snapshot)='object');
ALTER TABLE billing_ledger ADD CONSTRAINT billing_ledger_usage_check CHECK(usage IS NULL OR jsonb_typeof(usage)='object');
