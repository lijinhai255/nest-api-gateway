-- 身份硬清除保留金融父行；只增私有标记/约束，不回填、重导或修改任何余额。
ALTER TABLE users ADD COLUMN purged_at TIMESTAMPTZ;
-- soft-deleted仍占用原名，真正销毁身份的空壳不再占名；不使用会泄漏的sentinel。
ALTER TABLE users DROP CONSTRAINT users_username_key;
CREATE UNIQUE INDEX users_username_unpurged ON users(username) WHERE purged_at IS NULL;
ALTER TABLE users ADD CONSTRAINT users_purged_identity CHECK(
 purged_at IS NULL OR (
  deleted_at IS NOT NULL AND role<>100 AND status=2
  AND username='' AND password_hash='' AND display_name='' AND email='' AND remark='' AND setting='' AND group_name=''
  AND github_id='' AND discord_id='' AND oidc_id='' AND wechat_id='' AND telegram_id='' AND linux_do_id='' AND stripe_customer=''
  AND aff_code='' AND last_login_at=0
 )
);
-- Key凭证真正NULL销毁，id/owner/额度/使用量及023默认Key收据FK保持。
ALTER TABLE api_keys ADD COLUMN purged_at TIMESTAMPTZ;
ALTER TABLE api_keys ALTER COLUMN key_hash DROP NOT NULL, ALTER COLUMN key_ciphertext DROP NOT NULL;
ALTER TABLE api_keys ADD CONSTRAINT api_keys_credential_state CHECK(
 (purged_at IS NULL AND key_hash IS NOT NULL AND key_hash ~ '^[a-f0-9]{64}$' AND key_ciphertext IS NOT NULL AND key_ciphertext<>'')
 OR
 (purged_at IS NOT NULL AND deleted_at IS NOT NULL AND status=2 AND key_hash IS NULL AND key_ciphertext IS NULL
  AND name='[deleted]' AND expired_time=-1 AND NOT model_limits_enabled AND model_limits='' AND group_name=''
  AND allow_ips='' AND default_model='' AND auto_groups='' AND NOT cross_group_retry AND NOT allow_user_quota_query)
);
