-- Go钱包允许债务；仅wallet放宽，used/Key/affiliate与所有费用仍非负。
ALTER TABLE users DROP CONSTRAINT users_quota_check;
ALTER TABLE users ADD CONSTRAINT users_quota_check CHECK(quota BETWEEN -9007199254740991 AND 9007199254740991);
ALTER TABLE wallet_transactions DROP CONSTRAINT wallet_transactions_balance_before_check, DROP CONSTRAINT wallet_transactions_balance_after_check;
ALTER TABLE wallet_transactions ADD CONSTRAINT wallet_transactions_balance_before_check CHECK(balance_before BETWEEN -9007199254740991 AND 9007199254740991), ADD CONSTRAINT wallet_transactions_balance_after_check CHECK(balance_after BETWEEN -9007199254740991 AND 9007199254740991);
-- 人工调整独立于聊天预留；差额可能超过JS安全整数，因此只保存三个各自安全的原始金额。
CREATE TABLE manual_quota_adjustments (
 id UUID PRIMARY KEY, user_id BIGINT NOT NULL REFERENCES users(id), actor_id BIGINT NOT NULL REFERENCES users(id),
 mode TEXT NOT NULL CHECK(mode IN('add','subtract','override')),
 requested_value BIGINT NOT NULL CHECK(requested_value BETWEEN -9007199254740991 AND 9007199254740991),
 balance_before BIGINT NOT NULL CHECK(balance_before BETWEEN -9007199254740991 AND 9007199254740991),
 balance_after BIGINT NOT NULL CHECK(balance_after BETWEEN -9007199254740991 AND 9007199254740991),
 username TEXT NOT NULL, actor_username TEXT NOT NULL, actor_role INTEGER NOT NULL CHECK(actor_role>=10),
 request_id TEXT NOT NULL, auth_method TEXT NOT NULL CHECK(auth_method IN('session','access_token','internal')),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 CHECK((mode='override' AND balance_after=requested_value) OR(mode='add' AND requested_value>0 AND balance_after-balance_before=requested_value) OR(mode='subtract' AND requested_value>0 AND balance_before-balance_after=requested_value))
);
CREATE INDEX manual_quota_adjustments_owner_time ON manual_quota_adjustments(user_id,created_at DESC);
ALTER TABLE usage_logs ADD COLUMN manual_adjustment_id UUID UNIQUE REFERENCES manual_quota_adjustments(id);
ALTER TABLE usage_logs DROP CONSTRAINT usage_logs_live_reservation;
ALTER TABLE usage_logs ADD CONSTRAINT usage_logs_live_reservation CHECK(is_historical OR request_id IS NOT NULL OR(type IN(1,4) AND wallet_transaction_id IS NOT NULL) OR(type=1 AND manual_adjustment_id IS NOT NULL));
ALTER TABLE usage_logs ADD CONSTRAINT usage_logs_manual_kind CHECK(manual_adjustment_id IS NULL OR(request_id IS NULL AND wallet_transaction_id IS NULL AND type=1 AND quota=0));
