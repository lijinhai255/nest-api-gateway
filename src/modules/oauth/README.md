# GitHub OAuth 首片

本模块实现原 New API 前端的 GitHub `login`、`bind`、`verify` 三种仪式。Root 必须在 AppModule 导入 `OAuthModule`、在实体 index 注册 `OAuthFlowEntity` 和 `OAuthIdentityClaimEntity`，并在 Settings 接好真实配置后，才可公开可用标志。其他 OAuth、OIDC、Passkey 仍未实现。

协议基线为 Go `f7561205e2b0da1ce72b885cd917b8baf07ffac0` 的 `controller/oauth.go`、`oauth/github.go`、`service/oauth_verification.go`、`service/login_verification.go`；派生行为遵守本仓库 AGPL/NOTICE。详细来源和实施范围见 `docs/superpowers/plans/2026-11-30-github-oauth.md`。

## 配置与原前端

读取加密的 `go.option.GitHubOAuthEnabled`、`GitHubClientId`、`GitHubClientSecret`；Secret 不回传浏览器或写日志。生产客户端固定连接 `github.com/login/oauth/access_token`、`api.github.com/user` 和必要时的 `api.github.com/user/emails`，不接受自定义 OAuth host、不跟随重定向。

原前端仍自行构造 `https://github.com/login/oauth/authorize?client_id=...&state=...&scope=user:email`。本片不强制 PKCE，也不新增前端字段。配置的 GitHub **OAuth App** 的 callback 必须指向此 Nest 前端的 `${PUBLIC_ORIGIN}/oauth/github`；它是 SPA 页面，页面再调用 `/api/oauth/github`。首片没有自动变更外部 App 配置，不能把合成协议测试称为真实 GitHub App 已验收。

原 Go 没有匿名登录浏览器 Cookie 绑定；本片明确新增每 state 独立 HttpOnly nonce Cookie，原 Axios 的同源 `withCredentials:true` 调用不需修改。Cookie Path=`/api/oauth`、SameSite=Lax、600秒、HTTPS PUBLIC_ORIGIN 时 Secure。state 与 nonce 都只保存 HMAC；state 到期10分钟，单次消费。不同 state 用不同 Cookie 名，首次并发与乱序回调不会互相覆盖。state 被搬运到另一浏览器、目标 Cookie 重复、过期或已消费均拒绝。

同源 Origin 规则复用 Auth，不能从 Host/X-Forwarded 推测合法来源。除 Go 共享 critical 桶之外，state 发起另有每 IP 64次/10分钟的固定资源上限、每请求最多16个待完成登录 Cookie、Cookie头最多8192字节、state JSON最多8192字节；在大量用户共用出口时需要运维评估这项明确的新增限制。每次成功通过限流最多清除128条已到期超过一天的 flow，不重建库、不删用户/资金/活跃状态。

## 实际入口

| 入口 | 权限与结果 |
| --- | --- |
| POST `/api/oauth/state` | `{provider:'github',intent,aff?,scope?,context?}` → `{flow_token,expires_at}`；login 匿名；bind 要原 browser Bearer 和 `account.binding.bind` proof/context `{provider:'github'}`；verify 要原 browser Bearer 和规范操作范围 |
| GET `/api/oauth/github` | code/state 或 error/error_description；login 返回真实 AuthBundle 或5分钟 TOTP挑战，bind 返回 `{action:'bind',notification_warning}`，verify 返回一分钟单次 `method:'oauth'` proof |
| DELETE `/api/user/:id/bindings/github` | 仅 root，精确 `admin.user.binding.clear` proof/context `{user_id,binding_type:'github'}`；可管理自身，不伪造内置自助解绑 |

GitHub-only 账号 `has_password:false`，通过 `account.password.set` OAuth proof 设置首个密码时按原前端省略 `original_password`；锁内重验原密码状态，签发新会话并失效旧会话。已有密码走原 `account.password.change` 和旧密码校验。有 TOTP 时不能回退密码或 OAuth；PAT 不能冒充 popup browser session。

失败保留 Go 消费时点：换码/资料网络失败不消费；拒绝授权消费；login/verify 在身份业务前消费，因此业务失败也不能重放原 state；bind 在同一事务消费和写绑定，失败回滚。所有新用户/绑定/额度动作不持事务等待 GitHub。

## 身份与金额

GitHub `id` 用 Node24 JSON reviver 的原始数字字面值无损转为正 int64 十进制字符串；不经 Number 舍入。login 是可变名称，不是永久身份。现存/软删的数字 subject 占用不能被新账号接管。历史数字重复时拒绝歧义；026 只回填无歧义正 int64 claim，保留旧 `users.github_id` 原值，后续导入可在真实登录时锁内补 claim。

旧用户名绑定只有真实 TOTP/备用码，或 GitHub `/user/emails` 的 verified 邮箱匹配现账号邮箱，才能改写为数字 subject。profile.email、同名、客户端 user_id 都不能证明旧账号。MFA 的延迟迁移与签 session 同事务；期间原绑定已改变时保留新绑定。已删旧用户名候选可以创建独立数字身份，不能取得已删账号钱包；全数字旧值不按 login 迁移。

新 OAuth 用户只受 RegisterEnabled 控制；密码注册/登录开关不阻止 OAuth。角色固定1，密码为空，先以 quota0 创建，然后在同一 QueryRunner 调用022 `Billing.readAccountCreationPolicy/applyAccountCreationCredits`，entrypoint=`oauth_create`、无伪造 actor。base 与邀请奖励 gate 完全复用 Billing；重复登录、绑定、验证、旧迁移、导入都不发奖。023默认注册 Key 仅属密码注册，本片不会创建。用户名竞争时用序列主键构造有界 fallback，防止合并账号或重复发奖，不复制 Go 的 maxID 竞争窗口。

