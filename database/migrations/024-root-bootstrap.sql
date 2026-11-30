-- 初始化状态与注册奖励分离；既有/导入Root仅由启动CheckSetup补marker，迁移不发任何钱。
CREATE TABLE system_setup (
 id SMALLINT PRIMARY KEY DEFAULT 1 CHECK(id=1),
 version VARCHAR(50) NOT NULL,
 initialized_at BIGINT NOT NULL DEFAULT floor(extract(epoch FROM now()))::bigint CHECK(initialized_at BETWEEN 0 AND 9007199254740991)
);
-- 首个Root独立金融收据，不伪造signup/钱包事件、操作者或聊天日志。
CREATE TABLE root_bootstrap_receipts (
 id SMALLINT PRIMARY KEY DEFAULT 1 CHECK(id=1),
 user_id BIGINT NOT NULL UNIQUE REFERENCES users(id) CHECK(user_id BETWEEN 1 AND 9007199254740991),
 amount BIGINT NOT NULL CHECK(amount=100000000),
 balance_before BIGINT NOT NULL CHECK(balance_before=0),
 balance_after BIGINT NOT NULL CHECK(balance_after=100000000 AND balance_after-balance_before=amount),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
