# Go 邮件与账号恢复 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 在独立 Nest 数据库中实现 Go 注册、邮箱验证、找回密码和邮箱绑定契约，邮件只用本地协议样本验证。

**Architecture:** 配置统一读取加密 `readGoOptions`；邮件传输不决定账号权限。020 保存散列验证码与绑定身份、版本和邮箱的持久流程；已有 AuthService 负责证明消费与事务内 actor 重验。Billing 是额度唯一入口，未装配奖励时非零奖励明确拒绝。

**Tech Stack:** Node 24、Nest、TypeORM 唯一 DataSource、PostgreSQL、nodemailer 10.6.2。

## Global Constraints

- 不修改原 Go、服务器、root AppModule/main/entities index/package 装配，也不修改 B 的018任务域。
- 每个批次先观察失败测试再实现；PG 只在协调后使用独立随机 schema，不启动新线上请求。
- root 持有015设置、021钱包；SMTP/Resend 均不连接真实邮件提供商验证。
- 不把 token/code/邮件正文/密码写到日志或公开错误；原子消费 token，事务内重验账号和 actor。

### Task 1: 用户资料与实时口令登录开关

**Files:** Modify `src/modules/auth/auth.types.ts`, `src/modules/auth/auth.service.ts`; Create `test/unit/auth-recovery-policy.test.mjs`.

**Interfaces:** `serializeUser(row): GatewayUser` 增加安全整数 `aff_count/aff_quota/aff_history_quota`；`login(req,res,input)` 实时读取 `PasswordLoginEnabled`，缺省 true。

- [x] 先测试白名单三字段精确数值、拒绝超安全整数及凭证排除；设置 false 时在口令校验/会话签发前拒绝。
- [x] 运行 `AUTH_RECOVERY_TEST_DIST=../../work/recovery-dist node --test test/unit/auth-recovery-policy.test.mjs`，观察断言失败。
- [x] 引入现有 SecretsService 和 readGoOptions，不新建设置源；实现白名单及 guard。
- [x] 独立编译、复跑该测试与既有密码单测，精准提交本批文件。

### Task 2: 邮件传输与策略

**Files:** Create `src/modules/notifications/account-mail.service.ts`, `src/modules/recovery/recovery-policy.ts`, `test/unit/account-mail.test.mjs`, `test/unit/recovery-policy.test.mjs`.

**Interfaces:** `AccountMailService.send({to,subject,html})` 读取同源选项，SMTP 或固定 Resend endpoint，失败不回退另一个提供商；`validateAccountEmail(email,options)` 返回 trim/lowercase 规范地址并执行 Go 50 字符/域名/别名规则。

- [x] 先写本地 SMTP EHLO/MAIL/RCPT/DATA 成功样本，以及缺配置、STARTTLS 不可用、SMTP 拒绝、无 auth 配置不得 AUTH；测试配置值不进入错误。
- [x] 测试 SMTP 默认587、显式TLS/465规则、强制LOGIN；Resend 固定端点验证请求体/状态/id，使用进程内 fetch 样本不发真实邮件。
- [x] 观察失败，再实现 nodemailer 传输；使用 `requireTLS` 与 `ignoreTLS` 区分 Go 显式 STARTTLS 规则，限制连接和发送时间。
- [x] 测试域名白名单默认9项、邮箱最大50字符、别名 `+.` 仅启用时拒绝；纯单测通过后提交。

### Task 3: 注册、邮箱验证与找回密码

**Files:** Create `database/migrations/020-account-recovery.sql`, `src/modules/recovery/recovery.entities.ts`, `recovery.service.ts`, `recovery.controller.ts`, `recovery.module.ts`, `test/integration/account-recovery.test.mjs`.

**Interfaces:** GET `/api/verification?email`；POST `/api/user/register`；GET `/api/reset_password?email`；POST `/api/user/reset` 仅接收 `{email,token}` 并返回服务器生成12位密码。注册返回 Go success 信封，不签发会话。

- [x] 先写真实 HTTP 失败用例：未配置邮件不得成功发验证码；注册关/口令注册关；启用邮箱验证必须验证实际6位 hex code；无验证时不保存客户端邮箱；越权字段忽略；已删除用户名不重用；非零奖励与默认令牌未装配501。
- [x] 先写 reset 不枚举未知/重复邮箱、发送失败清除仅同代 token、并发单次消费、版本推进与旧会话/待验证 flow 失效测试。
- [x] 020 新表保存 token hash、用途、邮箱、期限、消费状态；对规范邮箱用同一 advisory lock 串行化注册/绑定/重置，避免并发重复所有权。
- [x] 实现 EV 每IP2次/30秒及 Go CT 桶；Turnstile 开启但尚未装配时明确拒绝，不静默绕过。
- [x] 协调 root 的实体与模块装配；在独立 schema 运行集成、typecheck、build 后提交。

### Task 4: 受证明的邮箱绑定与变更

**Files:** Create `src/modules/recovery/email-binding.service.ts`, `email-binding.controller.ts`, `test/integration/email-binding.test.mjs`; Modify own `auth.service.ts`, `auth.controller.ts`, `src/modules/users/users.service.ts`, recovery module and README（既有PAT路由规则已覆盖邮箱绑定，无须改policy文件）.

**Interfaces:** proof scope `account.binding.bind` 精确 `{provider:'email',email:normalized}`；POST `/api/oauth/email/bind/start|resend`，POST `/api/oauth/email/bind` 接收 `{flow_token,new_code,old_code}`。

- [x] 先失败测试 proof 错 context 不消费、actor/version 重验、原邮箱变化失效、跨用户/会话/PAT不可移用、10分钟期限、60秒重发不延长期限且不重置5次失败计数。
- [x] 先失败测试口令 proof+已有邮箱必须旧新两码，2FA proof 仅新码并通知旧邮箱；部分发送失败废弃整个流程；并发新邮箱争抢仅一方成功。
- [x] 完成事务内验证、成功更新邮箱并消费流程；遵守 Go 本动作不轮换会话的契约，后续通知失败返回真实 notification_warning。
- [x] 完整受影响 auth/security/recovery 套件与本地邮件样本验证后精准提交。记录 OAuth/Passkey、历史会话/MFA导入和真实外部邮件仍未验证。

## 执行记录

- A：b633ce7，邀请统计白名单和实时口令登录开关，7项单测通过。
- B：b45c8c0，本地SMTP/TLS/PLAIN/LOGIN与Resend样本及邮箱策略；测试环境需要openssl CLI，运行时不需要。
- C：018f2a5，020验证码表、注册/重置HTTP；13项真实PG/HTTP通过。软删邮箱先红后绿；旧投递失败不撤销新版token、歧义邮箱、邮箱换主和待TOTPflow失效均验证。
- D：复用auth_flows/email_binding，单独actor与root-create撤销竞态；旧Users源在专属容器实际返回200/创建重复邮箱，回归测试确认红灯，再恢复当前实现复验。Go失败审计与验证码邮件HTTP200业务错误均先红后绿。
- 额外源一致性：Go持久布尔选项只认可字面true，缺省保留true，非规范导入值不得错误打开登录/注册。
- Auth两文件有外部编辑器的整文件格式变化；保留原样，以TypeScript AST排除位置/注释/引号/冗余括号对比，语义变化限D scope/context/Swagger和本批Go登录开关修正。
- 仍非完整Go身份迁移：OAuth/Passkey、NTLM、国际化/quoted邮箱、通知全语言、历史流程/会话迁移、后台清理及非零注册奖励/默认Token另列，不宣称真实外部邮件已验证。