`oauth_identity_claims` 与兼容列在相同 provider 锁/用户行锁事务中变更。设置锁先于邮箱/provider/邀请码分配/用户锁；邀请码分配先于 inviter，inviter 先于新用户。管理员 clear 仅清绑定/claim，按源保留已发行会话，pending verify 则必须重验当前 subject。

Auth、Recovery 与 OAuth 通知共享一个 `NotificationsModule` 的 `AccountMailService` token；模块无 Auth/Recovery 反向依赖。通知在绑定/迁移提交后发送，失败不撤销安全变更。测试均注入本地传输，未发真实邮件。

## 验证与剩余边界

专用输出：`work/github-oauth-dist`；测试通过 `OAUTH_TEST_DIST=../../work/github-oauth-dist` 选择该树。协议用合成 transport/本地 HTTP server，PG 每套随机 schema 并 finally 清理。`github-oauth-upgrade` 对001..025旧库（按当前存在迁移）升级026，核对完整用户/余额/历史日志/marker不变，且不补 Root/注册奖励。

本片不执行真实 GitHub 授权，不提供 PKCE、其他 provider、自助 GitHub 解绑、委派管理员、Passkey ceremonies 或源 MFA 导入。既有 importer 对源 two_fas/passkey_credentials 非空的拒绝保留，不能静默绕过尚未迁移的第二因素。前端 Cookie jar/回调协议样本与真实浏览器跨站/GitHub App 外部验收须区分。

## 026 独立审查修复

GitHub已验证的公开显示名按Go原列语义完整保留，026将`users.display_name`改为TEXT；GitHub client仍限制资料字段1024字符，其它管理输入仍按既有128限制。本片不截断合法外部资料，也不把更长值当作另一个身份。

邀请码由OAuth与密码注册共用`common/account-affiliate.ts`，在同池活动事务中先取单一分配命名空间锁，再在所有用户（包含软删）查重。四位base62使用CSPRNG拒绝采样，最多64轮；熵故障/碰撞耗尽时整事务失败，不消费邮箱验证码、不插奖励/默认Key。026非空唯一索引是最后防线：历史重复会阻止升级，绝不重写代码或静默改变邀请归属；空历史代码可并存。钱包GET aff懒分配也共用命名空间，先取namespace再锁用户重验；已有来源代码原值返回，新码须UPDATE RETURNING与回读完全匹配，触发器抑制/改写整笔回滚。原钱包base64url替换`-`/`_`造成的字符偏差改为四位base62拒绝采样。

两个批量OAuth场景fixture在创建模块前保存并关闭共享CT，在finally恢复，避免20次/1200秒默认限流掩盖身份场景；生产CT完全保留，专属限流测试仍验证真实429。本片新增显示名128/129/1024、确定性邀请码碰撞/耗尽、Recovery验证码回滚、跨入口并发重试、软删唯一约束及历史重复迁移失败测试，均为合成协议/随机schema。

匿名nonce Cookie创建与清理的Path均为`/api/oauth`，真实浏览器会同时向state和callback投递，16项pending上限由按Path投递的Cookie jar协议样本验证；不是手工将callback-only Cookie塞给state。

GitHub首次创建普通账号时同样复用`ordinaryAccountPreferencesJSON()`，与密码注册/管理普通账号共用固定Go最终prefs（gotify_priority0和三块非admin sidebar）。只在确认需要新role1后绑定INSERT参数，真实入账后回读仍须一致；该新建分支携带私有expectedNewPreferences标记，在Auth最后写last_login_at与会话之后再查实际setting，否则账号/claim/奖励/会话同事务回滚且不写认证Cookie。已有数字身份、legacy迁移、bind/verify、重复登录和历史/导入行不会回填；已个性化偏好不被登录覆盖。此存储偏好不改变模型/分组/菜单权限或原凭证与计费策略。

U4保留soft的GitHub兼容列与永久claim占用，不能借匿名callback重建已软删owner。hard由统一Core同事务清live兼容身份/claim/owner flow，公开选择排purged，用户名INSERT的ON CONFLICT使用与030相同的`WHERE purged_at IS NULL` partial index predicate。已hard身份可经真实GitHub协议建立新ID/新receipt，不把旧flow、session、钱包、权限或档案恢复到新owner。bind/verify begin和callback原已在当前user/credential行锁下创建flow/proof，这些授权与MFA顺序不改；匿名login flow无owner，不误删全站匿名流程。未实现provider/Passkey/上游revoke不算已交付。

## U5 内置管理员清绑定

DELETE /api/user/:id/bindings/:binding_type支持真实github/email，沿Go Atoi→规范空type→零ID业务错误→Scoped目标/层级→精确admin.user.binding.clear proof。Admin10仅低级，Root100可自身/同级；disabled未删目标允许。成功{success:true,message:success}无data，已有空绑定新proof幂等成功。已知缺宿主discord/oidc/wechat/telegram/linuxdo在proof后明确501，未知type消费proof后来源invalid binding type普通200；不假成功、不声称其它OAuth/Passkey已迁移。

GitHub清兼容ID及本owner claim，先按现subject域锁定并重验preview。email只在原规范邮箱namespace下清email字段；不推进版本、不撤session/PAT、不删flow/reset、不发邮件或改钱。旧非空邮箱流程/重置链接依当前email校验失败；原本空邮箱的幂等clear不额外撤销pending邮箱流程。没有来源不存在的管理员last-login保护，也不实现自助解绑。两分支共同Auth事务全集合末核及提交后安全审计，保留proof前目标名/入场actor事实而不记录邮箱/凭证/proof。
