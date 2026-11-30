# GitHub OAuth 首片实施计划（Root 已批准实施，提交仍 hold）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Root 已确认 GitHub 三 intent、026、Auth/Security 窄 helper 与共享 NotificationsModule 必要装配；未获准修改 Root App/index/Settings 或提交。

**Goal:** 在保持原 New API 独立前端调用方式的前提下，提供 GitHub 登录、注册、绑定、现有绑定安全验证与管理员清除绑定的真实闭环。

**Architecture:** 新增单一 GitHub OAuth 业务模块；数据库保存散列 state 与加密授权上下文。GitHub 网络往返不持有事务锁，登录/MFA/会话复用 Auth，创建奖励只委托 Billing，原有 `users.github_id` 保留兼容。独立的新 state 表承载匿名登录，不放宽既有 `auth_flows` 的 actor 约束。

**Tech Stack:** NestJS 12、Node.js 24、TypeScript NodeNext ESM、TypeORM、PostgreSQL、Node 原生 fetch/crypto；不新增 npm 依赖。

## Global Constraints

- 本文不是已实现或已验证的能力声明。业务实现限于 Root 已批准范围；Root 装配、部署和提交仍由 Root 控制。
- 仅 GitHub OAuth App 的 authorization-code 登录；其他 OAuth、OIDC、Passkey、GitHub App 私钥/JWT、设备授权、仓库访问均不在完成范围。
- 保持原前端不修改：`POST /api/oauth/state` 与 `GET /api/oauth/github`；`/oauth/github` 是前端 SPA 页面。
- 首片不强制 PKCE。Go 源没有 PKCE，现有登录 hook 丢弃 `authorization_url` 后自行构造 URL；后续 PKCE 必须作为明确协议/前端片处理，不提供伪兼容开关。
- 沿用加密的 `go.option.*`、唯一 DataSource/QueryRunner、金额安全整数、既有注册奖励 gate。不得在 OAuth 宿主直接修改额度。
- 只使用本地合成 HTTP/SMTP 替身与专用 PG 随机 schema；不调用真实 GitHub、不发真实邮件、不改 Go 数据库。
- 保留原有 Go AGPL 归属与来源说明；新增/修改代码按 AGENTS 使用中文字段注释和 JSDoc。
- 025 已预留其他片；建议只使用 **026-github-oauth.sql**，不修改历史迁移。Root 接生产实体 index、AppModule、Settings 与能力声明。

## 1. 实际源契约与证据

审计基线：Go `/Users/qiaoran/Desktop/project/new-api` HEAD `f7561205e2b0da1ce72b885cd917b8baf07ffac0`。以下文件路径以该目录为根；Nest 衔接点以当前工作树为准，实施前重读最新冻结版本。

