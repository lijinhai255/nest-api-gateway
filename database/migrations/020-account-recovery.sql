-- 独立账号验证/找回密码；原Go内存验证码不导入，明文code/token不落库。
CREATE TABLE account_verifications (
 purpose TEXT NOT NULL CHECK(purpose IN('email_verification','password_reset')),
 email VARCHAR(320) NOT NULL,
 code_hash VARCHAR(64) NOT NULL CHECK(code_hash ~ '^[a-f0-9]{64}$'),
 user_id BIGINT REFERENCES users(id),
 user_auth_version BIGINT CHECK(user_auth_version BETWEEN 1 AND 9007199254740991),
 expires_at TIMESTAMPTZ NOT NULL,
 consumed_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY(purpose,email),
 CHECK((purpose='password_reset' AND user_id IS NOT NULL AND user_auth_version IS NOT NULL) OR (purpose='email_verification' AND user_id IS NULL AND user_auth_version IS NULL))
);
CREATE INDEX account_verifications_expiry ON account_verifications(expires_at);
