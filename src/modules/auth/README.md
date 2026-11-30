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

U2 Auth/Security 实际 producer 使用独立 `AuditStorageModule`（仅依赖 Database）和 `AuditWriterService`。成功业务事务提交后 await 一次 best-effort；审计失败不撤销已提交的会话、PAT、因子或本人变更，不重试业务。原 `security_audit_events` 私有原子安全记录仍保留，不被改名、复制为完整 GoAudit；没有补写旧账号事件或虚构登录。

Go `controller/user.go` 的成功登录仅在完整主认证/MFA完成后记录 `login`；password 保留主方式，GitHub 只在审计里映射 `oauth:github`，原 session.login_method 仍是 `github`。挑战、错误口令/OTP、refresh/logout 与安全轮换不新造登录事件。`completePrimaryLogin` 内部仅构造待提交事件，异步 `writePrimaryLoginResponse` 在提交后 await Writer，并只返回原公开 bundle；内部 `loginAudit` 不进入 HTTP JSON。完整 User-Agent 在 `other.user_agent`，顶层由 Writer 截512码点；请求事实在入口首次等待前复制，不存 query/code/state/body/Bearer/Cookie。

已实现安全动作按 Go owning source 明确记录：成功 `user.security_verify` 只含 method/scope（OAuth另含provider）；四个本人 factor 成功动作；Root `user.2fa_disable` 的 operation 归属操作者，admin_info 冻结入场身份，目标/真实 proof.method 只放 params。本人密码字段非空/非null（含错误类型）才记录 `user.password_change` 尝试；注销记录 `user.account_delete` 成功/失败及成功时真实被删 PAT 数。错误只保留服务器状态/固定 code，不存原异常消息或 SQL。现有口令通知 warning 行为保留，有邮箱但未投递不伪称成功；本片没有新增通知传输能力。

所有本人安全事件是 `security`，无 admin_info；仅 Go 明确管理员动作是 `operation`。已验证 PAT 摘要只在本人安全事件 `other.op.params.token_ref`，不自动填写 row.token_ref，也不从 proof 哈希推导。`AuthContext.accessTokenRef`/`proofMethod` 是内部服务事实，不属于 GatewayUser 或 AuthBundle。

验证使用真实 HTTP/PG 随机 schema、合成 GitHub/邮件传输及独立 OTP 计算器；涵盖真正 audit_logs 记录、MFA 单次、密码/注销结果、PAT前后 grants、业务回滚无成功审计、审计DB失败保留业务成功。不访问真实 GitHub、不发信、不触碰旧/导入账号。

OAuth state/bind callbacks另沿 Go `controller/oauth.go:156–184` 的 attempt 时点：PG查验合法 bind flow 后，即使匿名或不同browser，失败事件owner仍取该PG行的user_id；actor_role取本次已验证可选browser真实角色，无有效身份为0，不读取flow旧Root角色。专用 `trustedFlowBindingAudit` 只构造审计事实，没有session/version/scopes，不能作为AuthContext/业务权限。匿名事件仅Root全站可见；不同有效browser也不能借审计facts完成绑定。凭证解析错误在对应TryUserAuth边界拒绝，不记录该callback attempt；无效/伪造state也不产生事件。成功 verify/bind 与 legacy GitHub迁移只在实际事务提交后记录；OAuth登录使用同一个最终登录出口，不重复记录。

旧 GitHub username→永久subject 的审计保留 Go 公开身份依据：失败只有 legacy_id/provider_user_id/固定reason（no_matching_evidence 或 verified_emails_unavailable）；成功 verified-email 迁移增加 verified_email_matched:true，MFA后迁移增加 verification_method:2fa。邮箱清单、上游token与异常原文不记录。拒绝分支用同步observer冻结已锁server用户事实，原身份交易仍按既有错误回滚，随后才写失败审计。Root清除GitHub绑定在原事务提交后记 `user.binding_clear` operation，owner为入场操作者、目标ID/name/bindingType/真实proofMethod仅进params；不新增自助解绑或改变角色/锁/凭证策略。

合法PAT命中OAuth session-only路由时，沿Go可选鉴权的匿名语义补合法bind flow失败审计（可信owner、role0、无PATref）；Node既有403 AUTH_SESSION_REQUIRED和身份拒绝完全保留。仅该已验凭证类型错误码进入此audit-only分支，401坏/过期令牌仍无attempt。没有把PAT升级为browser，合法flow也不被失败审计消费。

U4本人注销复用无Auth循环依赖的AccountLifecycleService：原account.delete空context及原因素校验先执行，Root方法403优先；成功soft只标deleted/推进版本、撤会话/删PAT，模型Key完整保留并因owner失效拒绝。兼容security_audit_events改为提交后best-effort，GoAudit成功/失败及真实撤PAT数仍由Auth冻结事实记录；审计失败不让已提交删除重试。成功PAT也只收到expired refresh Cookie，不签发/轮换浏览器身份；失败不清Cookie，原名字/path/secure/no-store保持。Core后备业务拒绝由SessionController映射Go200，不能覆盖正常Root proof403。

U4关闭已有owner晚写：refresh先当前user行锁，再旧session锁和锁后DB实时时钟/当前版本复核，然后原同事务轮换；verify保留原密码/TOTP验证与消费，只把最终proof INSERT纳user→原credential重验的事务。Scopes仍数据库原grant，角色要求与旧proofIdentity同一纯函数复用，未增加动态PATscope。`SecurityActorIdentity`只收窄敏感事务参数类型（id/name/role/credential/version/scopes），AuthContext和客户端Bundle不增加生命周期字段或财务快照。其它已经在user锁内的主认证、MFA、OAuth、因素和PAT宿主保留原逻辑。

指定会话撤销和revoke-others同样先锁当前user/原credential再写session，保持原404/计数及按匹配sid清Cookie；避免生命周期user→session与旧session→审计user-FK反序。永久真实PG屏障例在旧7eb两叶均捕获40P01，修复后Core先等待user、撤销完成后硬删除真实提交。logout/listSessions没有该审计FK写，不改。

## U5 已实现管理员安全宿主

TOTP reset和内置GitHub/email clear沿Admin>=10→PAT静态user:write→source参数/Scoped目标/层级→精确proof。目标层级只Root100例外或严格高于；proof仍由同一验证/消费实现管理，不新增动态PATscope。内置binding proof使用固定Go Unicode15 trim/simplelower及规范后32 UTF8bytes标准；非空unknown可签proof但无host能力。合法custom provider_id明确501且在因素/口令验证前返回，mixed/context错误是SECURITY_CONTEXT_INVALID400，不mint或消费因素。

共享mutateAdminSecurity只接受服务器调用与可信provider SQL回调：GOshared→policy exclusive→原provider namespace→稳定users→原credential当前重验，真RC/当前层级后执行原DML，再完整actor/target/Key/认证/财务/rules末核。callback只收到冻结id/role/email/github_id和opaque plan，不收req或完整秘密行。Root自重置有意version++/撤原browser，以精确预期验证，不要求旧session继续有效、不签新Cookie。其它refresh/revoke/U4/登录算法不变。成功后兼容与GoAudit均best-effort；审计故障不制造可重试重置。