| 入口/行为 | 实际请求与结果 | owning source |
| --- | --- | --- |
| 发起 state | POST `/api/oauth/state`，JSON `{provider:'github',intent:'login'|'bind'|'verify',aff?,scope?,context?}`；成功 HTTP200 `{success:true,message:'',data:{flow_token,expires_at}}`，Unix 秒、10分钟。GitHub 不返回 `authorization_url` | `router/api-router.go:50`；`controller/oauth.go:23-144` |
| state 字段 | provider/intent/aff trim；aff 最多32字节、仅 login；scope/context 只准 verify；bind 要原 dashboard session + `X-Security-Proof`，scope=`account.binding.bind`、context=`{provider:'github'}`；verify 要原 session 及现有绑定 | `controller/oauth.go:44-112`；`service/security_verification.go:172-195` |
| 回调 API | GET `/api/oauth/github?state=...&code=...`，或 `error/error_description`。未知 provider400、state 缺失/失配/过期/已消费403；拒绝授权消费 state 后 HTTP200 `{success:false,message:error_description||error}` | `controller/oauth.go:147-286` |
| 登录完成 | HTTP200 `success:true,data:AuthBundle`：`access_token/token_type/access_expires_at/session`；Nest 已有额外 `user` 兼容数据保留。refresh 只写 Cookie，不进入 JSON | `controller/user.go:150-195`；`service/auth_session.go:44-50` |
| 登录要二次验证 | 不签 session/Cookie；`data:{require_verification:true,flow_token,expires_at,methods}`，5分钟。后续 POST `/api/user/login/verify` `{flow_token,method?:'2fa',code}` | `service/login_verification.go:12-92`；`controller/login_verification.go:18-42` |
| 绑定完成 | `data:{action:'bind',notification_warning:boolean}`，不登录、不发奖。事务重验原 user/sid/auth_version/session_version、原已消费 proof 授权，再写绑定；通知失败不撤销已提交绑定 | `controller/oauth.go:347-392` |
| verify 完成 | `data:{proof_token,expires_at,method:'oauth',scope}`。重新检查启用 provider + 当前绑定 = 发起时绑定 = 本次 `/user.id`；只发单次 proof，绝不 find/create/login/bind | `controller/oauth.go:292-308`；`service/oauth_verification.go:7-46`；`service/security_verification.go:285-290` |
| 自助解绑 | **不存在内置 GitHub 自助解绑路由**。`DELETE /api/user/oauth/bindings/:provider_id` 仅 custom provider；前端内置已绑定项显示 Bound，custom 才显示 Unbind | `router/api-router.go:148-150`；`model/account_security.go:70-122`；`web/src/features/security/components/account-bindings.tsx:254-275,320-341,401-420` |
| 管理员清除 GitHub | DELETE `/api/user/:id/bindings/github`；target-role 管理权限 + scope=`admin.user.binding.clear`、context=`{user_id,binding_type:'github'}`；成功 `{success:true,message:'success'}`，无 data。清除列，不调用 signup 或 last-login-method 自助解绑逻辑 | `router/api-router.go:162`；`controller/user.go:736-781`；`model/user.go:907-945` |

Go 的大部分配置、注册关闭、绑定冲突、已删除/已禁用、上游 OAuth 错误使用 HTTP200 `success:false` 业务失败；不得把所有失败改成200成功或向前端暴露上游 body/凭证。未知 provider400、state403、未登录401等身份边界仍使用实际状态。审计实现时逐项比对 source 的固定文案/错误码，复用现有 exception filter，不另建不兼容信封。

### 1.1 GitHub 网络协议与应用配置

- 配置名：`GitHubOAuthEnabled`、`GitHubClientId`、`GitHubClientSecret`。Go status 公开 `github_oauth`/`github_client_id`，绝不公开 secret（`controller/misc.go:55-56`）。Go enable 校验主要看 client ID（`controller/option.go:228-232`）；Nest 可明确要求有效配置才声明可用。
- 原前端授权 URL：`https://github.com/login/oauth/authorize?client_id=<id>&state=<state>&scope=user:email`，没有 `redirect_uri`、`code_challenge`（`web/src/lib/oauth.ts:42-44`）。因此真实回调落点由所配置 OAuth App 的 callback URL 决定，必须指向本 Nest 前端的 `${PUBLIC_ORIGIN}/oauth/github`；不能把 API `/api/oauth/github` 填成 SPA 回调，也不能默认仍指向 Go 前端。部署配置/真实 App 配置不在本片自动操作范围。
- code 换 token：POST `https://github.com/login/oauth/access_token`，JSON `{client_id,client_secret,code}`，Accept/Content-Type `application/json`，20秒。Go 无 code_verifier/redirect_uri（`oauth/github.go:47-105`）。
- GET `https://api.github.com/user`，Bearer token，20秒，要求200、非零数字 id、非空 login；账号主键使用十进制永久数字 ID，login 只作可变用户名/旧绑定候选；name/email 可空（`oauth/github.go:107-163`）。
- GET `https://api.github.com/user/emails` 仅旧用户名绑定迁移、没有第二因素时调用，只信 `verified:true` 的邮箱列表；普通 profile.email 不构成已有账号所有权证据（`oauth/github.go:165-202`）。
- token 只在单次服务器往返内使用，不写用户/flow/日志、不返回浏览器；不请求 repo/offline_access、不维护 GitHub refresh token。GitHub token 与网关 session refresh Cookie 完全不同。
- 新客户端只允许上述固定 HTTPS URL，不接受 body/settings 注入任意 endpoint；禁止自动跟随重定向；限制响应体与字段长度、20秒超时、调用方取消。测试通过注入专用 transport 连接本地 fixture，生产不可通过任意 URL 环境变量切换 host。合法数字 ID 必须精确解析，超出 JS 安全整数时拒绝而非发生 subject 舍入。

