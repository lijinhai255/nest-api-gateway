-- 创建收据与所有资金事件使用同一Nest库、同一Billing事务；不重放历史用户奖励。
CREATE TABLE account_creation_receipts (
 id UUID PRIMARY KEY,
 new_user_id BIGINT NOT NULL UNIQUE REFERENCES users(id),
 entrypoint TEXT NOT NULL CHECK(entrypoint IN('password_signup','admin_create','oauth_create','wechat_create')),
 actor_id BIGINT REFERENCES users(id),
 inviter_id BIGINT REFERENCES users(id),
 policy JSONB NOT NULL CHECK(jsonb_typeof(policy)='object'),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 CHECK((entrypoint='admin_create' AND actor_id IS NOT NULL AND inviter_id IS NULL)
    OR(entrypoint<>'admin_create' AND actor_id IS NULL)),
 CHECK(inviter_id IS NULL OR inviter_id<>new_user_id)
);

ALTER TABLE wallet_transactions ALTER COLUMN actor_id DROP NOT NULL;
ALTER TABLE wallet_transactions
 ADD COLUMN actor_kind TEXT NOT NULL DEFAULT 'user' CHECK(actor_kind IN('user','system_policy')),
 ADD COLUMN creation_id UUID REFERENCES account_creation_receipts(id),
 ADD COLUMN affiliate_history_before BIGINT,
 ADD COLUMN affiliate_history_after BIGINT,
 ADD COLUMN affiliate_count_before BIGINT,
 ADD COLUMN affiliate_count_after BIGINT,
 ADD CONSTRAINT wallet_transactions_actor CHECK((actor_kind='user' AND actor_id IS NOT NULL) OR(actor_kind='system_policy' AND actor_id IS NULL)),
 ADD CONSTRAINT wallet_transactions_creation_kind UNIQUE(creation_id,kind);
-- 021的kind、资产方向及字段配对约束在此完整重述；原两种事件不能借新kind绕开守恒。
ALTER TABLE wallet_transactions
 DROP CONSTRAINT wallet_transactions_kind_check,
 DROP CONSTRAINT wallet_transactions_check,
 DROP CONSTRAINT wallet_transactions_check1;
ALTER TABLE wallet_transactions ADD CONSTRAINT wallet_transactions_kind_check CHECK(kind IN('redemption','affiliate_transfer','signup_credit','invitee_credit','inviter_affiliate_credit'));
ALTER TABLE wallet_transactions ADD CONSTRAINT wallet_transactions_asset_direction CHECK(
 (kind<>'inviter_affiliate_credit' AND balance_after-balance_before=amount)
 OR(kind='inviter_affiliate_credit' AND balance_after=balance_before)
);
ALTER TABLE wallet_transactions ADD CONSTRAINT wallet_transactions_event_fields CHECK(
 (kind='redemption' AND actor_kind='user' AND creation_id IS NULL AND redemption_id IS NOT NULL AND redemption_generation IS NOT NULL
  AND affiliate_before IS NULL AND affiliate_after IS NULL AND affiliate_history_before IS NULL AND affiliate_history_after IS NULL AND affiliate_count_before IS NULL AND affiliate_count_after IS NULL)
 OR(kind='affiliate_transfer' AND actor_kind='user' AND creation_id IS NULL AND redemption_id IS NULL AND redemption_generation IS NULL
  AND affiliate_before IS NOT NULL AND affiliate_after IS NOT NULL AND affiliate_before BETWEEN 0 AND 9007199254740991 AND affiliate_after BETWEEN 0 AND 9007199254740991 AND affiliate_before-affiliate_after=amount
  AND affiliate_history_before IS NULL AND affiliate_history_after IS NULL AND affiliate_count_before IS NULL AND affiliate_count_after IS NULL)
 OR(kind IN('signup_credit','invitee_credit') AND creation_id IS NOT NULL AND redemption_id IS NULL AND redemption_generation IS NULL
  AND affiliate_before IS NULL AND affiliate_after IS NULL AND affiliate_history_before IS NULL AND affiliate_history_after IS NULL AND affiliate_count_before IS NULL AND affiliate_count_after IS NULL)
 OR(kind='inviter_affiliate_credit' AND actor_kind='system_policy' AND creation_id IS NOT NULL AND redemption_id IS NULL AND redemption_generation IS NULL
  AND affiliate_before IS NOT NULL AND affiliate_after IS NOT NULL AND affiliate_before BETWEEN 0 AND 9007199254740991 AND affiliate_after BETWEEN 0 AND 9007199254740991 AND affiliate_after-affiliate_before=amount
  AND affiliate_history_before IS NOT NULL AND affiliate_history_after IS NOT NULL AND affiliate_history_before BETWEEN 0 AND 9007199254740991 AND affiliate_history_after BETWEEN 0 AND 9007199254740991 AND affiliate_history_after-affiliate_history_before=amount
  AND affiliate_count_before IS NOT NULL AND affiliate_count_after IS NOT NULL AND affiliate_count_before BETWEEN 0 AND 9007199254740991 AND affiliate_count_after BETWEEN 0 AND 9007199254740991 AND affiliate_count_after-affiliate_count_before=1)
);
ALTER TABLE usage_logs DROP CONSTRAINT usage_logs_live_reservation;
ALTER TABLE usage_logs ADD CONSTRAINT usage_logs_live_reservation CHECK(is_historical OR request_id IS NOT NULL OR(type IN(1,4) AND wallet_transaction_id IS NOT NULL));
