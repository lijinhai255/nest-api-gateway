-- 兑换码按原版字段保留管理/使用历史；秘密仅以散列索引和AES-GCM密文保存。
CREATE TABLE redemptions (
 id BIGSERIAL PRIMARY KEY CHECK(id BETWEEN 1 AND 9007199254740991),
 user_id BIGINT NOT NULL DEFAULT 0 CHECK(user_id BETWEEN 0 AND 9007199254740991),
 name TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE CHECK(key_hash ~ '^[a-f0-9]{64}$'), key_ciphertext TEXT NOT NULL,
 status INTEGER NOT NULL DEFAULT 1 CHECK(status IN(1,2,3)),
 quota BIGINT NOT NULL CHECK(quota BETWEEN 1 AND 9007199254740991),
 created_time BIGINT NOT NULL CHECK(created_time BETWEEN 0 AND 9007199254740991),
 redeemed_time BIGINT NOT NULL DEFAULT 0 CHECK(redeemed_time BETWEEN 0 AND 9007199254740991),
 expired_time BIGINT NOT NULL DEFAULT 0 CHECK(expired_time BETWEEN 0 AND 9007199254740991),
 used_user_id BIGINT NOT NULL DEFAULT 0 CHECK(used_user_id BETWEEN 0 AND 9007199254740991),
 use_generation BIGINT NOT NULL DEFAULT 0 CHECK(use_generation BETWEEN 0 AND 9007199254740991),
 deleted_at TIMESTAMPTZ
);
CREATE INDEX redemptions_live_name ON redemptions(name) WHERE deleted_at IS NULL;
-- 充值历史保留来源订单，不在迁移/导入时再给users加钱。用户历史接口限制30天。
CREATE TABLE top_ups (
 id BIGSERIAL PRIMARY KEY CHECK(id BETWEEN 1 AND 9007199254740991),
 user_id BIGINT NOT NULL CHECK(user_id BETWEEN 0 AND 9007199254740991),
 amount BIGINT NOT NULL DEFAULT 0 CHECK(amount BETWEEN 0 AND 9007199254740991),
 money NUMERIC NOT NULL DEFAULT 0 CHECK(money>=0 AND money::text NOT IN('NaN','Infinity','-Infinity')),
 trade_no TEXT NOT NULL UNIQUE, payment_method TEXT NOT NULL DEFAULT '', payment_provider TEXT NOT NULL DEFAULT '',
 create_time BIGINT NOT NULL DEFAULT 0 CHECK(create_time BETWEEN 0 AND 9007199254740991),
 complete_time BIGINT NOT NULL DEFAULT 0 CHECK(complete_time BETWEEN 0 AND 9007199254740991),
 status TEXT NOT NULL CHECK(status IN('pending','success','failed','expired')),
 is_historical BOOLEAN NOT NULL DEFAULT false
);
CREATE INDEX top_ups_owner_time ON top_ups(user_id,create_time DESC,id DESC);
-- 钱包资金事件独立于聊天reservation；同一显式兑换轮次只能记账一次。
CREATE TABLE wallet_transactions (
 id UUID PRIMARY KEY, user_id BIGINT NOT NULL REFERENCES users(id), actor_id BIGINT NOT NULL REFERENCES users(id),
 kind TEXT NOT NULL CHECK(kind IN('redemption','affiliate_transfer')),
 amount BIGINT NOT NULL CHECK(amount BETWEEN 1 AND 9007199254740991),
 balance_before BIGINT NOT NULL CHECK(balance_before BETWEEN 0 AND 9007199254740991),
 balance_after BIGINT NOT NULL CHECK(balance_after BETWEEN 0 AND 9007199254740991),
 affiliate_before BIGINT, affiliate_after BIGINT,
 redemption_id BIGINT REFERENCES redemptions(id), redemption_generation BIGINT CHECK(redemption_generation BETWEEN 0 AND 9007199254740991),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 CHECK(balance_after-balance_before=amount),
 CHECK((kind='redemption' AND redemption_id IS NOT NULL AND redemption_generation IS NOT NULL AND affiliate_before IS NULL AND affiliate_after IS NULL)
    OR(kind='affiliate_transfer' AND redemption_id IS NULL AND redemption_generation IS NULL AND affiliate_before IS NOT NULL AND affiliate_after IS NOT NULL AND affiliate_before BETWEEN 0 AND 9007199254740991 AND affiliate_after BETWEEN 0 AND 9007199254740991 AND affiliate_before-affiliate_after=amount)),
 UNIQUE(redemption_id,redemption_generation)
);
CREATE INDEX wallet_transactions_owner_time ON wallet_transactions(user_id,created_at DESC);
ALTER TABLE usage_logs ADD COLUMN wallet_transaction_id UUID REFERENCES wallet_transactions(id);
CREATE UNIQUE INDEX usage_logs_wallet_transaction ON usage_logs(wallet_transaction_id) WHERE wallet_transaction_id IS NOT NULL;
ALTER TABLE usage_logs DROP CONSTRAINT usage_logs_live_reservation;
ALTER TABLE usage_logs ADD CONSTRAINT usage_logs_live_reservation CHECK(is_historical OR request_id IS NOT NULL OR(type=1 AND wallet_transaction_id IS NOT NULL));
CREATE INDEX users_aff_code_lookup ON users(aff_code) WHERE aff_code<>'';
