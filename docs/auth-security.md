# 当前认证边界与验证记录

> 以下保留最初 d8f2b18 预览版的范围记录。最新实现与边界请以仓库 README、各业务模块 README、[迁移计划](superpowers/plans/2026-11-30-go-nest-full-parity.md)和[整合验证](verification.md)为准；全量迁移尚未完成。

本文件说明当前前端兼容实现，不表示已经通过 ASVS 认证或生产安全验收。实现前核对的稳定标准为 OWASP ASVS **5.0.0**（2025-05-30 发布）。

## 已实现的协议

- `GET /api/setup`、`POST /api/setup`：只有空库能初始化一个 root。事务 advisory lock 和部分唯一索引保护并发；历史d8版初始额度为零；024后新Root经Billing独立收据固定100M，已有/导入Root仅补marker不补款，两模式与marker同事务落盘；不内置密码或账户。
- `POST /api/user/login`：当前只实现用户名/口令。`GET /api/user/self` 使用管理端 Bearer，不接受模型 API Key。前端注册、OAuth、MFA、Passkey、密码加密开关必须关闭。
- `POST /api/user/auth/refresh`：使用 HttpOnly Cookie，事务行锁使同一 refresh 只能成功一次；原会话立即撤销，生成新的 access、refresh、sid。重放返回 401，不恢复旧会话。刷新保留原始 30 天绝对到期时间。
- `POST /api/user/auth/logout`：失效当前 Cookie 会话并清 Cookie，已匿名时幂等。`X-Auth-Session` 如存在必须精确匹配，否则 409/`AUTH_SESSION_MISMATCH`。客户端仅持 Bearer 而无 Cookie 时，不能用该退出接口撤销其它会话。
- Cookie 名 `new_api_refresh`，`Path=/api/user/auth`、`HttpOnly`、`SameSite=Strict`，无 Domain。公开入口 `PUBLIC_ORIGIN` 为 HTTPS 时设置 Secure。另有非 HttpOnly、`Path=/` 的 `new_api_has_session=1` 仅帮助前端跳过匿名刷新，不参与授权。
- access 有效期十分钟；会话最长三十天；当前没有额外空闲超时或并发会话上限。这一取舍用于当前本地兼容闭环，不能据此声称满足高保证会话策略。
- 刷新、退出、登录、setup 请求中，只要携带 Origin 就必须精确等于 `PUBLIC_ORIGIN`。`null` 和其它来源拒绝；无 Origin 的非浏览器 CLI 被明确允许。不从 Host、X-Forwarded-Host 或 X-Forwarded-Proto 自动推断可信来源。前端走相同站点代理，不为任意第三方开放凭据 CORS。

## 口令与尝试限制

- 新口令允许任意字符组成，15–128 个 Unicode 字符，原样校验，不截断、不大小写转换。scrypt 使用 N=131072、r=8、p=1、独立 16 字节随机盐、64 字节派生值，maxmem=192 MiB。
- 错误用户、不正确口令与禁用账户均返回同样 401 文案。未知用户仍执行同样资源参数的假派生值计算。
- 登录与敏感验证分别使用数据库原子计数：每账户每五分钟最多五次、每直接连接 IP 每五分钟最多三十次。账户键以 SHA-256 摘要保存；窗口到期后自动重置，不永久锁定。成功登录清除该账户登录计数，IP 计数仍保留。敏感验证计数目前包括成功操作，五分钟内连续多次敏感修改可能收到 429。
- 不信任任意转发 IP。生产反向代理后需按实际可信代理边界设计限流；目前共享代理 IP 的用户会共用 IP 配额。
- access/refresh/proof 均由 CSPRNG 生成，分别具有 256/384/256 位熵；只存 SHA-256 摘要。密码、原始 token、proof 和完整请求体不进入本模块日志。

## 单次敏感操作验证

`GET /api/verify/methods?scope=...` 与 `POST /api/verify` 目前只为 root 提供 password 重新验证。没有 `session` 自动放行或未实现 MFA 的回退路径。

支持范围及规范 context：

| scope | context |
| --- | --- |
| `channel.key.read` | `{ "channel_id": <positive safe integer> }` |
| `admin.user.create` | `{ "role": 10 }` |
| `admin.user.update` | `{ "user_id": <positive safe integer> }` |
| `admin.user.delete` | `{ "user_id": <positive safe integer> }` |
| `admin.user.manage` | `{ "action": "disable" \| "enable" \| "promote" \| "demote", "user_id": <positive safe integer> }` |

proof 有效期 120 秒，绑定当前用户、会话、精确 scope、键排序后的规范 context，额外 context 字段拒绝。业务服务必须从实际执行目标构造 scope/context，通过 `AuthService.consumeProof(req, scope, context)` 原子消费 `X-Security-Proof`，不能相信客户端自报范围。重复、过期、错误上下文/范围/会话均拒绝。

proof 消费与后续业务事务并不是同一个事务：业务失败时不会恢复 proof，前端需要重新验证。该设计允许失败关闭，禁止重放。关闭/删除用户与改密码的业务模块必须在其自身事务内撤销用户全部 `auth_sessions`；仅在鉴权时检查 `users.status` 不足以防止重新启用后旧会话恢复。

## 标准映射与限制

以下是选定条目的实现依据，不是全标准通过声明：