当前官方文档支持并推荐 state、S256 PKCE 和 redirect_uri；这与本 Go 基线不同。首片记录差异，不声称 PKCE 完成。后续需先改 GitHub 登录 hook 使用服务端 authorization_url，再让服务器保存加密 verifier、在 token exchange 发送 verifier，且禁止降级。

官方依据：[GitHub OAuth Apps 授权文档](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps)（Request identity 与 code exchange 两节，查阅2026-11-30）。

### 1.2 前端真实调用链

- `web/src/features/auth/api.ts:174-229`：state POST；bind 携 proof，login `skipAuthRefresh:true`；可读 object flow_token 和旧 string。`createOAuthFlow()` 只返回字符串，会丢弃可选 authorization_url。
- `web/src/features/auth/hooks/use-oauth-login.ts:69-100`：GitHub 点击先 logout/清认证，POST state，记录可选站内 redirect，再自行 buildGitHubOAuthUrl、同窗口跳转。
- `web/src/routes/oauth/$provider.tsx:206-230`：SPA 回来后同源 Axios GET API，传 code/state/provider error；跳过刷新，组件重复 effect 复用同一 promise。不能把该前端去重当服务器防重放。
- `web/src/lib/http-client.ts:49-51`：`baseURL:''`、`withCredentials:true`，同源 `/api` 反代条件下 HttpOnly Cookie 无需 JS 读取即可发送。
- bind/verify 通过 popup：popup 保存 provider/state/intent stamp，回到 SPA 后 postMessage 给 opener，由 **opener** 带原 Bearer 调 API；严格校验 origin/source/provider/state/intent（`web/src/features/auth/lib/oauth-popup.ts:100-124`）。不是让匿名 popup 单独绑定账号。
- `web/src/features/security/components/account-bindings.tsx:143-217` 与 `web/src/features/auth/secure-verification/api.ts:309-356` 已优先使用可选 authorization_url；但登录路径不如此，故首片不能悄悄只给服务端 URL 就宣称 PKCE 生效。
- 站内登录 redirect 经前端 sanitize；后端不接受任意 callback URL、回调 API不302到用户输入目标、不把 code/token 追加到任意外链。

### 1.3 state、session、Cookie 与重放的源事实

- `model/auth_flow.go:44-64,144-184,215-271`：32随机字节的43字符 base64url；只存 `HMAC('auth-flow-v1:'+SessionSecret,state)`，有 expiry/consumed_at，原子消费。
- 匿名 login flow 的 user/sid 为空；**Go 未设置匿名 OAuth nonce Cookie，也未把 state 绑定启动浏览器**。纯 bearer state 的随机性与单次性不能冒充浏览器绑定。
- bind/verify flow 绑定原 dashboard user/sid/auth/session version；PAT 没有 browser session、拒绝使用（`middleware/auth.go:161-178`）。callback 网络回来后、事务内再次验证；不能只查 state 启动时的角色。
- Go callback 在 token/user 往返之后才消费 state。并发可能有两次外部请求，只有一次消费成功；上游换码失败通常留 state 可重试。bind action 的事务失败会回滚消费。计划保留此可观察语义，不悄改“第一次请求先 claim 永久耗尽”；宿主不能因重试给第二个 session/奖励。
- 网关 refresh Cookie：`new_api_refresh`，Path=`/api/user/auth`、HttpOnly、SameSiteStrict、Secure 随配置；伴随 JS 可读 `new_api_has_session=1` 只是提示，不是认证（`service/auth_session.go:325-398`）。不从该 Cookie 授权 OAuth 绑定。
- Nest 继续保留现有 Origin/PUBLIC_ORIGIN 规则与 refresh 轮换；登录完成后使用现有真实 session，不生成另一套 OAuth-only session。
- Go的 session_version 不是当前 Nest 已有字段；Nest以原sid+auth_version+实时session启用/到期校验承接，现有刷新会撤销旧sid并发新sid，不能凭空宣称已校验不存在的session_version。跨refresh后的旧popup须重新发起，不把旧sid映射到新sid以放宽绑定。

