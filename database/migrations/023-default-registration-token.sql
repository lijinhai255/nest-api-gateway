-- 默认Key只与原密码注册收据关联一次；软删Key仍保留链接，内部重试不重新签发。
ALTER TABLE account_creation_receipts
 ADD COLUMN default_key_id BIGINT UNIQUE REFERENCES api_keys(id);
