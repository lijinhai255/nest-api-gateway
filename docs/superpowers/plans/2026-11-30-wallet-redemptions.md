# Wallet and Redemption Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 实现原版前端使用的14个兑换码/钱包/推广额度/充值历史接口，无真实支付调用。

**Architecture:** WalletModule组合RedemptionsModule和现有Auth/Billing。兑换与推广转入的唯一资金变更入口是Billing新增委托，事务内读取原版compliance gate、锁定资源和用户、写wallet_transactions；兑换日志关联真实钱包交易而非聊天预留。历史充值只读，导入不重放额度。

**Tech Stack:** Node24、Nest12、TypeScript ESM、唯一TypeORM/PG池、node:test、原生HTTP测试、独立Docker verification网络。

## Global Constraints

- 仅自有新wallet/redemptions模块、billing/wallet-accounting.ts、BillingService新增委托、021、wallet实体与本域测试；不修改既有pricing/preflight/legacy路径。
- Root负责App、UsageLogEntity/index、Importer和015compliance专用写接口；金额500000单位/USD，JS安全整数。
- 兑换码hash索引+AES-GCM密文；授权管理员前端仍看到原版key，模型API Key不能管理钱包。
- 不创建支付会话、不调用短信/邮件/支付、不访问Go库；021不改已应用迁移。

### Task 1: Contracts and regression tests

**Files:** `test/unit/wallet.test.mjs`, `test/integration/wallet-redemptions.test.mjs`。

- [x] 先写输入/搜索/gate及HTTP缺失功能断言，观察RED。
- [x] 集成覆盖权限、gate、CRUD/状态/批量/过滤、密文存储、并发兑换、overflow回滚、再次启用独立generation、推广转入、历史owner/30天窗口。
- [x] 资金断言同时检查余额、wallet事务、type1日志、无chat reservation；失败不得消耗兑换码。

### Task 2: Native tables and Billing transaction

**Files:** `database/migrations/021-wallet-redemptions.sql`, `entities/wallet.entities.ts`, `billing/wallet-accounting.ts`, `billing.service.ts`新增委托。

**Interfaces:** `redeemWalletCode(userId,codeHash,secrets):Promise<number>`、`transferAffiliateQuota(userId,amount,secrets):Promise<void>`；两者内部重新读取confirmed=true且terms=v1，并共享设置锁，禁止控制器绕过。

- [x] 创建redemptions、top_ups、wallet_transactions及usage_logs.wallet_transaction_id与live约束；不给历史记录伪造新账务。
- [x] 编写并发/容量受控的code CAS+credit+日志同事务、affiliate debit+credit同事务；用BigInt检查额度边界。
- [x] 用独立PG随机schema验证失败rollback和唯一generation交易。

### Task 3: Fourteen HTTP routes and frontend shapes

**Files:** 新`wallet/**`、`redemptions/**`。

- [x] 管理代码8路由要求role>=10并复用PAT路由授权；返回完整原版字段，no-store。
- [x] 钱包6路由要求当前用户，复用CriticalRateLimit；affiliate最小转入500000且history不变。
- [x] user充值历史仅owner和最近30天，admin全部时间，原版trade_no LIKE转义/有限通配符。
- [x] topup/info仅真实启用redemption，在线支付能力false；未覆盖支付/补单/奖励派发明确不计完成。
- [x] Swagger真实请求/响应、权限、单位和错误，不用catchall成功。

### Task 4: Verify and deliver

- [x] 本地隔离tsc/unit；远程`nest-gateway-verification:6f707526`独立容器复制自有源码/021/tests后tsc与随机schema真实HTTP/PG测试。
- [x] 同步Root实体/Importer映射字段，确认Root WIP没有纳入本域提交。
- [x] 记录Go与本批未覆盖的所有支付/手工补单/邀请奖励分支；仅明确自有文件提交并报告测试证据。

## Verification evidence

2026-11-30：初始缺失模块/输入断言观察 RED；敏感服务器字段断言再观察 Missing expected exception，随后实现拒绝。远程隔离 Node24 容器 tsc exit0；钱包单测3 + HTTP/PG主套件及9子测试10 + 任务账务主套件及9子测试10，共23/23通过。本地 npm run typecheck exit0。021仅随机测试schema应用，未修改正式数据。