**建议兼容增强（待 Root 确认）：** 仅匿名 login flow 增加每 state 独立 browser nonce Cookie。cookie 名 `new_api_oauth_<HMAC(state)前128bit>`，值32随机字节 base64url；DB只存 nonce HMAC，HttpOnly、SameSite=Lax、Path=`/api/oauth/github`、MaxAge600、Secure 按 PUBLIC_ORIGIN https；创建与回调均 no-store。POST state 校验已配置同源 Origin；随后 SPA 发同源 GET 自动携带，cookie不依赖初次跨站文档 GET。每个 state cookie 名不同，首次并发发起不覆盖、乱序完成只清自己；不采用“共享 nonce 缺失时每个请求重写”方案。callback 缺失/重复/伪造 nonce 必须403且无外部请求/无消费；合法 nonce 且原子消费成功或 provider error 后清自己。上游网络失败暂不清，遵循源可重试语义。浏览器 Cookie 数量/头长度和并发首次请求必须合成验证，不能把设计推断写成浏览器已验收。Cookie path 本身不是权限隔离；部署必须是独立可信同源前端，不支持把 Go/Nest 不同后端混用同一 `/api`。

### 1.4 账号、旧绑定与资金

1. `controller/oauth.go:399-424`：先按永久数字 subject 查已有绑定，包含软删占用；已删除不重建、已禁用不登录，不检查 RegisterEnabled 来阻止已有账号登录。
2. `controller/oauth.go:425-476`：旧 github_id 等于当前 login 且字符串含非数字才作为候选。全数字旧值不拿来与 login 比较。已有 TOTP/Passkey 时必须完成原账号第二因素才改写；无第二因素时必须 provider **verified** 邮箱匹配原账号规范邮箱。邮箱查询失败/无匹配不自动并号；不能仅因同名、profile.email 或客户端 user_id 成功登录。
3. 旧迁移只改写仍等于原 legacy_id 的行，目标数字 subject 不得属于别人；二次验证期间原绑定被修改时，Go 可完成真实 factor 登录但不重写（`model/account_security.go:154-178`；`service/login_verification.go:150-188`）。
4. `controller/oauth.go:480-568`：新用户只受 RegisterEnabled gate，PasswordRegisterEnabled/PasswordLoginEnabled 不阻止 OAuth；prefer GitHub login（20 UTF-8字节且未被现存/已删用户名占用），否则 `github_<maxID+1>`；display=name→login→GitHub User；规范 profile.email（可空），冲突拒绝，不合并既有账号。role1/status1/password为空。
5. state中的 aff 解析真实未删除 inviter，失效邀请码视无邀请；新用户 base quota 与邀请奖励源逻辑分别受配置/gate。Go 创建/绑定同事务，奖励部分在 post-commit；Nest 使用现有022更强同事务守恒合同，不能复制 Go 非原子记账。
6. 新 OAuth 账号通过 `Billing.readAccountCreationPolicy(client,secrets)` 持设置 shared lock，然后 `applyAccountCreationCredits({creationId,userId,entrypoint:'oauth_create',inviterId?},client,secrets)`；先 quota0 插用户。base 独立于 invite gate；invitee/inviter 只在 confirmed=true+terms=v1 发放，复用正数/溢出/收据/日志检查。无伪造 actorId，不调用 bootstrapRootCredit。
7. 没有 PASSWORD signup 默认 Key：Go OAuth FinalizeOAuthUserCreation 不调用 password Register 的 GenerateDefaultToken 分支；Nest 不调用023 `issueDefaultRegistrationToken`。登录已有用户、bind/verify/admin clear/legacy rewrite/import 均不发奖、不补发。
8. Nest 当前 `go-snapshot-importer.ts:118-122` 拒绝含 two_fas/passkey_credentials 的源快照；保留该边界，不把未迁移 Passkey silently 当无 MFA。首片支持当前已落地真实 TOTP/备用码；Passkey ceremonies 和 MFA 源迁移仍不算完成。

### 1.5 绑定冲突与权限

