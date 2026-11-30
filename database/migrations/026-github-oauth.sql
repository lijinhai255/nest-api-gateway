-- Go OAuth资料名无VARCHAR128限制；不改变其它管理入口的输入校验。
ALTER TABLE users ALTER COLUMN display_name TYPE TEXT;
-- 邀请归属不可歧义；软删代码继续占用，历史重复必须失败而不擅自改码/归属。
CREATE UNIQUE INDEX users_aff_code_unique_nonempty ON users(aff_code) WHERE aff_code<>'';

-- GitHub匿名登录与原会话绑定/验证独立状态，不放宽013既有actor约束。
CREATE TABLE oauth_flows (
 id BIGSERIAL PRIMARY KEY CHECK(id BETWEEN 1 AND 9007199254740991),
 state_hash CHAR(64) NOT NULL UNIQUE,
 provider TEXT NOT NULL CHECK(provider='github'),
 intent TEXT NOT NULL CHECK(intent IN('login','bind','verify')),
 user_id BIGINT REFERENCES users(id), session_id TEXT REFERENCES auth_sessions(id),
 user_auth_version BIGINT CHECK(user_auth_version BETWEEN 1 AND 9007199254740991),
 browser_nonce_hash CHAR(64), payload_ciphertext TEXT NOT NULL,
 expires_at TIMESTAMPTZ NOT NULL, consumed_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 CHECK((intent='login' AND user_id IS NULL AND session_id IS NULL AND user_auth_version IS NULL AND browser_nonce_hash IS NOT NULL)
  OR(intent IN('bind','verify') AND user_id IS NOT NULL AND session_id IS NOT NULL AND user_auth_version IS NOT NULL AND browser_nonce_hash IS NULL))
);
CREATE INDEX oauth_flows_expiry ON oauth_flows(expires_at);
-- 永久subject唯一性不强改历史github_id；旧重复/非法值保留且运行时拒绝歧义。
CREATE TABLE oauth_identity_claims (
 provider TEXT NOT NULL CHECK(provider='github'), subject TEXT NOT NULL CHECK(subject~'^[1-9][0-9]{0,18}$' AND(length(subject)<19 OR subject COLLATE "C"<='9223372036854775807')),
 user_id BIGINT NOT NULL REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY(provider,subject), UNIQUE(provider,user_id)
);
INSERT INTO oauth_identity_claims(provider,subject,user_id)
 SELECT 'github',github_id,min(id) FROM users WHERE github_id~'^[1-9][0-9]{0,18}$' AND(length(github_id)<19 OR github_id COLLATE "C"<='9223372036854775807')
 GROUP BY github_id HAVING count(*)=1;