- ASVS v5.0.0-6.2.1、6.2.5、6.2.8、6.2.9：长度、无强制字符组合、原样校验和长口令支持。
- ASVS v5.0.0-6.1.1、6.3.1、6.3.8：已记录的限流、无永久锁定、泛化失败响应；没有声称统计意义上的抗计时枚举验证。
- ASVS v5.0.0-7.2.1 至 7.2.3：服务器验证、动态 opaque session token、CSPRNG 熵。
- ASVS v5.0.0-7.4.1：刷新/退出使旧会话失效；v5.0.0-7.4.2 的禁用/删除永久撤销必须同时由管理用户业务兑现。
- ASVS v5.0.0-7.5.3：敏感操作要求新口令验证及单次、到期、绑定上下文的 proof。

尚未实现或未验证：常用/泄露口令字典筛查（6.2.4/6.2.12）、自助密码修改和恢复（6.2.2/6.4.3）、MFA（6.3.3）、认证事件通知、用户管理全部会话、额外空闲超时、并发会话上限。敏感操作密码重新验证当前只签 proof，不轮换当前会话；因此不能完整声称满足 7.2.4。HTTPS/Secure Cookie 的实际部署、可信代理、CSRF Origin 缺失策略、持久审计和数据保留均需部署环境再验收。当前只在明确配置的 PostgreSQL 独立测试 schema 验证，不表示其它数据库兼容。

## 验证

首个失败用例：现有空 AuthModule 启动成功，真实 `GET /api/setup` 得到 404，断言应为 200；之后实现。

Node.js 24.21.0：

```sh
npx tsc --outDir work/auth-dist --rootDir src
AUTH_TEST_DIST=../../work/auth-dist node --env-file=.env --test test/integration/auth.test.mjs
```

测试必须显式提供 `DATABASE_URL`。测试每次新建随机 `auth_test_*` schema，只在其中执行迁移和业务查询，最终删除该 schema，不删除 public 或其它业务数据。覆盖首次状态、setup 并发/口令边界、泛化失败、完整前端 bundle/Cookie、访问过期/禁用、Origin/sid、refresh 轮换与重放、proof 错误范围/上下文/过期/单次、普通用户越权、退出双凭证失效及节流/摘要存储。

## 官方依据

- [OWASP ASVS 5.0.0 稳定版本](https://asvs.owasp.org/)
- [ASVS 5.0.0 Authentication](https://github.com/OWASP/ASVS/blob/v5.0.0/5.0/en/0x15-V6-Authentication.md)
- [ASVS 5.0.0 Session Management](https://github.com/OWASP/ASVS/blob/v5.0.0/5.0/en/0x16-V7-Session-Management.md)
- [Authentication Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html)
- [Session Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
- [Password Storage Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)


## 026当前GitHub边界

上文为历史预览记录。当前已实现口令注册/邮件恢复、PAT、TOTP/恢复码与GitHub三种仪式；具体认证方法与scope采用实时因素策略，不能用password降级已有TOTP。GitHub登录与刷新、首设密码及TOTP轮换保留真实login_method；新OAuth账号不伪造密码。state只保存HMAC，匿名浏览器nonce Cookie为HttpOnly/Path=/api/oauth/SameSite=Lax/HTTPS Secure，十分钟到期且单次消费；bind/verify必须原浏览器会话。

旧用户名绑定仅凭真实MFA或provider verified邮箱证据迁移；profile.email或同名不证明所有权。secret/token不公开、不存入flow。官方请求固定目的地、拒绝重定向、有界body/超时/取消；其他provider与PKCE尚未接入。详情、明确新增的资源限制及本地样本范围见[OAuth说明](../src/modules/oauth/README.md)。真实外部App验收仍待配置，不把合成transport当作真实授权。


## U5 已实现宿主的管理员安全操作

当前代码允许Admin10读取实际TOTP统计、重置严格低级用户TOTP及清除GitHub/email绑定；Root100按Go例外可管理自身/同级。入口先验证Admin角色与PAT静态路由scope，随后解析参数并检查Scoped目标/层级，最后消费精确`admin.user.2fa.disable/{user_id}`或`admin.user.binding.clear/{user_id,binding_type}` proof。事务等待后再次校验当前身份/目标；proof已消费时业务失败不恢复proof。

TOTP重置删除factor/恢复码，推进版本并撤销全部浏览器，不删除PAT/模型Key或改金额；Root自身重置成功不签新会话。绑定清除只清已实现字段与GitHub实际claim，不推进版本、不撤销会话或发邮件；旧邮箱待确认流程依既有当前邮箱检查失效，空邮箱noop不会撤销所有仪式。所有写在原锁顺序和同池事务中执行，并核对完整用户、凭证、规则与财务终态。

Go的管理员认证错误与verify/methods操作错误带`message_key`；消费proof的中间件错误不带该字段。全局出口依实际已匹配服务器路由区分，refresh保留原会话生命周期信封。统计使用Go float64原值ties-even，16用户/1启用为`6.2%`。内置类型按固定Go Unicode15简单小写及空白规范化；仅github/email实际可清，其他已知provider有效proof后501，未知类型按来源业务失败。有效custom provider proof请求仍在因素消费前501；Passkey等尚未实现。

本片不新增SQL迁移或修改历史030。测试使用随机隔离PostgreSQL/本地HTTP及官方Go禁网去敏样本；不执行真实账号重置/解绑或外部服务请求。实际发布与整轮结果见迁移基线及发布记录，不将本地通过等同于全Go验收。


U5 已实现宿主已随 `ca8fbcd` 提交，固定源码树 `906bca522839648596eed8ec79ee424215650e3f` 的完整类型检查、构建及 501/16/880/5 四类检查通过。此状态仅为代码验收，本批未部署；当前在线预览仍为 `aa31aaa`。Passkey、自定义 OAuth 和其余 provider 安全操作保持未实现。