- 同一个 GitHub 数字 subject 已属任意账号（含软删）时 bind 拒绝，即使当前 owner 就是自己，Go precheck 也报 already bound；不以邮箱匹配绕过此约束。
- Go 可把 actor 已有 GitHub A 换成尚未占用的 B（UI通常不呈现该按钮，但直接API可操作），只更新所选绑定列，不覆盖整行快照；不借机改用户名、角色、邮箱或额度。
- verify 不是 login 的别名；发起/完成都必须是原 browser session、原 auth_version、当前同一 GitHub subject。完成 OAuth proof 不可让客户端自报 provider subject。
- 有 TOTP 时高风险操作不能回退 password/OAuth；没有 factor 且有密码时按源用 password；无密码时才用已绑定且启用的 OAuth（`service/security_verification.go:312-368,380-474`）。GitHub-only 新账号必须能借该 verify ceremony 设置密码/绑定其他方式，不能返回虚假的 password available。
- 内置 GitHub 自助解绑不添加路由。管理员清除使用现有管理目标规则；当前 Nest delegated admin 仍不支持，首片保持 root-only，不宣称 role10 完整覆盖。清除绑定本身源没有 auth_version/全会话撤销，不能无说明改成所有登录立即失效；但 pending verify/bind 必须靠重验当前绑定/原授权失效，不能凭旧快照成功。

## 2. 文件范围与待确认边界

业务组建议由本 agent 独占，Root 确认后才写：

- 新建 `src/modules/oauth/oauth.module.ts`：imports Auth/Security/Billing/Notifications，exports `GithubOAuthService`；无反向注入造成 Auth↔OAuth 模块循环。
- 新建 `src/modules/oauth/oauth.controller.ts`：POSTstate与GETgithub，no-store、critical limit、Swagger真实信封；未知provider不暴露其他实现。
- 新建 `src/modules/oauth/oauth.types.ts`：状态DTO/服务端受信主认证结果/流程payload/transport接口。
- 新建 `src/modules/oauth/oauth-flow.store.ts`：state HMAC、加密payload、expiry、原子消费、per-state Cookie；不保存 code/token。
- 新建 `src/modules/oauth/github.client.ts`：固定三个官方endpoint、响应验证、有界transport；生产无可注入URL配置。
- 新建 `src/modules/oauth/github-policy.ts`：纯配置/字段规范/启用判定，供 Auth/安全策略读取，不能注入 Auth 或发网络。
- 新建 `src/modules/oauth/github-identity.store.ts`：subject/legacy候选互斥锁、全范围占用与替换、canonical claim一致性。
- 新建 `src/modules/oauth/github-oauth.service.ts`：三种intent编排，网络完成后独立事务；登录返回bundle/challenge，绑定/verify不触发创建奖励。
- 新建 `src/modules/oauth/github-legacy.ts`：verified邮箱证据与延迟rewrite，只处理当前登录候选，不按email查找任意账号。
- 新建 `src/modules/oauth/github-binding.controller.ts`：仅DELETE `/api/user/:id/bindings/github`；更泛化`:binding_type`与其他provider不冒充已实现。实施前查Root/C是否已新增相同路由避免shadow。
- 新建 `src/modules/oauth/oauth.entities.ts`、`database/migrations/026-github-oauth.sql`。
- 窄改 `src/modules/auth/auth.service.ts`、`auth.types.ts`、`auth.controller.ts`、`src/modules/security/two-factor.service.ts`：统一主认证→MFA→session、proof服务端签发、精确GitHub bind/admin-clear context；password/refresh/session展示保留真实login_method；不夹setup/奖励/邮件恢复其他改动。
- 上述Auth序列化窄改需为当前self/profile增加只读 `github_id` 字段（现有GatewayUser/serializeUser未暴露，原账号绑定页依赖它）；只返回兼容绑定标识，绝不返回GitHubaccess token、secret或其他认证行。
- 测试新建 `test/unit/github-client.test.mjs`、`test/unit/oauth-cookie.test.mjs`、`test/integration/github-oauth.test.mjs`、`test/integration/github-oauth-concurrency.test.mjs`；真实密码/2FA/receipt回归复用既有tests，不删断言。
- 新建 `src/modules/oauth/README.md`；窄补 Auth/Security 文档当前能力。
- 经Root追加批准：新建 `src/modules/notifications/notifications.module.ts`，AuthModule与RecoveryModule仅导入/重导出该无Auth反向依赖模块，删除各自重复Mail provider，确保生产与fixture唯一发送实例；不改RecoveryService/023helper。

