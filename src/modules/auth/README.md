# Auth 模块

管理端登录、服务器会话和当前有限的 root/user 授权。API Key 鉴权在 api-keys，管理会话不可代替模型调用凭证。

身份导入兼容切片支持三种密码读取：既有 Nest `scrypt$131072$8$1$...` 、旧Go bcrypt（2a/2b/2y、cost4–14、输入最多72字节防静默截断）与 Go `common/account_password.go` 生成的 `$argon2id$v=19$m=19456,t=2,p=1$...`。Argon2id 使用 Node>=24.11 原生异步crypto.argon2（16字节盐、32字节输出），该算法无需额外依赖；历史bcrypt读取使用bcryptjs@3.0.3。不正规化密码、不重置或批量改写 hash。读取只接受精确成本和规范无padding Base64，拒绝异常成本、版本、编码及超长输入。setup/admin-create与自助安全密码轮换统一按Go8–128字符+Argon2id写入；已有scrypt仍保持可验证。

会话校验、刷新和API Key JOIN均读取最新用户状态，并排除deleted_at非空记录。成功登录更新last_login_at。原有30天会话/10分钟access Bearer、刷新轮换与防重放、root口令step-up proof保持原实现；不会导入Go活跃会话或旧users.access_token。

登录实时读取同一加密Go设置的 PasswordLoginEnabled（默认true）；false时返回Go业务失败，不查询密码或创建会话。登录与self用户白名单提供真实 aff_count/aff_quota/aff_history_quota 安全整数，钱包写入仍只由Billing负责。

006-identity-parity.sql增量扩表，不修改已执行001迁移。导入映射：Go users.password→password_hash、group→group_name、Unix秒created_at→timestamptz、aff_history→aff_history_quota；setting原始JSON文本、deleted_at、last_login_at、auth_version、外部绑定ID与邀请统计保留。外部ID保留来源元数据；只有Root装配OAuthModule且配置真实GitHub时可使用对应github_id，其他provider仍不可用。setting进入浏览器前移除Webhook/Gotify/Bark等通知连接凭证；数据库原始设置保留以备后续迁移。不要复制verification_code、旧面板access_token、Go会话或MFA秘密到浏览器。

当前不是完整Go身份模块迁移。RecoveryModule现提供注册/邮件验证/找回密码及password/TOTP proof授权的邮箱绑定变更，需根应用显式装配；范围与限制见../recovery/README.md。尚未实现：GitHub之外的OAuth/OIDC及第三方绑定、Passkey/WebAuthn及其绑定授权、Go会话和历史长期access_tokens迁移、完整多角色资源授权、通知全部模板与全部用户偏好执行。启用MFA的来源账户不得因此降级为仅密码登录，导入应先确认源MFA状态或保持账号不可登录，等待对应MFA来源映射及验证器。

验证：test/unit/account-password.test.mjs覆盖Go PHC和参数边界；test/integration/identity-parity.test.mjs在随机独立PostgreSQL schema验证无重置登录、旧scrypt、偏好保留、48字符Key、来源分组和软删除。测试中的口令/Key均为合成fixture，不使用源数据库凭证。

Security切片A/B/C现提供真实会话列表/撤销、本人密码轮换与普通账号软注销、nap_ scoped长期管理凭证、TOTP/恢复码及登录第二因子，详见../security/README.md。Proof范围account.password.change/account.delete只授权本人空上下文；已实现admin.user.*前置现按Go role>=10，业务目标gate仍由各宿主执行，channel.key.read仍Root-only。所有浏览器会话绑定users.auth_version，安全变化后旧Bearer/刷新不能复用。


首次Root初始化已按固定Go源码对齐：新Root固定100M且显示Root User，额度/加密SelfUse与Demo模式/持久marker同事务；旧或导入Root只补状态不补钱。完整细节与明确保留的空库/用户名安全差异见[SETUP.md](SETUP.md)。生产实体由唯一DataSource注册，初始化不调用注册邀请或默认Key。

GitHub 主认证使用独立 OAuthModule，复用本服务的 MFA/opaque 会话/proof；详情见 `../oauth/README.md`。GitHub-only 用户的 `has_password:false` 与 `account.password.set` 绑定原前端首次密码语义，不要求不存在的旧密码；OAuth公开开关由Root装配后配置。

敏感事务的`assertSecurityActor`先锁当前用户及原browser/PAT，重验status/deleted/auth_version/scopes；拿到行锁后再用独立SQL与数据库`clock_timestamp()`校验已锁凭证的实际到期。不能用事务`now()`，也不能仅依赖FOR UPDATE之前WHERE计算的实时时钟：设置锁或未变化tuple行锁等待都可能跨过到期。browser同时要求access与绝对session未到期；PAT保留0永续、finite按Unix秒严格大于当前DB时钟。过期统一401，创建/奖励/审计不得继续，原login_method与绝对会话时间仍供安全轮换复用。独立`auth-actor-expiry.test.mjs`用真实PG锁等待事件与DB实际到期屏障验证上述竞态及有效凭证正例，全部为随机schema/合成身份。

`GatewayUser`与`serializeUser`遵循Go `buildSelfUserData`的本人资料隐私边界，明确排除管理员`users.remark`。口令登录、self、refresh、密码轮换及GitHub认证共用该投影，不能把管理员备注随AuthBundle返给被备注用户；数据库原备注保持不变。管理列表/详情的备注须由Users独立DTO从原行显式投影，不通过本人DTO继承。`auth-self-privacy.test.mjs`用真实HTTP、随机PG和合成GitHub/邮件传输验证各认证输出不含管理员marker或remark键，且存储值不被隐私投影删除；不改变任何凭证策略。

U2 Core把同步基础序列化与异步本人权限视图区分：`serializeUser`仍为同步白名单，`admin_permissions:{}`只表示尚未投影，不能作为授权；公开`projectSelfUser(row, client?)`通过无进程cache的AuthorizationService返回完整3资源7动作布尔矩阵。login、self、refresh、MFA、GitHub主认证及密码/安全轮换统一使用该异步投影。`issueSession`在INSERT会话之前读取同事务矩阵，失败回滚刷新撤销或账户变更，且提交前不写新Cookie。普通同步管理投影/API Key内部身份不变，Users本人资料出口由其宿主显式await该公开方法。

本人权限只是读取时点UI视图；方法不在已持用户/session锁的深层偷偷取得策略锁，写授权须由各业务宿主在交易入口先policy shared/exclusive、再actor/凭证锁后实时检查。Root/member按Go角色短路，Admin读取当前规则；未知/损坏规则不能用旧进程缓存或默认allow降级。U2完整权限宿主与Audit由其它域同时整合，本Core不单独宣称所有资源已接线。

已实现的`admin.user.*` proof前置按Go仅要求当前role>=10；`channel.key.read`仍Rootexact100并保留factor策略。PAT的admin.user proof仍精确要求`user:write`，PAT不能管理access_tokens或签登录proof。`admin.user.create`上下文只接受合法10/100，两个context单次且不可互换；允许签{role:100}不允许创建第二Root，Users仍负责目标/层级与矩阵Root gate。scope、TTL、method锁定、原凭证/version绑定及锁后实时expiry没有放宽。