Root 拥有但本片交付时需接线的文件：`src/app.module.ts`（导入OAuthModule）、`src/infrastructure/database/entities/index.ts`（两个实体）、`src/modules/settings/settings.validation.ts`/`settings.service.ts`/`settings.defaults.ts`（只开放真实GitHub开关与client ID/secret保存，读取掩码/secret不回显；status公开 github_oauth/client_id）、根README/architecture/环境示例/全局OpenAPI。不动 package/worker/Relay/ApiKeys/Recovery、025或历史迁移。前端无需改文件。

## 3. 026 schema 草案（不是本轮落盘SQL）

### `oauth_flows` / `OAuthFlowEntity`

- `id BIGSERIAL` JS safe；`state_hash CHAR(64) UNIQUE NOT NULL`；`provider TEXT CHECK(provider='github')`；`intent TEXT CHECK(intent IN('login','bind','verify'))`。
- `user_id BIGINT NULL REFERENCES users(id)`；`session_id TEXT NULL REFERENCES auth_sessions(id)`；`user_auth_version BIGINT NULL`。login三个均NULL；bind/verify三个均非NULL。FK NO ACTION，不删账务/用户、无cascade。
- `browser_nonce_hash CHAR(64) NULL`（login必须非NULL，actor flows为NULL）；`payload_ciphertext TEXT NOT NULL`；`expires_at/created_at TIMESTAMPTZ`、`consumed_at TIMESTAMPTZ NULL`；expiry索引。
- payload仅 aff、原browser身份、已消费proof的服务器授权事实、规范scope/context、发起时绑定subject、provider配置指纹。无code、GitHubtoken、明文secret或任意客户端actor。
- 当前既有013 `auth_flows.user_id NOT NULL` 且purpose/actor XOR约束不能表示匿名OAuth；不要ALTER放松它。复用其login_verification用途，只扩其加密payload的受信字段。

### `oauth_identity_claims` / `OAuthIdentityClaimEntity`

- `provider TEXT CHECK(provider='github')`、`subject TEXT`（规范正十进制GitHub ID）、`user_id BIGINT REFERENCES users(id)`；PK(provider,subject)，UNIQUE(provider,user_id)；timestamps，FK NO ACTION、无cascade。
- 保留 `users.github_id` 原始字符串与导入兼容。此表给新增/改绑永久subject提供DB唯一约束；026只回填现存 **无歧义** 数字subject，所有重复/非法/旧用户名值原封不动且不选择任意owner。
- 导入器可能在迁移后才复制users：登录时锁内按`users.github_id`全范围查0/1/>1，唯一且与claim一致才懒建claim；重复/claim不同owner一律failclosed并去敏审计，不把缺claim当未绑定；新创建与换绑在同事务更新两者、管理员clear在同事务删除本owner claim/清列。
- 不新增全表历史唯一github_id索引导致旧库启动失败，不替历史用户合并、不修写账务。旧username迁移必须先满足源证据，再认领数字subject。
- 锁顺序：设置shared（仅需读取并冻结创建/启用策略的事务）→规范邮箱所有权锁→provider身份 advisory锁（数字/legacy按排序固定）→需写的既有用户按ID升序（inviter/actor/目标）→session→flow/proof→新用户/receipt。创建锁序不得与022在同事务的user/inviter顺序互反；实现阶段用并发回归核对实际SQL，禁止持DB锁进行GitHub请求。管理员clear先读目标无锁以识别subject，拿provider锁后再锁目标并重读，变化则重新开始。

## 4. 服务器内部接口草案

```ts
type OAuthIntent = 'login' | 'bind' | 'verify';
type GithubProfile = { subject: string; login: string; displayName: string; email: string };
type PendingGithubMigration = { legacyId: string; subject: string };
type PrimaryLoginFacts = { method: 'password' | 'github'; pendingGithubMigration?: PendingGithubMigration };
interface GithubTransport {
  request(url: URL, init: RequestInit): Promise<Response>;
}
```

- `GithubOAuthService.start(req,res,input): Promise<{flow_token:string;expires_at:number}>`：只允许github；消费bindproof并持久服务器授权；verify冻结规范context与当前绑定；login设置独立nonceCookie。
- `GithubOAuthService.callback(req,res,query): Promise<AuthBundle|LoginChallenge|{action:'bind';notification_warning:boolean}|SecurityProof>`：输入中没有intent/userId/subject可信事实，必须从state/当前会话/GitHub获取。
- `GithubClient.exchange(code,signal)`、`profile(token,signal)`、`verifiedEmails(token,signal)`：token不离开宿主内部；测试transport注入由测试Nest provider override，非HTTPbody/productionenv。
- `AuthService.completePrimaryLogin(client,req,lockedUser,facts)`：server-only，要求同active QueryRunner、已锁活跃user及当前auth_version；调用统一factor，再更新last_login/签真实session；password调用也复用；不接受HTTP客户端声明已认证。
- `AuthService.writePrimaryLoginResponse(response,result)`：提交后才写现有refresh/hint Cookie或返回challenge，任何回滚都不设置cookie。
- `AuthService.issueSecurityProof(client,identity,operation,method:'oauth')`：内部可信宿主使用；仍canonical context+锁内actor校验，随机proofhash持久60秒；GitHub宿主在同Tx检查provider与expected/current/actualsubject后才调用。不得把此方法开放HTTP直通。
- `TwoFactorService.startLogin(client,user,facts={method:'password'})`、`consumeLogin(...)`：加密payload含method+可选pendinglegacy，后续verifyLogin在签session同Tx执行CASrewrite；session表与bundle/refresh均保留github而非硬编码password。
- factor methods对无密码用户返回真实已绑定启用GitHub OAuth；有TOTP仍不降级，PAT不能使用popup OAuth。Auth不注入OAuthService，避免DI循环；纯Github policy/config读取可由现有database/secrets复用。

## 5. 分步 TDD 与独立审查 gate

以下命令均在工作树运行，Node24 PATH前置；编译独立目录，不覆盖root dist：

```sh
PATH=/Users/qiaoran/.nvm/versions/node/v24.21.0/bin:$PATH node node_modules/typescript/bin/tsc --outDir work/github-oauth-dist --rootDir src
OAUTH_TEST_DIST=work/github-oauth-dist node --test test/unit/github-client.test.mjs test/unit/oauth-cookie.test.mjs
OAUTH_TEST_DIST=work/github-oauth-dist node --test --test-concurrency=1 test/integration/github-oauth.test.mjs test/integration/github-oauth-concurrency.test.mjs
```

实际测试应沿现有测试编译目录约定读取 `OAUTH_TEST_DIST`，每套随机schema并finally清理。先独立根fixture证明404/501或实际失败，再实现，记录RED命令/断言而不只“缺文件”。如本机PG tunnel不稳定与Root协调既有隔离验证容器；不得自行触生产。

### Task 1：持久state + 官方协议客户端（可独立拒绝/验收）

- [ ] 写RED协议fixture：记录token POST精确body/headers；/user返回数字id和login；非200、JSON坏体、空token、空login、过大/舍入ID、超时、redirect、取消必须失败，错误/日志无token与secret。
- [ ] 写RED state测试：`login` shape/Unixexpiry；未知provider/非法intent/aff>32字节/非verify额外scope/context；两cookiejar搬运state403且无上游请求；state过期/replay403；首次并发两state独立cookie，乱序消费互不影响；取消授权单次消费。
- [ ] 落026与两个Entity、模块/控制器/flow/client，显示未完成登录分支失败，禁止先返回假AuthBundle；Root生产注册前保持capability false。
- [ ] 验证迁移旧库保留users.github_id与余额/receipt；历史重复数字ID不合并、删除绑定也占用；Repository关系metadata无需synchronize。
- [ ] 本地协议样本测试绿，独立审查后仅提交本任务明确文件；不得为提交带入Root装配或其他WIP。

### Task 2：现有登录/新用户注册 + MFA + 金额闭环

- [ ] 写RED真实callback：永久ID登录已有用户、disabled/deleted、RegisterEnabled=false已有仍可登录/新用户不可创建、PasswordRegister/Login关闭OAuth仍可用；只信GitHubuser响应，不信请求user_id。
- [ ] 写RED新用户字段：公开邮箱null/空、用户名已删占用/20字节边界/fallback、display fallback、email冲突拒绝无合并；角色额度字段注入被忽略。
- [ ] 写RED真实Billing：base/invitee/inviter三金额及v1gate，invalidaff无奖；同state并发只有一用户/receipt/session；不同state同GitHubsubject并发只有一个新账号/一次创建奖励；额度overflow/latefailedinsert整Tx回滚；GENERATE_DEFAULT_TOKEN=true仍无OAuth默认Key。
- [ ] 写RED MFA/legacy：有TOTP只返回5minchallenge无sessioncookie；正确TOTP/备用码单次、错误/锁定不回退；修改auth_version/revoke禁用期间不得发session；legacy同名无证据拒绝、profile.email不算证据、verified列表匹配才rewrite、all-digitlegacy不按login匹配、pendingrewrite等MFA成功同Tx完成；受影响绑定改变时不覆盖新值。
- [ ] 窄抽共享Auth主认证helper/真实login_method与factorpayload，旧password/refresh/security/recovery测试保持；无新增密码默认Key/Root补发路径。
- [ ] 新tests+既有Auth/TOTP/022/023/024定向回归绿，独立审查后精确提交。

### Task 3：bind、OAuth proof、管理员clear（GitHub完整安全闭环）

- [ ] 写RED bind：anonymous/PAT拒绝、缺proof/错context/replay拒绝、启动sid≠callbacksid拒绝；网络往返期间改密/撤销/禁用/配置关闭拒绝；subject已属自己/别人/软删owner均拒绝；换成未占用B只改github列，无角色/邮箱/额度/创建receipt变动。
- [ ] 写RED verify：当前expectedsubject三方一致才出methodoauth proof；换绑定/另一GitHub账号/另一scope/context/session/version拒绝；verify不创建用户、不改绑定、不登录不发奖；返回proof仅60秒且consumeProof单次；passwordlessGithub用户可用OAuth设置密码，有TOTP不能用OAuth降级，PAT不可popup。
- [ ] 写RED adminclear：普通用户/错proofcontext拒绝；源 `canManageTargetRole` 允许root管理所有role（包括root自身），非root要求自身role更高。Nest本片保持当前root-only，不新造禁止root同级/自身的规则；clear github无泛化provider假成功；clear与bind/login/verify并发不留下claim+column矛盾，错误rollback无半清。保留源不伪造自助解绑/last-login-method规则。
- [ ] 通知通过现有AccountMailService的测试替身验证：绑定/legacy成功后才发送，失败只notification_warning/审计，不撤销绑定；未配置投递不谎报已送达，不发真实邮件。
- [ ] 插入安全审计事件、Swagger实际schemas/状态，更新本模块README含源差异。独立审查问题关闭后精准提交。

### Task 4：Root 单独接线与独立前端无改动验收

- [ ] Root确认OAuthModule、两个实体一次注册，无错误FK/cascade；Settings秘密掩码/配置校验、公开flag/clientid仅在真实可用时开启，其他OAuth/Passkey保持false。
- [ ] 生产AppModule fixture不手补entities，跑state→fixtureGitHub→callback→self→bind/verify，routes不能吞email/oauth_specific/session API；声明Swagger与实际200失败/401/403一致。
- [ ] 原前端无改动协议样本验证：logout→state→原构造authorizeURL→SPAcallback→API；popup opener原Bearer与postMessage检查；有challenge去既有2FA页面；token不出现浏览器location/storage/log。
- [ ] 完整unit/PG/contract/smoke由Root冻结执行，README仅记录已过验证；真实GitHub OAuth App授权留作独立外部验收，不将合成fixture声称真人登录已验证。

## 6. 完成定义与残余

首片完成需要三种intent、已有/新用户/MFA/legacy证据、真实Billing单次性、管理清除绑定与原前端实际shape全部闭合。只通登录不能宣称GitHub安全账户生命周期完成。其他provider、Passkey、源MFA导入、PKCE、企业GitHub、自助内置解绑仍不算完成。生产GitHub App callback与真实一次授权验收由Root另行协调，测试过程不会触真实GitHub或发送真实邮件。

Root 已确认上述范围，另确认首次密码设置与共享 NotificationsModule/RecoveryModule 必要装配。生产 App/index/Settings、真实外部授权、最终提交仍由 Root 控制。
