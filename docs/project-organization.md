# 项目组织说明书

这份文档解释 **Nest API Gateway 的实际文件组织、每个文件的作用、模块之间如何协作，以及修改功能时从哪里入手**。适合第一次阅读项目、交接维护和规划下一轮迁移。

盘点日期：**2026-12-01**。按当前受 Git 跟踪的源码整理，共 **648 个文件**（含本说明书），其中 `src/` 为 **331 个文件**；测试目录有 **84 个单元测试入口文件**、**94 个集成测试入口文件**。这些是文件数量，不是测试用例数量。文档基于业务提交 `ca8fbcd` 之后的当前文档整理，不自动证明线上版本一致。

只盘点公开源码。不读取或列出真实 `.env`、数据库备份、访问令牌、生成结果、本机 `work/` 和 `.git/` 内部资料。`node_modules/`、`dist/`、`coverage/` 属于安装/构建/验证生成物，不逐个列入源码组织。

后续增加、删除或移动文件时，需要同步更新本说明书的目录树和逐文件清单。项目当前能力与未完成功能以 [README](../README.md) 的清单为入口，验证证据见 [verification.md](verification.md)。

## 阅读导航

1. [先理解各层职责](#先理解各层职责)。
2. [沿着一次模型请求阅读](#沿着一次模型请求阅读)。
3. [完整文件组织树](#完整文件组织树)。
4. [逐文件职责手册](#逐文件职责手册)。
5. [按需求定位修改入口](#按需求定位修改入口)。
6. [数据库结构与运行资料](#数据库结构与运行资料)。
7. [建议的阅读顺序](#建议的阅读顺序)。

## 先理解各层职责

可以把项目理解成一个有明确分工的组织：

| 角色 | 代码位置 | 负责什么 | 关键边界 |
| --- | --- | --- | --- |
| HTTP 接待与协议出口 | `*.controller.ts`、`openapi.ts` | 路由、输入、身份入口、响应格式与接口文档 | 路由存在不代表业务已经迁移；控制器不直接改钱包 |
| 流程协调 | `*.service.ts`，尤其 `relay.service.ts` | 按顺序调用权限、渠道、插件、上游与账务 | 有网络的阶段和持锁事务阶段需要明确区分 |
| 规则与合同 | `*.policy.ts`、`*.protocol.ts`、`*.types.ts`、`*.input.ts` | 输入规则、角色判断、类型与 Go 协议兼容 | 客户端不能伪造 actor、scope、内部可信标记或最终计费事实 |
| 权限部门 | `auth/`、`security/`、`authorization/` | 验证谁在调用、当前角色、PAT scope、资源规则和 proof | 浏览器会话、管理 PAT、模型 API Key 各有用途 |
| 渠道与供应商 | `channels/`、`providers/` | 渠道存储/选择和真实供应商协议 | 选择器与协议适配分开；当前无完整跨组重试 |
| 财务部门 | `billing/`、`pricing/`、`wallet/` | 报价、预算预留、实际费用、退额和资金流水 | Billing 是业务额度变更统一入口；结果未知时保留待对账 |
| 后台执行部门 | `task-runtime/`、`worker.ts` | PostgreSQL job、租约、fencing、轮询和产物 | API 默认不执行消费循环；历史任务不自动重放 |
| 数据与档案 | `infrastructure/database/`、`database/migrations/` | 唯一 DataSource、显式实体、事务与 SQL 结构演进 | 不开 synchronize/dropSchema，不直连 Go 生产库 |
| 记录与查询 | `usage/`、`audit-storage/`、`audit-reader/`、`observability/` | 请求历史、审计、导出与性能 | 历史快照不能用当前名称/角色覆盖；不得泄漏秘密 |
| 质量与运营 | `test/`、`scripts/`、`deploy/`、`docs/` | 回归、兼容盘点、启动检查、运行配置和交接 | 本地样本成功不等于真实厂商或全站前端已验收 |

### 常见文件后缀怎么读

| 文件形态 | 在本仓库里的含义 |
| --- | --- |
| `*.module.ts` | Nest 依赖注入/控制器装配，决定服务如何被其他模块使用；少数早期模块仍为空壳，下面逐个标记 |
| `*.controller.ts` | HTTP 接口和响应契约，通常调用业务服务 |
| `*.service.ts` | 可注入的业务服务或基础服务；具体写入权限仍由所属模块约束 |
| `*.types.ts` | TypeScript 类型合同，本身不产生数据库结构 |
| `*.entity.ts` / `*.entities.ts` | 显式 TypeORM EntitySchema，不靠类名自动同步数据库 |
| `*.policy.ts` / `*.protocol.ts` | 角色/分组等纯规则，或固定 Go 输入、输出与业务错误语义 |
| `*.integrity.ts` | 事务预期状态与最终回读核对，防止数据库触发器抑制或改写被当作成功 |
| `*.schema.ts` / `*.schemas.ts` / `*.swagger.ts` | HTTP/OpenAPI 结构说明；运行时校验要同时看 input/业务代码 |
| `*.test.mjs` | Node 测试入口；测试中的模拟上游不是生产厂商实现 |
| `*.sql` | 显式数据库迁移；结构变更不能只修改实体而不增加迁移 |
| `README.md` | 该目录的职责与边界；预留文档不等于目录已有可执行源码 |

### 当前必须分清的预留目录

- `providers/adapters/anthropic/`、`providers/adapters/fashn/`：只有规划说明，尚无可执行适配器。
- `providers/registry/`、`providers/contracts/`：只有分层设计说明；真实代码目前在 ProviderService 和各实际类型文件。
- `infrastructure/queue/`、`infrastructure/storage/`：没有 Redis/BullMQ 或对象存储客户端实现。当前任务队列是 PostgreSQL，产物受控访问在 task-runtime。
- `modules/tasks/`：三个模块文件为早期装配壳，真正任务服务和 Worker 在 `modules/task-runtime/`。
- `billing/ledger/`：只有职责说明；实际账务写入在上级 Billing 文件。
- `test/e2e/`：只有验收约定，没有完整浏览器端到端测试脚本。
- `plugins/builtin/`：21 份工厂源码并非 21 个已可调用的真实厂商宿主。具体可执行性由注册表与 task-runtime 判断。

## 沿着一次模型请求阅读

### 同步聊天与 SSE

```mermaid
flowchart TD
    A[客户端 POST /v1/chat/completions] --> B[RelayController / chat.input]
    B --> C[ApiKeysService: 身份与策略]
    C --> D[Models / Channels: 分组、模型与渠道]
    D --> E[RequestProcessing: 冻结计划与请求插件]
    E --> F[Pricing / Billing: 冻结价格与预留]
    F --> G[ProviderService: 最终协议与受控出站]
    G --> H[JSON 或 SSE 完整性 / 回复插件]
    H --> I[Billing: 结算、明确退额或待对账]
    I --> J[Usage / Performance / 客户端响应]
```

图表示职责顺序，具体分支、异常和流式释放以 `relay.service.ts` 为准。入站鉴权、插件拒绝、未实际发出、已发出但结果未知、完整成功是不同状态；不能统一 catch 后退额重发。已开始的 SSE 不能再追加普通 JSON 错误。

重点文件：[控制器](../src/modules/relay/relay.controller.ts) → [输入](../src/modules/relay/chat.input.ts) → [主编排](../src/modules/relay/relay.service.ts) → [Provider](../src/modules/providers/provider.service.ts) → [账务](../src/modules/billing/billing.service.ts)。

### 异步任务

API Key → TaskRuntimeController → 真实可执行插件/计费校验 → 创建持久 job 与预算记录 → 显式开启的 TaskWorkerService 领取租约 → 受控提交/轮询 → 终态结算/待对账 → 产物授权读取。

`plugin_jobs` 是新执行的调度事实，`task_history` 也可能包含导入的只读旧记录，两者不能混为同一个待执行列表。多个 Worker 靠数据库租约和 fencing 协作；不是 Redis 消息一到就重新 POST。

### 管理员修改用户或渠道

Controller → 当前会话/PAT 与角色门 → 静态 scope → 当前资源权限/proof → 固定锁顺序 → 同连接重验 actor 与目标 → 计划内写入 → 最终回读核验 → 提交 → 去敏审计。涉及资金时调用 Billing；涉及账号删除时调用 AccountLifecycleService。不同宿主只按其实际契约执行，不能用通用成功信封覆盖 Go 原有业务失败。

## 完整文件组织树

下面逐项列出本次盘点的公开源码。每个叶子文件都在后面的职责手册中有对应条目。

```text
nest-api-gateway/
├── database/
│   └── migrations/
│       ├── 001-auth.sql
│       ├── 003-channels.sql
│       ├── 004-api-keys.sql
│       ├── 005-billing.sql
│       ├── 006-identity-parity.sql
│       ├── 007-observability.sql
│       ├── 008-channel-parity.sql
│       ├── 009-go-snapshot.sql
│       ├── 010-catalog.sql
│       ├── 011-security.sql
│       ├── 012-access-tokens.sql
│       ├── 013-two-factor.sql
│       ├── 014-pricing.sql
│       ├── 016-channel-status.sql
│       ├── 017-plugins-tasks.sql
│       ├── 018-plugin-jobs.sql
│       ├── 020-account-recovery.sql
│       ├── 021-wallet-redemptions.sql
│       ├── 022-account-creation-credits.sql
│       ├── 023-default-registration-token.sql
│       ├── 024-root-bootstrap.sql
│       ├── 025-signed-wallet.sql
│       ├── 026-github-oauth.sql
│       ├── 027-authorization.sql
│       ├── 028-audit-logs.sql
│       ├── 029-channel-source-forms.sql
│       ├── 030-user-lifecycle.sql
│       └── README.md
├── deploy/
│   ├── Caddyfile.example
│   ├── README.md
│   └── compose.yaml
├── docs/
│   ├── compatibility/
│   │   ├── README.md
│   │   ├── api-coverage-baseline.md
│   │   ├── audit-go-dynamic-routes.test.mjs
│   │   ├── audit-go-router.test.mjs
│   │   ├── audit-storage-and-source.md
│   │   ├── baseline.md
│   │   ├── channel-source-form.md
│   │   ├── dynamic-router.md
│   │   ├── frontend-routes.json
│   │   ├── go-dynamic-route-inventory.json
│   │   ├── go-router-routes.json
│   │   └── go-runtime-route-inventory.json
│   ├── releases/
│   │   ├── 2026-11-30-preview-19030e4.md
│   │   ├── 2026-11-30-preview-1cf9a1f.md
│   │   ├── 2026-11-30-preview-4971bf6.md
│   │   ├── 2026-11-30-preview-5c1267b.md
│   │   ├── 2026-11-30-preview-ef99198.md
│   │   ├── 2026-12-01-preview-2444206.md
│   │   ├── 2026-12-01-preview-2a400cb.md
│   │   ├── 2026-12-01-preview-5cf9056.md
│   │   ├── 2026-12-01-preview-7ebbb38.md
│   │   ├── 2026-12-01-preview-86ccbef.md
│   │   └── 2026-12-01-preview-aa31aaa.md
│   ├── superpowers/
│   │   ├── plans/
│   │   │   ├── 2026-11-30-account-creation-credits.md
│   │   │   ├── 2026-11-30-api-docs.md
│   │   │   ├── 2026-11-30-api-key-auto-project-policy.md
│   │   │   ├── 2026-11-30-api-key-network-pin.md
│   │   │   ├── 2026-11-30-auth-recovery-mail.md
│   │   │   ├── 2026-11-30-billing-request-origin.md
│   │   │   ├── 2026-11-30-default-registration-token.md
│   │   │   ├── 2026-11-30-github-oauth.md
│   │   │   ├── 2026-11-30-go-nest-full-parity.md
│   │   │   ├── 2026-11-30-go-router-inventory.md
│   │   │   ├── 2026-11-30-live-log-snapshots.md
│   │   │   ├── 2026-11-30-log-export.md
│   │   │   ├── 2026-11-30-plugins-tasks.md
│   │   │   ├── 2026-11-30-relay-request-plugins.md
│   │   │   ├── 2026-11-30-reply-plugin-ipc.md
│   │   │   ├── 2026-11-30-root-bootstrap.md
│   │   │   ├── 2026-11-30-system-settings.md
│   │   │   ├── 2026-11-30-typeorm.md
│   │   │   ├── 2026-11-30-user-administration-authorization.md
│   │   │   ├── 2026-11-30-wallet-history-import.md
│   │   │   ├── 2026-11-30-wallet-redemptions.md
│   │   │   ├── 2026-12-01-admin-user-security-protocol.md
│   │   │   ├── 2026-12-01-administrator-account-preferences.md
│   │   │   ├── 2026-12-01-audit-reader-u2.md
│   │   │   ├── 2026-12-01-auth-u2-core.md
│   │   │   ├── 2026-12-01-new-account-preferences.md
│   │   │   ├── 2026-12-01-openai-tools-structured-output.md
│   │   │   ├── 2026-12-01-u2-resource-authorization.md
│   │   │   ├── 2026-12-01-user-account-lifecycle-core.md
│   │   │   ├── 2026-12-01-user-delete-u4-host.md
│   │   │   ├── 2026-12-01-user-manage-u3.md
│   │   │   ├── 2026-12-01-user-security-u5-host.md
│   │   │   └── 2026-12-01-users-u2.md
│   │   └── specs/
│   │       └── 2026-11-30-plugins-tasks-design.md
│   ├── api-docs.md
│   ├── architecture.md
│   ├── auth-security.md
│   ├── compatibility.md
│   ├── implementation-order.md
│   ├── project-organization.md
│   └── verification.md
├── scripts/
│   ├── fixtures/
│   │   └── go-runtime-inventory_test.go
│   ├── audit-go-dynamic-routes.mjs
│   ├── audit-go-router.mjs
│   ├── audit-routes.mjs
│   ├── migrate-go-snapshot.mjs
│   ├── smoke-isolated.mjs
│   └── smoke.mjs
├── src/
│   ├── common/
│   │   ├── README.md
│   │   ├── account-affiliate.ts
│   │   ├── account-preferences.ts
│   │   ├── api-error.filter.ts
│   │   ├── channel-source-form.ts
│   │   ├── common.module.ts
│   │   ├── input.ts
│   │   ├── secrets.service.ts
│   │   └── trusted-proxies.ts
│   ├── config/
│   │   └── app-config.module.ts
│   ├── infrastructure/
│   │   ├── database/
│   │   │   ├── entities/
│   │   │   │   ├── billing.entities.ts
│   │   │   │   ├── catalog.entities.ts
│   │   │   │   ├── channel.entities.ts
│   │   │   │   ├── identity.entities.ts
│   │   │   │   ├── index.ts
│   │   │   │   ├── key.entities.ts
│   │   │   │   ├── scalars.ts
│   │   │   │   ├── source.entities.ts
│   │   │   │   └── wallet.entities.ts
│   │   │   ├── README.md
│   │   │   ├── WALLET_HISTORY_IMPORT.md
│   │   │   ├── database.module.ts
│   │   │   ├── database.service.ts
│   │   │   ├── database.types.ts
│   │   │   ├── go-audit-hydrator.ts
│   │   │   ├── go-snapshot-importer.ts
│   │   │   └── go-snapshot-json.ts
│   │   ├── queue/
│   │   │   └── README.md
│   │   ├── settings/
│   │   │   ├── go-options.ts
│   │   │   └── group-policy.ts
│   │   └── storage/
│   │       └── README.md
│   ├── modules/
│   │   ├── account-lifecycle/
│   │   │   ├── README.md
│   │   │   ├── account-lifecycle.integrity.ts
│   │   │   ├── account-lifecycle.module.ts
│   │   │   ├── account-lifecycle.namespaces.ts
│   │   │   ├── account-lifecycle.policy.ts
│   │   │   ├── account-lifecycle.service.ts
│   │   │   └── account-lifecycle.types.ts
│   │   ├── api-keys/
│   │   │   ├── README.md
│   │   │   ├── api-keys.controller.ts
│   │   │   ├── api-keys.input.ts
│   │   │   ├── api-keys.module.ts
│   │   │   ├── api-keys.readonly.ts
│   │   │   ├── api-keys.service.ts
│   │   │   ├── key-network-policy.ts
│   │   │   └── key-project-policy.ts
│   │   ├── audit-reader/
│   │   │   ├── README.md
│   │   │   ├── audit-reader.controller.ts
│   │   │   ├── audit-reader.module.ts
│   │   │   ├── audit-reader.query.ts
│   │   │   └── audit-reader.service.ts
│   │   ├── audit-storage/
│   │   │   ├── README.md
│   │   │   ├── audit-json.ts
│   │   │   ├── audit-storage.module.ts
│   │   │   ├── audit-writer.service.ts
│   │   │   ├── audit.entities.ts
│   │   │   └── audit.protocol.ts
│   │   ├── auth/
│   │   │   ├── README.md
│   │   │   ├── SETUP.md
│   │   │   ├── account-password.ts
│   │   │   ├── auth-audit.ts
│   │   │   ├── auth.controller.ts
│   │   │   ├── auth.module.ts
│   │   │   ├── auth.service.ts
│   │   │   ├── auth.types.ts
│   │   │   └── setup-state.ts
│   │   ├── authorization/
│   │   │   ├── README.md
│   │   │   ├── authorization.entities.ts
│   │   │   ├── authorization.module.ts
│   │   │   ├── authorization.service.ts
│   │   │   ├── authorization.types.ts
│   │   │   ├── permission.catalog.ts
│   │   │   ├── permission.policy.ts
│   │   │   └── user-role.policy.ts
│   │   ├── billing/
│   │   │   ├── ledger/
│   │   │   │   └── README.md
│   │   │   ├── README.md
│   │   │   ├── SIGNED_WALLET.md
│   │   │   ├── account-creation-accounting.ts
│   │   │   ├── account-creation.entity.ts
│   │   │   ├── account-creation.types.ts
│   │   │   ├── billing.module.ts
│   │   │   ├── billing.service.ts
│   │   │   ├── manual-quota-accounting.ts
│   │   │   ├── manual-quota.entity.ts
│   │   │   ├── manual-quota.types.ts
│   │   │   ├── root-bootstrap-accounting.ts
│   │   │   ├── root-bootstrap.entity.ts
│   │   │   ├── root-bootstrap.types.ts
│   │   │   ├── signed-wallet.ts
│   │   │   └── wallet-accounting.ts
│   │   ├── catalog/
│   │   │   ├── README.md
│   │   │   ├── builtin-model-reference.ts
│   │   │   ├── catalog-error.filter.ts
│   │   │   ├── catalog.controller.ts
│   │   │   ├── catalog.helpers.ts
│   │   │   ├── catalog.module.ts
│   │   │   ├── catalog.schemas.ts
│   │   │   ├── catalog.service.ts
│   │   │   ├── metadata-sync.service.ts
│   │   │   └── vendor.service.ts
│   │   ├── channels/
│   │   │   ├── README.md
│   │   │   ├── UPSTREAM-LICENSE.txt
│   │   │   ├── channel-authorization.service.ts
│   │   │   ├── channel-business-error.ts
│   │   │   ├── channel-management-audit.service.ts
│   │   │   ├── channel-operation-admission.ts
│   │   │   ├── channel-operations.service.ts
│   │   │   ├── channel-permission.policy.ts
│   │   │   ├── channel-priority.ts
│   │   │   ├── channel-selection.ts
│   │   │   ├── channel-write-integrity.ts
│   │   │   ├── channel.input.ts
│   │   │   ├── channel.service.ts
│   │   │   ├── channels.controller.ts
│   │   │   └── channels.module.ts
│   │   ├── health/
│   │   │   ├── health-response.dto.ts
│   │   │   ├── health.controller.ts
│   │   │   └── health.module.ts
│   │   ├── key-usage/
│   │   │   ├── README.md
│   │   │   ├── key-usage.controller.ts
│   │   │   ├── key-usage.module.ts
│   │   │   ├── key-usage.projection.ts
│   │   │   ├── key-usage.service.ts
│   │   │   ├── key-usage.swagger.ts
│   │   │   └── key-usage.types.ts
│   │   ├── models/
│   │   │   ├── README.md
│   │   │   ├── models.controller.ts
│   │   │   ├── models.module.ts
│   │   │   └── models.service.ts
│   │   ├── notifications/
│   │   │   ├── README.md
│   │   │   ├── account-mail.service.ts
│   │   │   └── notifications.module.ts
│   │   ├── oauth/
│   │   │   ├── README.md
│   │   │   ├── github-binding.controller.ts
│   │   │   ├── github-identity.store.ts
│   │   │   ├── github-oauth.service.ts
│   │   │   ├── github-policy.ts
│   │   │   ├── github.client.ts
│   │   │   ├── oauth-flow.store.ts
│   │   │   ├── oauth.controller.ts
│   │   │   ├── oauth.entities.ts
│   │   │   ├── oauth.module.ts
│   │   │   ├── oauth.swagger.ts
│   │   │   └── oauth.types.ts
│   │   ├── observability/
│   │   │   ├── README.md
│   │   │   ├── observability.controller.ts
│   │   │   ├── observability.module.ts
│   │   │   ├── observability.schemas.ts
│   │   │   ├── performance.service.ts
│   │   │   └── system-info.service.ts
│   │   ├── plugins/
│   │   │   ├── builtin/
│   │   │   │   ├── alibaba/
│   │   │   │   │   └── plugin.js
│   │   │   │   ├── auto-reasoning/
│   │   │   │   │   ├── icon.svg
│   │   │   │   │   └── plugin.js
│   │   │   │   ├── content-moderation/
│   │   │   │   │   ├── icon.svg
│   │   │   │   │   └── plugin.js
│   │   │   │   ├── doubao/
│   │   │   │   │   └── plugin.js
│   │   │   │   ├── google/
│   │   │   │   │   └── plugin.js
│   │   │   │   ├── hailuo/
│   │   │   │   │   └── plugin.js
│   │   │   │   ├── image-compress/
│   │   │   │   │   ├── icon.svg
│   │   │   │   │   └── plugin.js
│   │   │   │   ├── jimeng/
│   │   │   │   │   └── plugin.js
│   │   │   │   ├── jimeng-omnihuman/
│   │   │   │   │   └── plugin.js
│   │   │   │   ├── kling/
│   │   │   │   │   └── plugin.js
│   │   │   │   ├── param-override/
│   │   │   │   │   ├── icon.svg
│   │   │   │   │   └── plugin.js
│   │   │   │   ├── request-filter/
│   │   │   │   │   ├── icon.svg
│   │   │   │   │   └── plugin.js
│   │   │   │   ├── request-redact/
│   │   │   │   │   ├── icon.svg
│   │   │   │   │   └── plugin.js
│   │   │   │   ├── seed3d/
│   │   │   │   │   └── plugin.js
│   │   │   │   ├── sora/
│   │   │   │   │   └── plugin.js
│   │   │   │   ├── sunoapi/
│   │   │   │   │   └── plugin.js
│   │   │   │   ├── vertex-ai/
│   │   │   │   │   └── plugin.js
│   │   │   │   ├── vidu/
│   │   │   │   │   └── plugin.js
│   │   │   │   ├── vidu-image/
│   │   │   │   │   └── plugin.js
│   │   │   │   ├── xai/
│   │   │   │   │   └── plugin.js
│   │   │   │   ├── zhipu-video/
│   │   │   │   │   └── plugin.js
│   │   │   │   ├── LICENSE
│   │   │   │   └── NOTICE
│   │   │   ├── runtime/
│   │   │   │   ├── README.md
│   │   │   │   ├── host-helpers.ts
│   │   │   │   ├── isolated-execution.ts
│   │   │   │   ├── isolated-runner.ts
│   │   │   │   ├── isolated-session-runner.ts
│   │   │   │   ├── plugin-call.ts
│   │   │   │   ├── plugin-engine.service.ts
│   │   │   │   └── plugin-session.ts
│   │   │   ├── README.md
│   │   │   ├── plugin-registry.service.ts
│   │   │   ├── plugin-write-integrity.ts
│   │   │   ├── plugin.types.ts
│   │   │   ├── plugin.validation.ts
│   │   │   ├── plugins.controller.ts
│   │   │   ├── plugins.entities.ts
│   │   │   ├── plugins.module.ts
│   │   │   ├── plugins.schemas.ts
│   │   │   └── plugins.service.ts
│   │   ├── pricing/
│   │   │   ├── expression/
│   │   │   │   ├── parser.ts
│   │   │   │   ├── runtime.ts
│   │   │   │   └── types.ts
│   │   │   ├── README.md
│   │   │   ├── TASK_PRICING.md
│   │   │   ├── UPSTREAM-LICENSE.txt
│   │   │   ├── pricing.admission.ts
│   │   │   ├── pricing.config.ts
│   │   │   ├── pricing.controller.ts
│   │   │   ├── pricing.decimal.ts
│   │   │   ├── pricing.defaults.ts
│   │   │   ├── pricing.engine.ts
│   │   │   ├── pricing.expression-budget.ts
│   │   │   ├── pricing.module.ts
│   │   │   ├── pricing.plugins.ts
│   │   │   ├── pricing.service.ts
│   │   │   ├── pricing.types.ts
│   │   │   ├── runtime-plugin-source.module.ts
│   │   │   ├── task-pricing.engine.ts
│   │   │   └── task-pricing.types.ts
│   │   ├── providers/
│   │   │   ├── adapters/
│   │   │   │   ├── anthropic/
│   │   │   │   │   └── README.md
│   │   │   │   ├── fashn/
│   │   │   │   │   └── README.md
│   │   │   │   ├── gemini/
│   │   │   │   │   ├── README.md
│   │   │   │   │   └── gemini.adapter.ts
│   │   │   │   └── openai/
│   │   │   │       ├── README.md
│   │   │   │       ├── chat-protocol.ts
│   │   │   │       ├── schema-key-order.ts
│   │   │   │       └── schema-numbers.ts
│   │   │   ├── contracts/
│   │   │   │   └── README.md
│   │   │   ├── registry/
│   │   │   │   └── README.md
│   │   │   ├── README.md
│   │   │   ├── provider.errors.ts
│   │   │   ├── provider.options.ts
│   │   │   ├── provider.service.ts
│   │   │   └── providers.module.ts
│   │   ├── recovery/
│   │   │   ├── README.md
│   │   │   ├── default-registration-token.ts
│   │   │   ├── email-binding.controller.ts
│   │   │   ├── email-binding.service.ts
│   │   │   ├── email-ownership.ts
│   │   │   ├── recovery-policy.ts
│   │   │   ├── recovery.controller.ts
│   │   │   ├── recovery.entities.ts
│   │   │   ├── recovery.module.ts
│   │   │   └── recovery.service.ts
│   │   ├── redemptions/
│   │   │   ├── redemption.input.ts
│   │   │   ├── redemptions.controller.ts
│   │   │   ├── redemptions.module.ts
│   │   │   └── redemptions.service.ts
│   │   ├── relay/
│   │   │   ├── README.md
│   │   │   ├── chat.input.ts
│   │   │   ├── chat.schema.ts
│   │   │   ├── completion-protocol.ts
│   │   │   ├── relay.controller.ts
│   │   │   ├── relay.module.ts
│   │   │   ├── relay.service.ts
│   │   │   ├── reply-adapter.ts
│   │   │   ├── request-policy.ts
│   │   │   ├── sse-reader.ts
│   │   │   └── tool-pricing-policy.service.ts
│   │   ├── request-processing/
│   │   │   ├── README.md
│   │   │   ├── config-validation.service.ts
│   │   │   ├── model-modifiers.ts
│   │   │   ├── reply-contract.ts
│   │   │   ├── reply-session.ts
│   │   │   ├── request-effects.ts
│   │   │   ├── request-plan.ts
│   │   │   ├── request-processing.controller.ts
│   │   │   ├── request-processing.module.ts
│   │   │   ├── request-processing.schemas.ts
│   │   │   ├── request-processing.service.ts
│   │   │   ├── request-processing.types.ts
│   │   │   └── request-record.ts
│   │   ├── security/
│   │   │   ├── README.md
│   │   │   ├── access-token-auth.ts
│   │   │   ├── access-token-policy.ts
│   │   │   ├── access-token.entity.ts
│   │   │   ├── access-tokens.controller.ts
│   │   │   ├── access-tokens.service.ts
│   │   │   ├── admin-user-security.integrity.ts
│   │   │   ├── admin-user-security.protocol.ts
│   │   │   ├── critical-rate-limit.service.ts
│   │   │   ├── security-audit.entity.ts
│   │   │   ├── session.controller.ts
│   │   │   ├── totp.ts
│   │   │   ├── two-factor.controller.ts
│   │   │   ├── two-factor.entities.ts
│   │   │   └── two-factor.service.ts
│   │   ├── settings/
│   │   │   ├── README.md
│   │   │   ├── public-content.ts
│   │   │   ├── settings.controller.ts
│   │   │   ├── settings.defaults.ts
│   │   │   ├── settings.module.ts
│   │   │   ├── settings.service.ts
│   │   │   └── settings.validation.ts
│   │   ├── status/
│   │   │   └── status.controller.ts
│   │   ├── task-runtime/
│   │   │   ├── README.md
│   │   │   ├── task-artifacts.controller.ts
│   │   │   ├── task-artifacts.service.ts
│   │   │   ├── task-history.service.ts
│   │   │   ├── task-http.service.ts
│   │   │   ├── task-jobs.entity.ts
│   │   │   ├── task-jobs.service.ts
│   │   │   ├── task-runtime.controller.ts
│   │   │   ├── task-runtime.module.ts
│   │   │   ├── task-runtime.types.ts
│   │   │   └── task-worker.service.ts
│   │   ├── tasks/
│   │   │   ├── README.md
│   │   │   ├── tasks-api.module.ts
│   │   │   ├── tasks-worker.module.ts
│   │   │   └── tasks.module.ts
│   │   ├── usage/
│   │   │   ├── README.md
│   │   │   ├── usage-export.controller.ts
│   │   │   ├── usage-export.types.ts
│   │   │   ├── usage.controller.ts
│   │   │   ├── usage.module.ts
│   │   │   └── usage.service.ts
│   │   ├── users/
│   │   │   ├── README.md
│   │   │   ├── user-admin.audit.ts
│   │   │   ├── user-admin.input.ts
│   │   │   ├── user-manage.protocol.ts
│   │   │   ├── users.controller.ts
│   │   │   ├── users.module.ts
│   │   │   └── users.service.ts
│   │   └── wallet/
│   │       ├── README.md
│   │       ├── wallet.controller.ts
│   │       ├── wallet.module.ts
│   │       ├── wallet.policy.ts
│   │       └── wallet.service.ts
│   ├── app.module.ts
│   ├── main.ts
│   ├── openapi.ts
│   ├── worker.module.ts
│   └── worker.ts
├── test/
│   ├── e2e/
│   │   └── README.md
│   ├── fixtures/
│   │   ├── pricing/
│   │   │   └── frontend_simulation.json
│   │   ├── README.md
│   │   ├── channel-permissions-go-golden_test.go.txt
│   │   ├── channel-source-form-go.json
│   │   ├── go-admin-user-security-golden.json
│   │   ├── go-admin-user-security-golden_test.go.txt
│   │   ├── go-admin-user-security-primitives.json
│   │   ├── go-admin-user-security-primitives_test.go.txt
│   │   ├── go-admin-user-security-stats-rounding.json
│   │   ├── go-admin-user-security-stats-rounding_test.go.txt
│   │   ├── go-admin-user-setting.json
│   │   ├── go-audit-codec-golden.json
│   │   ├── go-audit-pagination-golden.json
│   │   ├── go-channel-permissions-golden.json
│   │   ├── go-ordinary-user-setting.json
│   │   ├── go-user-delete-golden.json
│   │   ├── go-user-manage-golden.json
│   │   ├── user-delete-go-golden_test.go.txt
│   │   └── user-manage-go-golden_test.go.txt
│   ├── integration/
│   │   ├── README.md
│   │   ├── access-token-authorization-u2.test.mjs
│   │   ├── access-tokens.test.mjs
│   │   ├── account-creation-credits.test.mjs
│   │   ├── account-creation-http.test.mjs
│   │   ├── account-creation-root.test.mjs
│   │   ├── account-lifecycle-core.test.mjs
│   │   ├── account-recovery.test.mjs
│   │   ├── admin-role-priority.test.mjs
│   │   ├── api-key-network-policy.test.mjs
│   │   ├── api-key-project-policy.test.mjs
│   │   ├── api-keys.test.mjs
│   │   ├── audit-app.test.mjs
│   │   ├── audit-reader.test.mjs
│   │   ├── audit-storage.test.mjs
│   │   ├── audit-writer.test.mjs
│   │   ├── auth-actor-expiry.test.mjs
│   │   ├── auth-audit-producers.test.mjs
│   │   ├── auth-permissions-u2.test.mjs
│   │   ├── auth-role-priority.test.mjs
│   │   ├── auth-self-privacy.test.mjs
│   │   ├── auth.test.mjs
│   │   ├── authorization-core.test.mjs
│   │   ├── authorization-storage.test.mjs
│   │   ├── authorization-write-atomicity.test.mjs
│   │   ├── billing-pricing.test.mjs
│   │   ├── billing.test.mjs
│   │   ├── catalog.test.mjs
│   │   ├── channel-audit-producers.test.mjs
│   │   ├── channel-authorization-locks.test.mjs
│   │   ├── channel-authorization.test.mjs
│   │   ├── channel-bulk-readback.test.mjs
│   │   ├── channel-operation-admission.test.mjs
│   │   ├── channel-parity.test.mjs
│   │   ├── channel-source-form.test.mjs
│   │   ├── channel-write-integrity.test.mjs
│   │   ├── channels.test.mjs
│   │   ├── critical-rate-limit.test.mjs
│   │   ├── default-registration-token.test.mjs
│   │   ├── email-binding.test.mjs
│   │   ├── gateway.test.mjs
│   │   ├── github-oauth-concurrency.test.mjs
│   │   ├── github-oauth-root.test.mjs
│   │   ├── github-oauth-upgrade.test.mjs
│   │   ├── github-oauth.test.mjs
│   │   ├── go-audit-hydration.test.mjs
│   │   ├── go-import.test.mjs
│   │   ├── go-snapshot-wallet.test.mjs
│   │   ├── group-relay.test.mjs
│   │   ├── identity-parity.test.mjs
│   │   ├── key-usage-root.test.mjs
│   │   ├── key-usage.test.mjs
│   │   ├── live-log-snapshots.test.mjs
│   │   ├── manual-log-assembly.test.mjs
│   │   ├── manual-quota.test.mjs
│   │   ├── new-account-preferences.test.mjs
│   │   ├── oauth-affiliate.test.mjs
│   │   ├── observability.test.mjs
│   │   ├── openai-tool-pricing.test.mjs
│   │   ├── plugin-binding-authorization.test.mjs
│   │   ├── plugin-jobs.test.mjs
│   │   ├── plugin-write-integrity.test.mjs
│   │   ├── plugin-writer-authorization.test.mjs
│   │   ├── plugins.test.mjs
│   │   ├── pricing.test.mjs
│   │   ├── registration-zero-rewards.test.mjs
│   │   ├── relay-plugins.test.mjs
│   │   ├── request-processing.test.mjs
│   │   ├── root-bootstrap.test.mjs
│   │   ├── root-setup-assembly.test.mjs
│   │   ├── security-sessions.test.mjs
│   │   ├── settings.test.mjs
│   │   ├── signed-wallet-import.test.mjs
│   │   ├── signed-wallet.test.mjs
│   │   ├── task-billing.test.mjs
│   │   ├── two-factor.test.mjs
│   │   ├── typeorm.test.mjs
│   │   ├── usage-export.test.mjs
│   │   ├── usage-history.test.mjs
│   │   ├── user-admin-root.test.mjs
│   │   ├── user-admin-u1.test.mjs
│   │   ├── user-admin-u2.test.mjs
│   │   ├── user-delete-identity-u4.test.mjs
│   │   ├── user-delete-owner-writers.test.mjs
│   │   ├── user-delete-session-order.test.mjs
│   │   ├── user-delete-u4.test.mjs
│   │   ├── user-lifecycle-dispatch.test.mjs
│   │   ├── user-lifecycle-entities.test.mjs
│   │   ├── user-lifecycle-views.test.mjs
│   │   ├── user-manage-u3.test.mjs
│   │   ├── user-security-u5-atomicity.test.mjs
│   │   ├── user-security-u5.test.mjs
│   │   ├── users.test.mjs
│   │   ├── wallet-redemptions.test.mjs
│   │   └── worker-startup.test.mjs
│   └── unit/
│       ├── README.md
│       ├── access-token-policy.test.mjs
│       ├── account-lifecycle-policy.test.mjs
│       ├── account-mail.test.mjs
│       ├── account-password.test.mjs
│       ├── account-preferences.test.mjs
│       ├── admin-user-security.protocol.test.mjs
│       ├── api-error-permission.test.mjs
│       ├── api-key-network-policy.test.mjs
│       ├── api-key-project-policy.test.mjs
│       ├── audit-json-differential.test.mjs
│       ├── audit-protocol.test.mjs
│       ├── audit-reader.test.mjs
│       ├── audit-writer.test.mjs
│       ├── auth-audit.test.mjs
│       ├── auth-permissions-u2.test.mjs
│       ├── auth-recovery-policy.test.mjs
│       ├── authorization-core.test.mjs
│       ├── channel-input.test.mjs
│       ├── channel-management-audit.test.mjs
│       ├── channel-operation-admission.test.mjs
│       ├── channel-ops-policy.test.mjs
│       ├── channel-permission-policy.test.mjs
│       ├── channel-priority.test.mjs
│       ├── channel-request-bindings.test.mjs
│       ├── channel-selection.test.mjs
│       ├── channel-source-form.test.mjs
│       ├── channel-write-integrity.test.mjs
│       ├── chat-input.test.mjs
│       ├── delegated-permission-policy.test.mjs
│       ├── gemini-usage.test.mjs
│       ├── github-client.test.mjs
│       ├── go-security-errors.test.mjs
│       ├── go-snapshot-json.test.mjs
│       ├── group-policy.test.mjs
│       ├── import-cli.test.mjs
│       ├── key-usage.test.mjs
│       ├── model-reference-scope.test.mjs
│       ├── oauth-mail-wiring.test.mjs
│       ├── oauth-metadata.test.mjs
│       ├── oauth-swagger.test.mjs
│       ├── openai-chat-input.test.mjs
│       ├── openai-chat-schema.test.mjs
│       ├── openai-completion-protocol.test.mjs
│       ├── openai-schema-numbers.test.mjs
│       ├── openai-tool-pricing.test.mjs
│       ├── openai-tools-relay.test.mjs
│       ├── plugin-binding-projection.test.mjs
│       ├── plugin-capacity.test.mjs
│       ├── plugin-isolation.test.mjs
│       ├── plugin-registry.test.mjs
│       ├── plugin-session.test.mjs
│       ├── plugin-write-integrity.test.mjs
│       ├── pricing-admission.test.mjs
│       ├── pricing-expression.test.mjs
│       ├── pricing.test.mjs
│       ├── provider-parity.test.mjs
│       ├── provider-prepared.test.mjs
│       ├── provider.test.mjs
│       ├── recovery-policy.test.mjs
│       ├── relay-billing-origin.test.mjs
│       ├── relay-lifecycle.test.mjs
│       ├── relay-plugins.test.mjs
│       ├── relay-stream-plugins.test.mjs
│       ├── relay-test-fixture.mjs
│       ├── reply-session.test.mjs
│       ├── reply-transport.test.mjs
│       ├── request-config.test.mjs
│       ├── request-effects.test.mjs
│       ├── request-record.test.mjs
│       ├── runtime-plugin-source.test.mjs
│       ├── settings-optional-auth.test.mjs
│       ├── settings.test.mjs
│       ├── sse-reader.test.mjs
│       ├── task-artifacts.test.mjs
│       ├── task-option-flags.test.mjs
│       ├── task-pricing.test.mjs
│       ├── task-routes.test.mjs
│       ├── task-runtime.test.mjs
│       ├── totp.test.mjs
│       ├── trusted-proxies.test.mjs
│       ├── user-admin-input.test.mjs
│       ├── user-admin-permissions.test.mjs
│       ├── user-manage-protocol.test.mjs
│       ├── user-role-policy.test.mjs
│       └── wallet.test.mjs
├── .dockerignore
├── .env.example
├── .gitignore
├── .nvmrc
├── AGENTS.md
├── Dockerfile
├── LICENSE
├── NOTICE
├── README.md
├── nest-cli.json
├── package-lock.json
├── package.json
├── tsconfig.build.json
└── tsconfig.json
```

## 逐文件职责手册

路径以仓库根目录为基准；文件名可点击打开。源码条目解释主要职责，测试条目另外摘取真实用例题名作为定位线索，不表示只覆盖列出的两项。计划和发布记录是历史材料，不能代替当前实现/部署证据。

### 01 根目录：运行、依赖与协作

| 文件 | 职责与使用边界 |
| --- | --- |
| [`.dockerignore`](../.dockerignore) | Docker 构建上下文排除清单，阻止本机依赖、环境文件、证书、测试与临时资料进入镜像。 |
| [`.env.example`](../.env.example) | 可公开的环境配置模板：数据库、加密主密钥、站点 origin、上游主机白名单和任务开关；复制成私有 .env 后填写。 |
| [`.gitignore`](../.gitignore) | Git 忽略规则，排除真实配置、依赖、构建输出、日志和本地工作资料；不影响已经被 Git 跟踪的文件。 |
| [`.nvmrc`](../.nvmrc) | 本机 nvm 使用的 Node.js 版本，便于开发和验证保持一致。 |
| [`AGENTS.md`](../AGENTS.md) | 本仓库的协作规范：ESM 导入、模块归属、中文注释、额度写入边界及交付前验证要求。 |
| [`Dockerfile`](../Dockerfile) | 构建 TypeScript 并组装非 root 运行镜像；携带 SQL 迁移、插件资源及许可证，供 API/Worker 复用。 |
| [`LICENSE`](../LICENSE) | GNU AGPLv3 完整许可证；决定本项目的复制、修改和分发条件。 |
| [`NOTICE`](../NOTICE) | 保留 New API 来源、版权及上游声明，并标记本仓库为 NestJS 兼容移植。 |
| [`README.md`](../README.md) | 项目总入口：当前能力、待完成清单、安装启动、调用示例、验证方法和其他文档导航。 |
| [`nest-cli.json`](../nest-cli.json) | Nest CLI 编译设置，指定 src/main.ts、构建配置以及需要复制到 dist 的内置插件资源。 |
| [`package-lock.json`](../package-lock.json) | 锁定直接及传递依赖的版本和完整性，用 npm ci 复现依赖树；不手动改写。 |
| [`package.json`](../package.json) | 项目名称、Node 要求、ESM 模式、依赖与 npm 命令；private=true 用于避免误发 npm，不代表 GitHub 仓库私有。 |
| [`tsconfig.build.json`](../tsconfig.build.json) | 生产编译配置，继承通用配置并排除测试和构建输出。 |
| [`tsconfig.json`](../tsconfig.json) | TypeScript 严格模式、NodeNext 模块解析、装饰器和源码输出规则。 |

### 02 应用启动与装配

| 文件 | 职责与使用边界 |
| --- | --- |
| [`src/app.module.ts`](../src/app.module.ts) | HTTP 应用装配表，决定哪些真实业务模块进入 API 进程；新增接口通常还要核对这里的依赖接线。 |
| [`src/main.ts`](../src/main.ts) | HTTP 进程入口：创建 AppModule、注册错误处理/可信代理/OpenAPI、监听地址并启用优雅关闭。 |
| [`src/openapi.ts`](../src/openapi.ts) | 从实际装配的控制器生成 Swagger UI 和 OpenAPI JSON，注册 /docs 与 /docs-json。 |
| [`src/worker.module.ts`](../src/worker.module.ts) | 后台进程装配表，组合持久任务、定价、渠道和账务依赖，并记录去敏的正常关闭结果。 |
| [`src/worker.ts`](../src/worker.ts) | 独立 Worker 入口：创建不监听 HTTP 的 Nest 容器；消费开关关闭时完成初始化检查后退出。 |

### 03 公共基础函数

| 文件 | 职责与使用边界 |
| --- | --- |
| [`src/common/README.md`](../src/common/README.md) | 模块使用与边界说明：通用设施；阅读本目录实现前先看此文件，历史描述仍需对照真实源码。 |
| [`src/common/account-affiliate.ts`](../src/common/account-affiliate.ts) | 生成普通账户的四位 base62 推广码，配合命名空间锁和无偏随机采样避免并发冲突。 |
| [`src/common/account-preferences.ts`](../src/common/account-preferences.ts) | 生成普通用户、管理员的新账号偏好 JSON；保留对应 Go 默认值与键语义，不回写历史账号。 |
| [`src/common/api-error.filter.ts`](../src/common/api-error.filter.ts) | 全局异常出口，按管理端/OpenAI 协议输出安全错误；流式已开始时避免再写 JSON。 |
| [`src/common/channel-source-form.ts`](../src/common/channel-source-form.ts) | 保留渠道敏感配置的来源字段形态，支持白名单投影、加密保存和准确判断字段变化。 |
| [`src/common/common.module.ts`](../src/common/common.module.ts) | 全局共享模块，提供凭证加密等基础服务，避免业务层各自读取主密钥。 |
| [`src/common/input.ts`](../src/common/input.ts) | HTTP 输入的基础校验函数：对象、字符串、整数、ID、分页和未支持字段；拒绝隐式类型转换。 |
| [`src/common/secrets.service.ts`](../src/common/secrets.service.ts) | 渠道凭证和私有字段的加解密，以及密钥摘要；部署 ENCRYPTION_KEY 是解密已存数据的必要条件。 |
| [`src/common/trusted-proxies.ts`](../src/common/trusted-proxies.ts) | 配置 Express 可信代理范围，让 IP 限流和白名单按明确代理链取地址，防止任意转发头冒充来源。 |

### 04 环境配置

| 文件 | 职责与使用边界 |
| --- | --- |
| [`src/config/app-config.module.ts`](../src/config/app-config.module.ts) | 为 HTTP 与 Worker 统一加载环境配置，避免两个进程使用不同的配置读取方式。 |

### 05 基础设施 / database

| 文件 | 职责与使用边界 |
| --- | --- |
| [`src/infrastructure/database/README.md`](../src/infrastructure/database/README.md) | 模块使用与边界说明：数据库基础设施：TypeORM；阅读本目录实现前先看此文件，历史描述仍需对照真实源码。 |
| [`src/infrastructure/database/WALLET_HISTORY_IMPORT.md`](../src/infrastructure/database/WALLET_HISTORY_IMPORT.md) | Go 钱包/充值历史导入的映射与核对方法，历史记录不能重放入账。 |
| [`src/infrastructure/database/database.module.ts`](../src/infrastructure/database/database.module.ts) | 全局导出唯一数据库服务，统一连接池、显式实体和 SQL 迁移生命周期。 |
| [`src/infrastructure/database/database.service.ts`](../src/infrastructure/database/database.service.ts) | 唯一 TypeORM DataSource：管理连接、参数化 SQL、同连接事务及按内容指纹校验的显式迁移。 |
| [`src/infrastructure/database/database.types.ts`](../src/infrastructure/database/database.types.ts) | 业务 SQL 访问的最小结果与事务接口；隔离 pg/ORM 细节并保留数据库整数文本语义。 |
| [`src/infrastructure/database/entities/billing.entities.ts`](../src/infrastructure/database/entities/billing.entities.ts) | 模型价格、请求账务流水和用量日志 EntitySchema；区分真实外键与已删除渠道/Key 的历史引用。 |
| [`src/infrastructure/database/entities/catalog.entities.ts`](../src/infrastructure/database/entities/catalog.entities.ts) | 模型、供应商和预填分组实体；保留 Go 元数据字段和 vendor_id=0 的哨兵语义。 |
| [`src/infrastructure/database/entities/channel.entities.ts`](../src/infrastructure/database/entities/channel.entities.ts) | 渠道内部行类型与 EntitySchema，包括密文和受校验配置；不直接作为 HTTP 返回对象。 |
| [`src/infrastructure/database/entities/identity.entities.ts`](../src/infrastructure/database/entities/identity.entities.ts) | 用户、会话、单次 proof、限流和设置等身份基础表实体；HTTP 层另行做字段白名单。 |
| [`src/infrastructure/database/entities/index.ts`](../src/infrastructure/database/entities/index.ts) | 唯一 DataSource 的显式实体注册清单；新增实体需核对这里，不能依赖运行时文件扫描碰运气。 |
| [`src/infrastructure/database/entities/key.entities.ts`](../src/infrastructure/database/entities/key.entities.ts) | 模型调用 API Key 的内部行与实体；密文、所有者及预算字段由服务层控制读写。 |
| [`src/infrastructure/database/entities/scalars.ts`](../src/infrastructure/database/entities/scalars.ts) | PostgreSQL BIGINT 与 JS 安全整数的显式转换；拒绝静默舍入，并提供复用列定义。 |
| [`src/infrastructure/database/entities/source.entities.ts`](../src/infrastructure/database/entities/source.entities.ts) | Go 导入收据、加密来源行、额度及性能历史实体；来源资料不能成为可登录凭证出口。 |
| [`src/infrastructure/database/entities/wallet.entities.ts`](../src/infrastructure/database/entities/wallet.entities.ts) | 兑换码、充值历史和钱包流水实体；保留历史账号编号，不通过级联删除抹掉资金记录。 |
| [`src/infrastructure/database/go-audit-hydrator.ts`](../src/infrastructure/database/go-audit-hydrator.ts) | 把固定 Go 审计快照还原到独立库，保留原列、精确数字及来源指纹；不开放 HTTP 导入。 |
| [`src/infrastructure/database/go-snapshot-importer.ts`](../src/infrastructure/database/go-snapshot-importer.ts) | Go 只读快照导入与对照核验；加密来源私有字段，保留历史 ID，避免导入触发扣款或任务重放。 |
| [`src/infrastructure/database/go-snapshot-json.ts`](../src/infrastructure/database/go-snapshot-json.ts) | 在文件边界解析 Go 快照，拒绝审计数字词法和高精度值被普通 JSON 解析静默改变。 |

### 05 基础设施 / queue

| 文件 | 职责与使用边界 |
| --- | --- |
| [`src/infrastructure/queue/README.md`](../src/infrastructure/queue/README.md) | 预留队列接入说明；本目录没有 Redis/BullMQ 实现，当前真实调度依赖 PostgreSQL job/租约。 |

### 05 基础设施 / settings

| 文件 | 职责与使用边界 |
| --- | --- |
| [`src/infrastructure/settings/go-options.ts`](../src/infrastructure/settings/go-options.ts) | 加密 Go 设置的统一读写与跨实例锁；只访问独立 Nest 库，不回连 Go 服务或原数据库。 |
| [`src/infrastructure/settings/group-policy.ts`](../src/infrastructure/settings/group-policy.ts) | 由固定设置快照计算用户可用分组及倍率，供目录和选组使用；不因管理员身份放宽分组。 |

### 05 基础设施 / storage

| 文件 | 职责与使用边界 |
| --- | --- |
| [`src/infrastructure/storage/README.md`](../src/infrastructure/storage/README.md) | 预留对象存储接入说明；本目录没有对象存储客户端，当前产物读取在 task-runtime 中。 |

### 06 业务模块 / account-lifecycle

| 文件 | 职责与使用边界 |
| --- | --- |
| [`src/modules/account-lifecycle/README.md`](../src/modules/account-lifecycle/README.md) | 模块使用与边界说明：Account lifecycle core；阅读本目录实现前先看此文件，历史描述仍需对照真实源码。 |
| [`src/modules/account-lifecycle/account-lifecycle.integrity.ts`](../src/modules/account-lifecycle/account-lifecycle.integrity.ts) | 建立账户删除事务的预期行/凭证集合并做最终回读，发现触发器抑制或改写时拒绝伪成功。 |
| [`src/modules/account-lifecycle/account-lifecycle.module.ts`](../src/modules/account-lifecycle/account-lifecycle.module.ts) | 装配底层生命周期服务；不反向依赖 Auth/Users，也不承担 HTTP、网络或资金写入。 |
| [`src/modules/account-lifecycle/account-lifecycle.namespaces.ts`](../src/modules/account-lifecycle/account-lifecycle.namespaces.ts) | 按固定顺序获取设置、权限、邮箱、GitHub、推广码等身份命名空间锁，降低删除与绑定并发冲突。 |
| [`src/modules/account-lifecycle/account-lifecycle.policy.ts`](../src/modules/account-lifecycle/account-lifecycle.policy.ts) | 删除账号的纯业务前置判定与固定业务错误；没有凭证消费、数据库或资金副作用。 |
| [`src/modules/account-lifecycle/account-lifecycle.service.ts`](../src/modules/account-lifecycle/account-lifecycle.service.ts) | 执行身份和凭证清理、不可认证金融父行保留及事务完整性检查；资金历史不会因删账号而重算。 |
| [`src/modules/account-lifecycle/account-lifecycle.types.ts`](../src/modules/account-lifecycle/account-lifecycle.types.ts) | 本人删除/管理员删除等真实宿主的输入、目标事实和结果合同，客户端不能选择内部可信旁路。 |

### 06 业务模块 / api-keys

| 文件 | 职责与使用边界 |
| --- | --- |
| [`src/modules/api-keys/README.md`](../src/modules/api-keys/README.md) | 模块使用与边界说明：API keys；阅读本目录实现前先看此文件，历史描述仍需对照真实源码。 |
| [`src/modules/api-keys/api-keys.controller.ts`](../src/modules/api-keys/api-keys.controller.ts) | 模型 Key 管理 HTTP 入口，处理列表、创建、更新等管理契约；常规响应只给掩码。 |
| [`src/modules/api-keys/api-keys.input.ts`](../src/modules/api-keys/api-keys.input.ts) | 可编辑 Key 策略及批量 ID 校验，限制模型、预算、期限等字段；所有者和已消费额度不由请求指定。 |
| [`src/modules/api-keys/api-keys.module.ts`](../src/modules/api-keys/api-keys.module.ts) | 装配 Key 管理与模型鉴权服务，复用身份、数据库和凭证加密。 |
| [`src/modules/api-keys/api-keys.readonly.ts`](../src/modules/api-keys/api-keys.readonly.ts) | 解析专用只读 Key 接口的 Authorization 形态，为后续认证提供内部规范化结果。 |
| [`src/modules/api-keys/api-keys.service.ts`](../src/modules/api-keys/api-keys.service.ts) | Key 发行、摘要/密文管理、所有者隔离与模型调用鉴权，统一验证启停、期限、分组和额度策略。 |
| [`src/modules/api-keys/key-network-policy.ts`](../src/modules/api-keys/key-network-policy.ts) | 复现 Go allow_ips 的文本解析及 IP/CIDR 匹配，区分空限制和非法非空规则。 |
| [`src/modules/api-keys/key-project-policy.ts`](../src/modules/api-keys/key-project-policy.ts) | 具体组、默认模型锁定及模型名修饰符的匹配规则；明确拒绝尚未完整实现的自动分组/跨组重试。 |

### 06 业务模块 / audit-reader

| 文件 | 职责与使用边界 |
| --- | --- |
| [`src/modules/audit-reader/README.md`](../src/modules/audit-reader/README.md) | 模块使用与边界说明：独立 AuditReader；阅读本目录实现前先看此文件，历史描述仍需对照真实源码。 |
| [`src/modules/audit-reader/audit-reader.controller.ts`](../src/modules/audit-reader/audit-reader.controller.ts) | 审计读取 HTTP 入口及 Go 固定公开字段的 Swagger 描述；不暴露导入指纹或私有列。 |
| [`src/modules/audit-reader/audit-reader.module.ts`](../src/modules/audit-reader/audit-reader.module.ts) | 读取侧装配，依赖 Auth/Authorization；与审计写入侧分离，避免认证循环。 |
| [`src/modules/audit-reader/audit-reader.query.ts`](../src/modules/audit-reader/audit-reader.query.ts) | 生成固定列、参数化过滤的审计 SQL 和分页投影；不让查询参数充当 SQL 标识符。 |
| [`src/modules/audit-reader/audit-reader.service.ts`](../src/modules/audit-reader/audit-reader.service.ts) | 按当前 actor 权限读取审计事件；只读，不按当前用户角色重新分类历史事件。 |

### 06 业务模块 / audit-storage

| 文件 | 职责与使用边界 |
| --- | --- |
| [`src/modules/audit-storage/README.md`](../src/modules/audit-storage/README.md) | 模块使用与边界说明：Audit 协议纯层；阅读本目录实现前先看此文件，历史描述仍需对照真实源码。 |
| [`src/modules/audit-storage/audit-json.ts`](../src/modules/audit-storage/audit-json.ts) | 处理 Go 审计 JSON 的重复键、数字及公开投影，避免 JSON.parse 过早丢掉原数字或语义。 |
| [`src/modules/audit-storage/audit-storage.module.ts`](../src/modules/audit-storage/audit-storage.module.ts) | 审计存储/写入装配，仅依赖数据库；可被 Auth 使用而不引入 Reader→Auth 的循环。 |
| [`src/modules/audit-storage/audit-writer.service.ts`](../src/modules/audit-storage/audit-writer.service.ts) | 写入服务器明确产生的审计事件，限定 actor、动作和去敏元数据；不保存原始请求或凭证。 |
| [`src/modules/audit-storage/audit.entities.ts`](../src/modules/audit-storage/audit.entities.ts) | 审计日志和导入收据的实体，保留 int64 文本及精确 JSON 读取所需的底层字段。 |
| [`src/modules/audit-storage/audit.protocol.ts`](../src/modules/audit-storage/audit.protocol.ts) | 审计过滤解析、可见性和固定公开记录投影，复现 Go 业务错误与字段边界。 |

### 06 业务模块 / auth

| 文件 | 职责与使用边界 |
| --- | --- |
| [`src/modules/auth/README.md`](../src/modules/auth/README.md) | 模块使用与边界说明：Auth 模块；阅读本目录实现前先看此文件，历史描述仍需对照真实源码。 |
| [`src/modules/auth/SETUP.md`](../src/modules/auth/SETUP.md) | 首次空库管理员初始化协议、约束和启动操作说明。 |
| [`src/modules/auth/account-password.ts`](../src/modules/auth/account-password.ts) | 校验历史 Nest scrypt、Go Argon2id/bcrypt 口令派生值，并提供新口令派生；不把旧 hash 静默重写。 |
| [`src/modules/auth/auth-audit.ts`](../src/modules/auth/auth-audit.ts) | 把真实认证/安全动作转成服务器固定的审计事件，控制失败记录和敏感字段边界。 |
| [`src/modules/auth/auth.controller.ts`](../src/modules/auth/auth.controller.ts) | 登录、退出、本人资料、setup 和敏感操作验证等管理认证入口及对应 HTTP 文档。 |
| [`src/modules/auth/auth.module.ts`](../src/modules/auth/auth.module.ts) | 认证根模块，接入会话、proof、安全因子、权限和数据库依赖，并导出 AuthService。 |
| [`src/modules/auth/auth.service.ts`](../src/modules/auth/auth.service.ts) | 管理端认证主编排：浏览器会话/PAT、实时角色重验、proof、安全版本、本人操作与相关事务。 |
| [`src/modules/auth/auth.types.ts`](../src/modules/auth/auth.types.ts) | 认证上下文、会话 bundle 和本人用户白名单类型；避免内部用户整行或凭证流向 HTTP。 |
| [`src/modules/auth/setup-state.ts`](../src/modules/auth/setup-state.ts) | 读取/记录首次系统初始化状态，串行化 setup 并修复状态标记；版本信息由服务端固定。 |

### 06 业务模块 / authorization

| 文件 | 职责与使用边界 |
| --- | --- |
| [`src/modules/authorization/README.md`](../src/modules/authorization/README.md) | 模块使用与边界说明：Authorization U0；阅读本目录实现前先看此文件，历史描述仍需对照真实源码。 |
| [`src/modules/authorization/authorization.entities.ts`](../src/modules/authorization/authorization.entities.ts) | 细粒度授权规则表实体，不与用户或金融历史做级联删除。 |
| [`src/modules/authorization/authorization.module.ts`](../src/modules/authorization/authorization.module.ts) | 装配权限目录、纯策略和数据库规则服务；真实 HTTP 宿主显式调用，不靠空全局 guard 宣称保护完成。 |
| [`src/modules/authorization/authorization.service.ts`](../src/modules/authorization/authorization.service.ts) | 读取与更新权限规则、取得策略锁，并在同事务内根据当前身份执行资源授权。 |
| [`src/modules/authorization/authorization.types.ts`](../src/modules/authorization/authorization.types.ts) | 角色、动作、资源、规则、决策和权限矩阵的类型合同；输入事实必须来自可信认证结果。 |
| [`src/modules/authorization/permission.catalog.ts`](../src/modules/authorization/permission.catalog.ts) | 固定可识别的资源/动作/角色目录及默认管理员权限；声明目录不自动开放所有操作。 |
| [`src/modules/authorization/permission.policy.ts`](../src/modules/authorization/permission.policy.ts) | 验证规则快照并计算 allow/deny 和用户覆盖，明确 deny 优先及缺省语义。 |
| [`src/modules/authorization/user-role.policy.ts`](../src/modules/authorization/user-role.policy.ts) | 用户管理动作的角色层级、本人/目标关系与 proof 需求判定；纯计算，不消费 proof。 |

### 06 业务模块 / billing

| 文件 | 职责与使用边界 |
| --- | --- |
| [`src/modules/billing/README.md`](../src/modules/billing/README.md) | 模块使用与边界说明：Billing 模块；阅读本目录实现前先看此文件，历史描述仍需对照真实源码。 |
| [`src/modules/billing/SIGNED_WALLET.md`](../src/modules/billing/SIGNED_WALLET.md) | 有符号钱包、资金守恒与人工调整的专题说明。 |
| [`src/modules/billing/account-creation-accounting.ts`](../src/modules/billing/account-creation-accounting.ts) | 在创建账号事务中按冻结策略发放注册/邀请额度，使用精确整数和收据约束防止重复奖励。 |
| [`src/modules/billing/account-creation.entity.ts`](../src/modules/billing/account-creation.entity.ts) | 账户创建金融收据实体，为真实新建动作记录幂等与额度事实；不补发历史账号。 |
| [`src/modules/billing/account-creation.types.ts`](../src/modules/billing/account-creation.types.ts) | 创建来源、金额策略和收据合同；单位为网关额度最小单位，不接受 HTTP 直接传入金额。 |
| [`src/modules/billing/billing.module.ts`](../src/modules/billing/billing.module.ts) | 额度账务模块，导出预留、结算、退款和钱包资金变更的统一业务入口。 |
| [`src/modules/billing/billing.service.ts`](../src/modules/billing/billing.service.ts) | 资金主编排：冻结价格、预留、实际 usage 结算、退额及未知结果待对账；协调请求/任务/钱包日志。 |
| [`src/modules/billing/ledger/README.md`](../src/modules/billing/ledger/README.md) | 账务流水职责说明；该子目录没有独立实现，真实流水事务在上级 billing.service.ts 等文件中。 |
| [`src/modules/billing/manual-quota-accounting.ts`](../src/modules/billing/manual-quota-accounting.ts) | 管理员手动调整额度的强原子事务，以操作 UUID、固定行锁和 journal 保证实际余额变更可核验。 |
| [`src/modules/billing/manual-quota.entity.ts`](../src/modules/billing/manual-quota.entity.ts) | 手工额度调整 journal 实体，记录资金事实；独立于提交后尽力写入的展示日志。 |
| [`src/modules/billing/manual-quota.types.ts`](../src/modules/billing/manual-quota.types.ts) | 手工调整的内部输入、冻结收据与固定业务错误，防止把请求体直接当资金指令。 |
| [`src/modules/billing/root-bootstrap-accounting.ts`](../src/modules/billing/root-bootstrap-accounting.ts) | 首次新 Root 的专用授额逻辑，与注册奖励和默认 Key 分开，并在 setup 同事务写入单例收据。 |
| [`src/modules/billing/root-bootstrap.entity.ts`](../src/modules/billing/root-bootstrap.entity.ts) | 首次 Root 授额收据实体，用全库单例约束阻止重复 bootstrap 发放。 |
| [`src/modules/billing/root-bootstrap.types.ts`](../src/modules/billing/root-bootstrap.types.ts) | 首次 Root 的固定额度、setup 锁和输入输出合同；不读取客户端覆盖或注册奖励策略。 |
| [`src/modules/billing/signed-wallet.ts`](../src/modules/billing/signed-wallet.ts) | 校验 Go 允许的有符号钱包整数，区分余额允许为负与其他计数必须非负的规则。 |
| [`src/modules/billing/wallet-accounting.ts`](../src/modules/billing/wallet-accounting.ts) | 兑换码入账、推广额度转入等钱包事务，先锁定并验证，再以 BigInt 检查余额边界。 |

### 06 业务模块 / catalog

| 文件 | 职责与使用边界 |
| --- | --- |
| [`src/modules/catalog/README.md`](../src/modules/catalog/README.md) | 模块使用与边界说明：Catalog：模型、供应商与预填组；阅读本目录实现前先看此文件，历史描述仍需对照真实源码。 |
| [`src/modules/catalog/builtin-model-reference.ts`](../src/modules/catalog/builtin-model-reference.ts) | 固定 Go 基线中四类已移植文本适配的参考模型目录；参考项不保证渠道已开通或可调用。 |
| [`src/modules/catalog/catalog-error.filter.ts`](../src/modules/catalog/catalog-error.filter.ts) | 保留供应商引用冲突需要的公开计数，其余错误仍走全局安全格式。 |
| [`src/modules/catalog/catalog.controller.ts`](../src/modules/catalog/catalog.controller.ts) | 模型元数据、厂商和预填组管理入口；调用实际服务并按操作验证管理员/Root 权限。 |
| [`src/modules/catalog/catalog.helpers.ts`](../src/modules/catalog/catalog.helpers.ts) | 元数据事务锁、字段解析、能力枚举、匹配和版本辅助，供目录与厂商操作复用。 |
| [`src/modules/catalog/catalog.module.ts`](../src/modules/catalog/catalog.module.ts) | 装配模型/厂商/预填组及同步业务，复用唯一数据库，不自行建立连接池。 |
| [`src/modules/catalog/catalog.schemas.ts`](../src/modules/catalog/catalog.schemas.ts) | 目录、厂商、预填组、同步预览和批量操作的公开 OpenAPI 结构。 |
| [`src/modules/catalog/catalog.service.ts`](../src/modules/catalog/catalog.service.ts) | 模型元数据与预填组 CRUD、引用检查和事务；不会伪造可用渠道或修改历史账务。 |
| [`src/modules/catalog/metadata-sync.service.ts`](../src/modules/catalog/metadata-sync.service.ts) | 从配置的真实网络来源取得元数据、生成预览并选择性应用；网络读取与落库分清边界。 |
| [`src/modules/catalog/vendor.service.ts`](../src/modules/catalog/vendor.service.ts) | 供应商 CRUD、引用保护，以及预览后执行的分配、合并和删除事务。 |

### 06 业务模块 / channels

| 文件 | 职责与使用边界 |
| --- | --- |
| [`src/modules/channels/README.md`](../src/modules/channels/README.md) | 模块使用与边界说明：Channels 模块；阅读本目录实现前先看此文件，历史描述仍需对照真实源码。 |
| [`src/modules/channels/UPSTREAM-LICENSE.txt`](../src/modules/channels/UPSTREAM-LICENSE.txt) | 移植渠道优先级等算法所保留的上游许可证副本。 |
| [`src/modules/channels/channel-authorization.service.ts`](../src/modules/channels/channel-authorization.service.ts) | 渠道管理的同连接授权入口，按固定锁序重验 actor、凭证、资源规则与目标渠道。 |
| [`src/modules/channels/channel-business-error.ts`](../src/modules/channels/channel-business-error.ts) | 渠道域已确认的 Go 业务失败类型和 HTTP 过滤；不把所有异常都包装成 HTTP 200。 |
| [`src/modules/channels/channel-management-audit.service.ts`](../src/modules/channels/channel-management-audit.service.ts) | 生成渠道操作的去敏审计结果，控制动作、公开事实和提交后记录方式。 |
| [`src/modules/channels/channel-operation-admission.ts`](../src/modules/channels/channel-operation-admission.ts) | 为健康/诊断等有出站风险的操作发放一次性服务端 capability，绑定配置指纹及诊断时限。 |
| [`src/modules/channels/channel-operations.service.ts`](../src/modules/channels/channel-operations.service.ts) | 优先级、批量、标签、复制和一致性等渠道管理事务；复用同一连接避免部分成功。 |
| [`src/modules/channels/channel-permission.policy.ts`](../src/modules/channels/channel-permission.policy.ts) | 按真实请求字段与变化区分 write、敏感字段和 bind 权限，空值也不能抹掉敏感字段存在性。 |
| [`src/modules/channels/channel-priority.ts`](../src/modules/channels/channel-priority.ts) | Go 优先级移动/排序与撤销计划的纯算法，使用修订指纹发现并发变化。 |
| [`src/modules/channels/channel-selection.ts`](../src/modules/channels/channel-selection.ts) | 在已过滤启用/模型/分组的候选中，选择最高优先级层并按 weight+10 抽签；不跨组重试。 |
| [`src/modules/channels/channel-write-integrity.ts`](../src/modules/channels/channel-write-integrity.ts) | 读回渠道完整存储与集合，核对预期变更和来源形态，触发器抑制/改写不能假报成功。 |
| [`src/modules/channels/channel.input.ts`](../src/modules/channels/channel.input.ts) | 渠道输入、JSON/CSV 配置、默认地址及已支持设置校验；对未实现选项明确拒绝。 |
| [`src/modules/channels/channel.service.ts`](../src/modules/channels/channel.service.ts) | 渠道 CRUD、凭证加密、列表投影和受控配置读取；上游调用使用内部配置而非 HTTP 返回对象。 |
| [`src/modules/channels/channels.controller.ts`](../src/modules/channels/channels.controller.ts) | 渠道 HTTP 管理接口和掩码响应契约，负责把请求交给授权后的真实业务操作。 |
| [`src/modules/channels/channels.module.ts`](../src/modules/channels/channels.module.ts) | 装配渠道服务、权限、批量操作与管理接口，向 Relay/Worker 提供受控渠道能力。 |

### 06 业务模块 / health

| 文件 | 职责与使用边界 |
| --- | --- |
| [`src/modules/health/health-response.dto.ts`](../src/modules/health/health-response.dto.ts) | 存活检查返回 DTO，只表示 HTTP 进程可接收请求，不表示数据库或厂商就绪。 |
| [`src/modules/health/health.controller.ts`](../src/modules/health/health.controller.ts) | 提供 GET /health/live；不调用模型或读写数据库。 |
| [`src/modules/health/health.module.ts`](../src/modules/health/health.module.ts) | 把存活检查控制器接入 HTTP 应用。 |

### 06 业务模块 / key-usage

| 文件 | 职责与使用边界 |
| --- | --- |
| [`src/modules/key-usage/README.md`](../src/modules/key-usage/README.md) | 模块使用与边界说明：API Key 只读用量与日志；阅读本目录实现前先看此文件，历史描述仍需对照真实源码。 |
| [`src/modules/key-usage/key-usage.controller.ts`](../src/modules/key-usage/key-usage.controller.ts) | 专用只读 Key 的预算/日志入口，先进行关键 IP 限流再鉴权，不复用管理端身份。 |
| [`src/modules/key-usage/key-usage.module.ts`](../src/modules/key-usage/key-usage.module.ts) | 只读 Key 接线及仅限对应路径的 CORS/预检；不启用全站任意跨域。 |
| [`src/modules/key-usage/key-usage.projection.ts`](../src/modules/key-usage/key-usage.projection.ts) | 生成普通 Key 日志白名单和安全数值投影，限制 other 字段并保留必要的原始数字语义。 |
| [`src/modules/key-usage/key-usage.service.ts`](../src/modules/key-usage/key-usage.service.ts) | 按当前 Key/owner 查询只读预算和日志，不开放其他用户或 Root 视图。 |
| [`src/modules/key-usage/key-usage.swagger.ts`](../src/modules/key-usage/key-usage.swagger.ts) | 只读预算/日志的 Go HTTP 契约，区分单计数安全整数和合计的精确 int64 输出。 |
| [`src/modules/key-usage/key-usage.types.ts`](../src/modules/key-usage/key-usage.types.ts) | 只读鉴权后的最小 Key 视图，内部使用真实 ID，不包含密文或完整用户记录。 |

### 06 业务模块 / models

| 文件 | 职责与使用边界 |
| --- | --- |
| [`src/modules/models/README.md`](../src/modules/models/README.md) | 模块使用与边界说明：Models 模块；阅读本目录实现前先看此文件，历史描述仍需对照真实源码。 |
| [`src/modules/models/models.controller.ts`](../src/modules/models/models.controller.ts) | New API 模型选择、价格展示与管理员价格配置的 HTTP 入口。 |
| [`src/modules/models/models.module.ts`](../src/modules/models/models.module.ts) | 装配用户可见模型目录与价格服务，复用设置、认证和定价模块。 |
| [`src/modules/models/models.service.ts`](../src/modules/models/models.service.ts) | 结合实际渠道、分组、模型策略和定价生成可用目录；目录展示与纯元数据管理分开。 |

### 06 业务模块 / notifications

| 文件 | 职责与使用边界 |
| --- | --- |
| [`src/modules/notifications/README.md`](../src/modules/notifications/README.md) | 模块使用与边界说明：账号邮件传输；阅读本目录实现前先看此文件，历史描述仍需对照真实源码。 |
| [`src/modules/notifications/account-mail.service.ts`](../src/modules/notifications/account-mail.service.ts) | 唯一账号邮件传输服务，读取安全配置、校验收件人与 SMTP/TLS，并真实发送通知；不记录验证码或链接。 |
| [`src/modules/notifications/notifications.module.ts`](../src/modules/notifications/notifications.module.ts) | 装配并导出共享邮件传输实例，不反向依赖 Auth/Recovery，避免循环依赖。 |

### 06 业务模块 / oauth

| 文件 | 职责与使用边界 |
| --- | --- |
| [`src/modules/oauth/README.md`](../src/modules/oauth/README.md) | 模块使用与边界说明：GitHub OAuth 首片；阅读本目录实现前先看此文件，历史描述仍需对照真实源码。 |
| [`src/modules/oauth/github-binding.controller.ts`](../src/modules/oauth/github-binding.controller.ts) | 管理员清除 GitHub/邮箱绑定的真实入口；不代表已实现所有 provider 或本人自助解绑。 |
| [`src/modules/oauth/github-identity.store.ts`](../src/modules/oauth/github-identity.store.ts) | GitHub 永久 subject 与旧用户名兼容绑定的所有权查询、命名空间锁及迁移辅助。 |
| [`src/modules/oauth/github-oauth.service.ts`](../src/modules/oauth/github-oauth.service.ts) | GitHub 登录、绑定、验证和管理员清理编排；网络阶段不持事务，身份/奖励在同连接提交。 |
| [`src/modules/oauth/github-policy.ts`](../src/modules/oauth/github-policy.ts) | 读取 Go GitHub 开关与必需凭证，生成配置指纹，使凭证或 origin 轮换后的旧 flow 失效。 |
| [`src/modules/oauth/github.client.ts`](../src/modules/oauth/github.client.ts) | 有界的 GitHub 官方 HTTP 客户端，执行授权码/用户资料交换并限制时长与响应体。 |
| [`src/modules/oauth/oauth-flow.store.ts`](../src/modules/oauth/oauth-flow.store.ts) | 单次 OAuth state/nonce 的 HMAC、独立 Cookie 和加密 flow 持久化，处理并发仪式与重放。 |
| [`src/modules/oauth/oauth.controller.ts`](../src/modules/oauth/oauth.controller.ts) | 公开当前已实现的 GitHub state/callback 仪式，区分登录、绑定与敏感验证。 |
| [`src/modules/oauth/oauth.entities.ts`](../src/modules/oauth/oauth.entities.ts) | OAuth flow 和身份 claim 实体；保存摘要及加密 payload，不保存可复用的 OAuth code/token。 |
| [`src/modules/oauth/oauth.module.ts`](../src/modules/oauth/oauth.module.ts) | 装配 GitHub transport、flow 存储和服务，根应用显式引入才暴露对应能力。 |
| [`src/modules/oauth/oauth.swagger.ts`](../src/modules/oauth/oauth.swagger.ts) | OAuth 成功/业务失败/state/callback 响应说明，保留 Go Unix 秒和信封差异。 |
| [`src/modules/oauth/oauth.types.ts`](../src/modules/oauth/oauth.types.ts) | GitHub 仪式、可信主认证事实、profile、transport 注入 token 和固定错误类型。 |

### 06 业务模块 / observability

| 文件 | 职责与使用边界 |
| --- | --- |
| [`src/modules/observability/README.md`](../src/modules/observability/README.md) | 模块使用与边界说明：性能指标与系统节点信息；阅读本目录实现前先看此文件，历史描述仍需对照真实源码。 |
| [`src/modules/observability/observability.controller.ts`](../src/modules/observability/observability.controller.ts) | 模型性能和实例信息查询入口，按当前身份与价格导航策略限制可见分组。 |
| [`src/modules/observability/observability.module.ts`](../src/modules/observability/observability.module.ts) | 装配真实单节点观测服务；不假装已接入 Redis、多节点注册或同步队列。 |
| [`src/modules/observability/observability.schemas.ts`](../src/modules/observability/observability.schemas.ts) | 性能摘要、小时明细和实例信息的 OpenAPI schema；无样本不填造健康数据。 |
| [`src/modules/observability/performance.service.ts`](../src/modules/observability/performance.service.ts) | 记录真实 Relay 结束路径的性能样本并聚合成功率/延迟，区分本地拒绝和上游故障。 |
| [`src/modules/observability/system-info.service.ts`](../src/modules/observability/system-info.service.ts) | 返回当前 Node 进程的去敏运行信息，不读取任意环境变量或伪造集群节点。 |

### 06 业务模块 / plugins

| 文件 | 职责与使用边界 |
| --- | --- |
| [`src/modules/plugins/README.md`](../src/modules/plugins/README.md) | 模块使用与边界说明：Plugins / Tasks 兼容切片；阅读本目录实现前先看此文件，历史描述仍需对照真实源码。 |
| [`src/modules/plugins/plugin-registry.service.ts`](../src/modules/plugins/plugin-registry.service.ts) | 合并内置工厂与数据库 override，真实编译并按已接线宿主判定可执行能力，避免仅凭 meta 虚报支持。 |
| [`src/modules/plugins/plugin-write-integrity.ts`](../src/modules/plugins/plugin-write-integrity.ts) | 核对插件版本实际存储、摘要和最终集合，激活/停用也要保护未修改配置，防止触发器造成假成功。 |
| [`src/modules/plugins/plugin.types.ts`](../src/modules/plugins/plugin.types.ts) | 插件版本、stage 和共享锁合同，确保 source 与 hash 指向同一份源码。 |
| [`src/modules/plugins/plugin.validation.ts`](../src/modules/plugins/plugin.validation.ts) | 校验插件 key、清单和图标并计算源码摘要，拒绝保留名称、非法图标和越界输入。 |
| [`src/modules/plugins/plugins.controller.ts`](../src/modules/plugins/plugins.controller.ts) | 插件安装、源码、版本、启停和历史列表管理；Root 写权限与 Admin 可绑定选项分别处理。 |
| [`src/modules/plugins/plugins.entities.ts`](../src/modules/plugins/plugins.entities.ts) | 安装插件版本和历史任务实体；源码/私有字段默认不选出，历史任务不级联删除或自动执行。 |
| [`src/modules/plugins/plugins.module.ts`](../src/modules/plugins/plugins.module.ts) | 装配工厂注册、隔离引擎、管理服务和控制器；真实执行宿主由其他模块显式接入。 |
| [`src/modules/plugins/plugins.schemas.ts`](../src/modules/plugins/plugins.schemas.ts) | 插件元数据、版本、来源及运行状态的公开 HTTP schema。 |
| [`src/modules/plugins/plugins.service.ts`](../src/modules/plugins/plugins.service.ts) | 插件安装/市场读取、版本激活、禁用、删除与来源配置的真实业务，处理摘要、引用和事务授权。 |
| [`src/modules/plugins/runtime/README.md`](../src/modules/plugins/runtime/README.md) | 模块使用与边界说明：插件解释器生命周期；阅读本目录实现前先看此文件，历史描述仍需对照真实源码。 |
| [`src/modules/plugins/runtime/host-helpers.ts`](../src/modules/plugins/runtime/host-helpers.ts) | 注入 QuickJS 的纯 JSON 辅助函数源码，没有 Node 对象、文件系统或直接网络桥。 |
| [`src/modules/plugins/runtime/isolated-execution.ts`](../src/modules/plugins/runtime/isolated-execution.ts) | 父进程启动有界子进程、传入明确参数并限制时间/字节/并发；子进程环境不继承凭证。 |
| [`src/modules/plugins/runtime/isolated-runner.ts`](../src/modules/plugins/runtime/isolated-runner.ts) | 一次性 QuickJS 子进程入口，编译/调用插件并通过受控协议输出结果，限制堆、栈和执行时间。 |
| [`src/modules/plugins/runtime/isolated-session-runner.ts`](../src/modules/plugins/runtime/isolated-session-runner.ts) | 会话式 QuickJS 子进程入口，用 NDJSON 接收有序调用，支持真实回复处理会话。 |
| [`src/modules/plugins/runtime/plugin-call.ts`](../src/modules/plugins/runtime/plugin-call.ts) | 序列化可调用 hook 与参数，只传 JSON 数据，不把宿主对象引用交给插件。 |
| [`src/modules/plugins/runtime/plugin-engine.service.ts`](../src/modules/plugins/runtime/plugin-engine.service.ts) | 插件检查和执行门面，以真实编译结果读取 meta/hooks，并调用隔离执行器。 |
| [`src/modules/plugins/runtime/plugin-session.ts`](../src/modules/plugins/runtime/plugin-session.ts) | 父进程的隔离会话 RPC，维护请求序号、单个在途调用、输出限制和异常终止。 |

### 06 业务模块 / plugins / builtin

| 文件 | 职责与使用边界 |
| --- | --- |
| [`src/modules/plugins/builtin/LICENSE`](../src/modules/plugins/builtin/LICENSE) | 随原样移植的内置插件保留的 AGPLv3 许可证。 |
| [`src/modules/plugins/builtin/NOTICE`](../src/modules/plugins/builtin/NOTICE) | 内置插件来源及版权说明，随插件源码一起保留。 |
| [`src/modules/plugins/builtin/alibaba/plugin.js`](../src/modules/plugins/builtin/alibaba/plugin.js) | 阿里 Wan 视频任务协议和用量事实工厂；源码已携带；所需网络/媒体/provider 等宿主未完整接线，不能据此承诺可执行。 |
| [`src/modules/plugins/builtin/auto-reasoning/icon.svg`](../src/modules/plugins/builtin/auto-reasoning/icon.svg) | auto-reasoning 工厂的静态 SVG 图标，用于管理界面识别；不是任务产物。 |
| [`src/modules/plugins/builtin/auto-reasoning/plugin.js`](../src/modules/plugins/builtin/auto-reasoning/plugin.js) | 模型推理强度的请求变换 hook；当前真实请求/回复宿主已支持，作用范围见 plugins/README.md。 |
| [`src/modules/plugins/builtin/content-moderation/icon.svg`](../src/modules/plugins/builtin/content-moderation/icon.svg) | content-moderation 工厂的静态 SVG 图标，用于管理界面识别；不是任务产物。 |
| [`src/modules/plugins/builtin/content-moderation/plugin.js`](../src/modules/plugins/builtin/content-moderation/plugin.js) | 基于 moderation 的请求/回复审核 hook 定义；源码已携带；所需网络/媒体/provider 等宿主未完整接线，不能据此承诺可执行。 |
| [`src/modules/plugins/builtin/doubao/plugin.js`](../src/modules/plugins/builtin/doubao/plugin.js) | Seedance 视频任务协议与能力元数据工厂；源码已携带；所需网络/媒体/provider 等宿主未完整接线，不能据此承诺可执行。 |
| [`src/modules/plugins/builtin/google/plugin.js`](../src/modules/plugins/builtin/google/plugin.js) | Gemini API 的 Veo 视频任务工厂；源码已携带；所需网络/媒体/provider 等宿主未完整接线，不能据此承诺可执行。 |
| [`src/modules/plugins/builtin/hailuo/plugin.js`](../src/modules/plugins/builtin/hailuo/plugin.js) | MiniMax/海螺视频任务及计费事实工厂；源码已携带；所需网络/媒体/provider 等宿主未完整接线，不能据此承诺可执行。 |
| [`src/modules/plugins/builtin/image-compress/icon.svg`](../src/modules/plugins/builtin/image-compress/icon.svg) | image-compress 工厂的静态 SVG 图标，用于管理界面识别；不是任务产物。 |
| [`src/modules/plugins/builtin/image-compress/plugin.js`](../src/modules/plugins/builtin/image-compress/plugin.js) | 请求图片压缩变换 hook 定义；源码已携带；所需网络/媒体/provider 等宿主未完整接线，不能据此承诺可执行。 |
| [`src/modules/plugins/builtin/jimeng-omnihuman/plugin.js`](../src/modules/plugins/builtin/jimeng-omnihuman/plugin.js) | 即梦 OmniHuman 数字人任务协议工厂；源码已携带；所需网络/媒体/provider 等宿主未完整接线，不能据此承诺可执行。 |
| [`src/modules/plugins/builtin/jimeng/plugin.js`](../src/modules/plugins/builtin/jimeng/plugin.js) | 即梦视频提交/查询与结果解析工厂；源码已携带；所需网络/媒体/provider 等宿主未完整接线，不能据此承诺可执行。 |
| [`src/modules/plugins/builtin/kling/plugin.js`](../src/modules/plugins/builtin/kling/plugin.js) | 快手可灵视频任务协议工厂；源码已携带；所需网络/媒体/provider 等宿主未完整接线，不能据此承诺可执行。 |
| [`src/modules/plugins/builtin/param-override/icon.svg`](../src/modules/plugins/builtin/param-override/icon.svg) | param-override 工厂的静态 SVG 图标，用于管理界面识别；不是任务产物。 |
| [`src/modules/plugins/builtin/param-override/plugin.js`](../src/modules/plugins/builtin/param-override/plugin.js) | 全局/分组参数覆盖的出站 hook 定义；源码已携带；所需网络/媒体/provider 等宿主未完整接线，不能据此承诺可执行。 |
| [`src/modules/plugins/builtin/request-filter/icon.svg`](../src/modules/plugins/builtin/request-filter/icon.svg) | request-filter 工厂的静态 SVG 图标，用于管理界面识别；不是任务产物。 |
| [`src/modules/plugins/builtin/request-filter/plugin.js`](../src/modules/plugins/builtin/request-filter/plugin.js) | 关键词/正则请求与回复过滤 hook；当前真实请求/回复宿主已支持，作用范围见 plugins/README.md。 |
| [`src/modules/plugins/builtin/request-redact/icon.svg`](../src/modules/plugins/builtin/request-redact/icon.svg) | request-redact 工厂的静态 SVG 图标，用于管理界面识别；不是任务产物。 |
| [`src/modules/plugins/builtin/request-redact/plugin.js`](../src/modules/plugins/builtin/request-redact/plugin.js) | 邮箱/手机号等敏感文本脱敏 hook；当前真实请求/回复宿主已支持，作用范围见 plugins/README.md。 |
| [`src/modules/plugins/builtin/seed3d/plugin.js`](../src/modules/plugins/builtin/seed3d/plugin.js) | Seed3D JSON 提交/轮询和 ZIP 产物工厂；当前已接线的 JSON 任务主线，范围见 task-runtime/README.md。 |
| [`src/modules/plugins/builtin/sora/plugin.js`](../src/modules/plugins/builtin/sora/plugin.js) | OpenAI Sora 视频生成/remix 任务工厂；源码已携带；所需网络/媒体/provider 等宿主未完整接线，不能据此承诺可执行。 |
| [`src/modules/plugins/builtin/sunoapi/plugin.js`](../src/modules/plugins/builtin/sunoapi/plugin.js) | 第三方 SunoAPI 音乐/歌词任务工厂（非官方 Suno API）；源码已携带；所需网络/媒体/provider 等宿主未完整接线，不能据此承诺可执行。 |
| [`src/modules/plugins/builtin/vertex-ai/plugin.js`](../src/modules/plugins/builtin/vertex-ai/plugin.js) | Vertex AI 媒体任务及用量维度工厂；源码已携带；所需网络/媒体/provider 等宿主未完整接线，不能据此承诺可执行。 |
| [`src/modules/plugins/builtin/vidu-image/plugin.js`](../src/modules/plugins/builtin/vidu-image/plugin.js) | Vidu 异步图片生成协议工厂；源码已携带；所需网络/媒体/provider 等宿主未完整接线，不能据此承诺可执行。 |
| [`src/modules/plugins/builtin/vidu/plugin.js`](../src/modules/plugins/builtin/vidu/plugin.js) | Vidu 视频生成任务工厂；源码已携带；所需网络/媒体/provider 等宿主未完整接线，不能据此承诺可执行。 |
| [`src/modules/plugins/builtin/xai/plugin.js`](../src/modules/plugins/builtin/xai/plugin.js) | xAI 视频生成/编辑与用量维度工厂；源码已携带；所需网络/媒体/provider 等宿主未完整接线，不能据此承诺可执行。 |
| [`src/modules/plugins/builtin/zhipu-video/plugin.js`](../src/modules/plugins/builtin/zhipu-video/plugin.js) | 智谱 CogVideoX 异步视频任务工厂；源码已携带；所需网络/媒体/provider 等宿主未完整接线，不能据此承诺可执行。 |

### 06 业务模块 / pricing

| 文件 | 职责与使用边界 |
| --- | --- |
| [`src/modules/pricing/README.md`](../src/modules/pricing/README.md) | 模块使用与边界说明：模型价格与账务快照；阅读本目录实现前先看此文件，历史描述仍需对照真实源码。 |
| [`src/modules/pricing/TASK_PRICING.md`](../src/modules/pricing/TASK_PRICING.md) | 任务计费事实、预算快照和终态结算的专题合同。 |
| [`src/modules/pricing/UPSTREAM-LICENSE.txt`](../src/modules/pricing/UPSTREAM-LICENSE.txt) | 移植 Go 费率和表达式算法所保留的上游许可证副本。 |
| [`src/modules/pricing/expression/parser.ts`](../src/modules/pricing/expression/parser.ts) | 把支持的计费表达式编译成受限语法树，拒绝未知语法；不使用 JavaScript eval。 |
| [`src/modules/pricing/expression/runtime.ts`](../src/modules/pricing/expression/runtime.ts) | 执行确定性的条件、GJSON 子集路径、时间与计费函数，读取已确认的计费上下文。 |
| [`src/modules/pricing/expression/types.ts`](../src/modules/pricing/expression/types.ts) | 表达式节点、token 变量、时间函数和计费函数的允许集合。 |
| [`src/modules/pricing/pricing.admission.ts`](../src/modules/pricing/pricing.admission.ts) | 冻结免费模型与预耗准入事实，区分价格计算为零和显式免费模型策略。 |
| [`src/modules/pricing/pricing.config.ts`](../src/modules/pricing/pricing.config.ts) | 读取模型价格映射、匹配规则与内置表达式，生成稳定配置表示和版本指纹。 |
| [`src/modules/pricing/pricing.controller.ts`](../src/modules/pricing/pricing.controller.ts) | 管理员价格配置、预览与转换接口，使用已支持的完整价格草稿合同。 |
| [`src/modules/pricing/pricing.decimal.ts`](../src/modules/pricing/pricing.decimal.ts) | 十进制有理数运算与额度舍入/上界检查，避免用浮点乘法直接计算资金。 |
| [`src/modules/pricing/pricing.defaults.ts`](../src/modules/pricing/pricing.defaults.ts) | 固定 Go 基线的内置默认费率，不代表厂商当前公开价格或实时折扣。 |
| [`src/modules/pricing/pricing.engine.ts`](../src/modules/pricing/pricing.engine.ts) | 校验实际 token usage、生成价格快照、估算预算并计算最终 token 费用。 |
| [`src/modules/pricing/pricing.expression-budget.ts`](../src/modules/pricing/pricing.expression-budget.ts) | 对表达式做区间估算，给请求预留提供可证明的上界；未知条件不能随意当免费。 |
| [`src/modules/pricing/pricing.module.ts`](../src/modules/pricing/pricing.module.ts) | 定价模块装配，管理配置和纯计价能力；通过只读注入合同使用真实插件元数据。 |
| [`src/modules/pricing/pricing.plugins.ts`](../src/modules/pricing/pricing.plugins.ts) | 定价侧的插件能力/usage schema 合同，避免 Pricing 直接反向依赖执行器。 |
| [`src/modules/pricing/pricing.service.ts`](../src/modules/pricing/pricing.service.ts) | 统一价格读写、预览、快照与出站报价入口；使用设置锁和版本检查避免覆盖并发修改。 |
| [`src/modules/pricing/pricing.types.ts`](../src/modules/pricing/pricing.types.ts) | 价格键、用量、准入事实、冻结快照和报价合同，明确缺失继承与显式零价的差别。 |
| [`src/modules/pricing/runtime-plugin-source.module.ts`](../src/modules/pricing/runtime-plugin-source.module.ts) | 把真实已注册宿主的插件能力只读提供给定价；清单存在不等于可计费执行。 |
| [`src/modules/pricing/task-pricing.engine.ts`](../src/modules/pricing/task-pricing.engine.ts) | 按已声明的任务事实 schema 校验用量、预估预算和结算费用，并限制时长/数量边界。 |
| [`src/modules/pricing/task-pricing.types.ts`](../src/modules/pricing/task-pricing.types.ts) | 任务计费事实、上下界和快照合同；不把请求正文、凭证或任意对象存为计费事实。 |

### 06 业务模块 / providers

| 文件 | 职责与使用边界 |
| --- | --- |
| [`src/modules/providers/README.md`](../src/modules/providers/README.md) | 模块使用与边界说明：Providers 模块；阅读本目录实现前先看此文件，历史描述仍需对照真实源码。 |
| [`src/modules/providers/adapters/anthropic/README.md`](../src/modules/providers/adapters/anthropic/README.md) | Anthropic Messages 适配的预留设计说明；当前没有该目录下的可执行适配器。 |
| [`src/modules/providers/adapters/fashn/README.md`](../src/modules/providers/adapters/fashn/README.md) | FASHN 试衣任务适配的预留设计说明；当前没有提交/查询或真实计费实现。 |
| [`src/modules/providers/adapters/gemini/README.md`](../src/modules/providers/adapters/gemini/README.md) | 模块使用与边界说明：Gemini 适配器；阅读本目录实现前先看此文件，历史描述仍需对照真实源码。 |
| [`src/modules/providers/adapters/gemini/gemini.adapter.ts`](../src/modules/providers/adapters/gemini/gemini.adapter.ts) | 转换纯文本 OpenAI 请求与 Gemini 原生 JSON/SSE，映射响应、usage 和结束事件。 |
| [`src/modules/providers/adapters/openai/README.md`](../src/modules/providers/adapters/openai/README.md) | 模块使用与边界说明：OpenAI 适配器；阅读本目录实现前先看此文件，历史描述仍需对照真实源码。 |
| [`src/modules/providers/adapters/openai/chat-protocol.ts`](../src/modules/providers/adapters/openai/chat-protocol.ts) | 验证聊天消息、tools/functions 和结构化输出的受支持字段，作为入口及最终 wire 的共同约束。 |
| [`src/modules/providers/adapters/openai/schema-key-order.ts`](../src/modules/providers/adapters/openai/schema-key-order.ts) | 扫描原始 JSON 中受支持 schema 位置的键顺序，防止解析/序列化造成不被支持的隐式变化。 |
| [`src/modules/providers/adapters/openai/schema-numbers.ts`](../src/modules/providers/adapters/openai/schema-numbers.ts) | 核对原始 schema 数字与 JS 可序列化值是否精确相同，拒绝静默精度损失。 |
| [`src/modules/providers/contracts/README.md`](../src/modules/providers/contracts/README.md) | 预留厂商合同分层说明；当前类型分布在 providers、relay 与 task-runtime 的实际源码中。 |
| [`src/modules/providers/provider.errors.ts`](../src/modules/providers/provider.errors.ts) | 只保留安全状态和分类的上游错误，不携带请求密钥、完整 URL 或响应正文。 |
| [`src/modules/providers/provider.options.ts`](../src/modules/providers/provider.options.ts) | 校验/应用渠道参数覆盖、模型上下文与套餐协议前缀；保护模型、消息和预算上限。 |
| [`src/modules/providers/provider.service.ts`](../src/modules/providers/provider.service.ts) | 真实上游 HTTP 调用及四类文本协议分派，处理地址白名单、超时/取消、请求准备和流式响应。 |
| [`src/modules/providers/providers.module.ts`](../src/modules/providers/providers.module.ts) | 装配并导出 ProviderService；不负责用户额度、渠道 CRUD 或数据库管理。 |
| [`src/modules/providers/registry/README.md`](../src/modules/providers/registry/README.md) | 预留注册表分层设计；当前真实文本分派在 provider.service.ts，插件注册在 plugin-registry.service.ts。 |

### 06 业务模块 / recovery

| 文件 | 职责与使用边界 |
| --- | --- |
| [`src/modules/recovery/README.md`](../src/modules/recovery/README.md) | 模块使用与边界说明：注册与邮件找回密码；阅读本目录实现前先看此文件，历史描述仍需对照真实源码。 |
| [`src/modules/recovery/default-registration-token.ts`](../src/modules/recovery/default-registration-token.ts) | 仅在已支持的密码注册路径创建默认模型 Key，使用 Go 格式随机值和服务端固定策略。 |
| [`src/modules/recovery/email-binding.controller.ts`](../src/modules/recovery/email-binding.controller.ts) | 本人邮箱绑定的真实 HTTP 仪式，身份和 proof 来自服务端，不接受 owner/确认标记冒充完成。 |
| [`src/modules/recovery/email-binding.service.ts`](../src/modules/recovery/email-binding.service.ts) | 邮箱验证码发送与完成绑定，保存加密仪式、固定旧邮箱/版本并在事务中重验所有权。 |
| [`src/modules/recovery/email-ownership.ts`](../src/modules/recovery/email-ownership.ts) | 规范邮箱的互斥锁与占用检查，包括软删除身份，供创建、绑定和生命周期事务共用。 |
| [`src/modules/recovery/recovery-policy.ts`](../src/modules/recovery/recovery-policy.ts) | 邮箱规范化、允许域名、注册开关和固定 Go 恢复业务错误的纯规则。 |
| [`src/modules/recovery/recovery.controller.ts`](../src/modules/recovery/recovery.controller.ts) | 匿名注册/找回密码相关入口，调用持久验证码与真实邮件服务，不自行签发登录凭证。 |
| [`src/modules/recovery/recovery.entities.ts`](../src/modules/recovery/recovery.entities.ts) | 按用途+邮箱保存验证码 HMAC、代次和固定账号版本的实体；不保存可直接使用的验证码。 |
| [`src/modules/recovery/recovery.module.ts`](../src/modules/recovery/recovery.module.ts) | 装配账号恢复、注册和邮箱绑定；复用唯一数据库、加密设置与邮件服务。 |
| [`src/modules/recovery/recovery.service.ts`](../src/modules/recovery/recovery.service.ts) | 注册/匿名恢复编排及安全邮件模板，协调验证码、账号创建和 Billing 奖励；发送失败不能假成功。 |

### 06 业务模块 / redemptions

| 文件 | 职责与使用边界 |
| --- | --- |
| [`src/modules/redemptions/redemption.input.ts`](../src/modules/redemptions/redemption.input.ts) | 兑换码管理草稿和批量 ID 校验，限制名称/数量/额度；更新不会悄悄发行新代码。 |
| [`src/modules/redemptions/redemptions.controller.ts`](../src/modules/redemptions/redemptions.controller.ts) | 管理员发行与管理兑换码入口；明文代码具有资金价值，响应禁止缓存。 |
| [`src/modules/redemptions/redemptions.module.ts`](../src/modules/redemptions/redemptions.module.ts) | 装配兑换凭证 CRUD；实际入账交给 Billing，不在控制器直接修改钱包。 |
| [`src/modules/redemptions/redemptions.service.ts`](../src/modules/redemptions/redemptions.service.ts) | 创建、查询、修改和停用兑换凭证，保存密文并按权限读取，不承担实际兑换加款。 |

### 06 业务模块 / relay

| 文件 | 职责与使用边界 |
| --- | --- |
| [`src/modules/relay/README.md`](../src/modules/relay/README.md) | 模块使用与边界说明：Relay 模块；阅读本目录实现前先看此文件，历史描述仍需对照真实源码。 |
| [`src/modules/relay/chat.input.ts`](../src/modules/relay/chat.input.ts) | 规范化聊天 HTTP 输入并拒绝不受支持字段，形成后续准入、插件和 Provider 使用的可信请求。 |
| [`src/modules/relay/chat.schema.ts`](../src/modules/relay/chat.schema.ts) | Swagger 中聊天请求的实际支持字段，需与运行时校验保持一致。 |
| [`src/modules/relay/completion-protocol.ts`](../src/modules/relay/completion-protocol.ts) | 核对完整聊天/流式完成协议、choices、工具调用和终态结构，避免伪造完成后错误结算。 |
| [`src/modules/relay/relay.controller.ts`](../src/modules/relay/relay.controller.ts) | 对外 /v1/models、聊天及 Playground 等接口入口，区分模型 Key 和管理端认证。 |
| [`src/modules/relay/relay.module.ts`](../src/modules/relay/relay.module.ts) | 装配鉴权后聊天编排依赖：渠道、模型、插件、Provider、计价、账务和性能统计。 |
| [`src/modules/relay/relay.service.ts`](../src/modules/relay/relay.service.ts) | 一次请求主链路：冻结身份/策略、选渠道、执行插件、预留、调用上游、处理 JSON/SSE、结算或待对账。 |
| [`src/modules/relay/reply-adapter.ts`](../src/modules/relay/reply-adapter.ts) | 把非流式/流式 OpenAI 回复接入检查/脱敏会话；只释放已检查文本，原 usage 不由插件改写。 |
| [`src/modules/relay/request-policy.ts`](../src/modules/relay/request-policy.ts) | 校验最终 wire 与本地内容策略，明确本地拒绝不能归因供应商或触发渠道自动禁用。 |
| [`src/modules/relay/sse-reader.ts`](../src/modules/relay/sse-reader.ts) | 有界读取完整 SSE 帧，处理 UTF-8/CRLF 跨块、取消和真实 EOF，不把取消当成功结束。 |
| [`src/modules/relay/tool-pricing-policy.service.ts`](../src/modules/relay/tool-pricing-policy.service.ts) | 拒绝尚未迁移的自定义工具按次收费配置，避免已启用按次费用却只收 token 费。 |

### 06 业务模块 / request-processing

| 文件 | 职责与使用边界 |
| --- | --- |
| [`src/modules/request-processing/README.md`](../src/modules/request-processing/README.md) | 模块使用与边界说明：Request processing；阅读本目录实现前先看此文件，历史描述仍需对照真实源码。 |
| [`src/modules/request-processing/config-validation.service.ts`](../src/modules/request-processing/config-validation.service.ts) | 在隔离 QuickJS 中校验插件配置/schema 和 pattern，防止不受信任正则阻塞 Node 主线程。 |
| [`src/modules/request-processing/model-modifiers.ts`](../src/modules/request-processing/model-modifiers.ts) | 按 Go 语义剥离连续尾部模型修饰符，仅用于范围匹配，保留真实模型名中的其他 @。 |
| [`src/modules/request-processing/reply-contract.ts`](../src/modules/request-processing/reply-contract.ts) | 回复窗口、掩码和检查结果合同；校验安全释放范围，避免未检查原文泄漏。 |
| [`src/modules/request-processing/reply-session.ts`](../src/modules/request-processing/reply-session.ts) | 固定本次回复的插件实例快照、文本偏移和检查结果，协调流式分块的有序释放。 |
| [`src/modules/request-processing/request-effects.ts`](../src/modules/request-processing/request-effects.ts) | 应用插件允许的请求变更，禁止覆盖宿主认证、连接头、身份和出站后的计费字段。 |
| [`src/modules/request-processing/request-plan.ts`](../src/modules/request-processing/request-plan.ts) | 冻结实例/执行版本和 stage 顺序，设置变化不会替换已在途请求的插件版本。 |
| [`src/modules/request-processing/request-processing.controller.ts`](../src/modules/request-processing/request-processing.controller.ts) | 实例配置、绑定范围读取与真实 dry-run 接口；读取权限和 Root 配置/调试权限分开。 |
| [`src/modules/request-processing/request-processing.module.ts`](../src/modules/request-processing/request-processing.module.ts) | 装配请求插件流水线，可由 Relay 复用而不建立任务执行循环依赖。 |
| [`src/modules/request-processing/request-processing.schemas.ts`](../src/modules/request-processing/request-processing.schemas.ts) | 实例、作用范围、stage 和处理响应的 HTTP schema；非 Root 读取不暴露私有 config。 |
| [`src/modules/request-processing/request-processing.service.ts`](../src/modules/request-processing/request-processing.service.ts) | 持久化有序实例配置、生成执行计划、prepare/dry-run，并在实际请求阶段调用隔离插件。 |
| [`src/modules/request-processing/request-processing.types.ts`](../src/modules/request-processing/request-processing.types.ts) | 实例、模型/渠道作用范围和输入合同；最终作用范围须与真实可执行声明取交集。 |
| [`src/modules/request-processing/request-record.ts`](../src/modules/request-processing/request-record.ts) | 把内部执行结果缩减成有界、安全的请求处理记录，不保存任意插件值或秘密上下文。 |

### 06 业务模块 / security

| 文件 | 职责与使用边界 |
| --- | --- |
| [`src/modules/security/README.md`](../src/modules/security/README.md) | 模块使用与边界说明：Account security — 切片 A/B/C；阅读本目录实现前先看此文件，历史描述仍需对照真实源码。 |
| [`src/modules/security/access-token-auth.ts`](../src/modules/security/access-token-auth.ts) | 认证 nap_ PAT 并执行角色下限和当前路由 scope；角色门先于静态 scope，不创建浏览器会话。 |
| [`src/modules/security/access-token-policy.ts`](../src/modules/security/access-token-policy.ts) | PAT 名称/scope 规范化、资源目录和路由权限映射；静态声明不能取代当前用户权限。 |
| [`src/modules/security/access-token.entity.ts`](../src/modules/security/access-token.entity.ts) | 长期管理凭证实体，只保存不可逆摘要和受控元数据。 |
| [`src/modules/security/access-tokens.controller.ts`](../src/modules/security/access-tokens.controller.ts) | 浏览器会话管理本人 PAT 的 HTTP 入口，禁止 PAT 用自身权限扩张凭证。 |
| [`src/modules/security/access-tokens.service.ts`](../src/modules/security/access-tokens.service.ts) | PAT 发放、查询、撤销及 scope 生命周期，结合 owner、当前权限和敏感 proof。 |
| [`src/modules/security/admin-user-security.integrity.ts`](../src/modules/security/admin-user-security.integrity.ts) | 管理员 TOTP 重置、绑定清理等固定操作的存储计划与最终回读，确保版本/凭证真的按预期改变。 |
| [`src/modules/security/admin-user-security.protocol.ts`](../src/modules/security/admin-user-security.protocol.ts) | 固定 Go 管理员安全协议的输入、错误、proof 上下文、统计舍入与绑定类型规范化；纯计算。 |
| [`src/modules/security/critical-rate-limit.service.ts`](../src/modules/security/critical-rate-limit.service.ts) | 基于唯一 PostgreSQL 池实现 IP/用户敏感操作固定窗口限流，多个进程共享计数。 |
| [`src/modules/security/security-audit.entity.ts`](../src/modules/security/security-audit.entity.ts) | 内部安全变更审计实体，仅保存服务端挑选的事件事实，不存原始请求或凭证。 |
| [`src/modules/security/session.controller.ts`](../src/modules/security/session.controller.ts) | 本人登录会话列表和撤销入口，任何 sid 操作必须与当前真实用户对应。 |
| [`src/modules/security/totp.ts`](../src/modules/security/totp.ts) | TOTP 密钥/一次码验证及恢复码生成和规范化的纯密码学辅助。 |
| [`src/modules/security/two-factor.controller.ts`](../src/modules/security/two-factor.controller.ts) | TOTP 设置、启停和恢复码仪式入口，秘密仅在获授权的初始化/重建时展示。 |
| [`src/modules/security/two-factor.entities.ts`](../src/modules/security/two-factor.entities.ts) | 加密 TOTP、恢复码摘要和认证 flow 实体，默认查询不选出秘密密文。 |
| [`src/modules/security/two-factor.service.ts`](../src/modules/security/two-factor.service.ts) | 持久化因子、flow、尝试次数和恢复码消费；由认证宿主协调 actor 锁与安全版本更新。 |

### 06 业务模块 / settings

| 文件 | 职责与使用边界 |
| --- | --- |
| [`src/modules/settings/README.md`](../src/modules/settings/README.md) | 模块使用与边界说明：Go 系统设置；阅读本目录实现前先看此文件，历史描述仍需对照真实源码。 |
| [`src/modules/settings/public-content.ts`](../src/modules/settings/public-content.ts) | 公开内容 ETag、缓存匹配及能力侧栏投影，保留 Go 内容缓存协议且不包含秘密设置。 |
| [`src/modules/settings/settings.controller.ts`](../src/modules/settings/settings.controller.ts) | Root 站点选项读写入口，响应禁止缓存，不返回秘密设置明文。 |
| [`src/modules/settings/settings.defaults.ts`](../src/modules/settings/settings.defaults.ts) | 固定 Go 基线下已接入设置的默认值与布尔集合；未迁移宿主不能靠开关宣称启用。 |
| [`src/modules/settings/settings.module.ts`](../src/modules/settings/settings.module.ts) | 装配站点设置和公开内容，单向依赖认证，避免反向引入 Models/Relay。 |
| [`src/modules/settings/settings.service.ts`](../src/modules/settings/settings.service.ts) | 持久配置白名单、版本摘要与公开能力投影；读写经加密设置层和并发保护。 |
| [`src/modules/settings/settings.validation.ts`](../src/modules/settings/settings.validation.ts) | 校验普通/秘密设置、状态区间和配置形状，对尚未接线能力的启用明确拒绝。 |

### 06 业务模块 / status

| 文件 | 职责与使用边界 |
| --- | --- |
| [`src/modules/status/status.controller.ts`](../src/modules/status/status.controller.ts) | 集中定义公开状态/内容入口及 StatusModule，同时用 UnsupportedController 对预览未实现接口明确报错。 |

### 06 业务模块 / task-runtime

| 文件 | 职责与使用边界 |
| --- | --- |
| [`src/modules/task-runtime/README.md`](../src/modules/task-runtime/README.md) | 模块使用与边界说明：持久任务宿主；阅读本目录实现前先看此文件，历史描述仍需对照真实源码。 |
| [`src/modules/task-runtime/task-artifacts.controller.ts`](../src/modules/task-runtime/task-artifacts.controller.ts) | 任务产物列表/下载 HTTP 入口，分别执行会话授权和严格 capability 校验，不暴露供应商签名 URL。 |
| [`src/modules/task-runtime/task-artifacts.service.ts`](../src/modules/task-runtime/task-artifacts.service.ts) | 构造网关内产物投影、下载 capability 与受控取回，下载时重验原所有者状态。 |
| [`src/modules/task-runtime/task-history.service.ts`](../src/modules/task-runtime/task-history.service.ts) | 只读历史任务筛选和白名单展示；导入历史绝不会触发调度、扣费或上游请求。 |
| [`src/modules/task-runtime/task-http.service.ts`](../src/modules/task-runtime/task-http.service.ts) | 任务专用受控 HTTP，记录是否可能已发送，以区分明确失败和结果未知，避免重复收费提交。 |
| [`src/modules/task-runtime/task-jobs.entity.ts`](../src/modules/task-runtime/task-jobs.entity.ts) | 新执行任务的持久 job/租约实体；与原 Go 只读历史分开，并保护账务关联。 |
| [`src/modules/task-runtime/task-jobs.service.ts`](../src/modules/task-runtime/task-jobs.service.ts) | 真实支持任务的提交/状态迁移/租约领取/轮询与完成协调，固定执行快照并调用统一账务。 |
| [`src/modules/task-runtime/task-runtime.controller.ts`](../src/modules/task-runtime/task-runtime.controller.ts) | 通用及已接入原生任务路由，使用模型 API Key 鉴权；管理 Bearer 不能绕过模型/组/额度。 |
| [`src/modules/task-runtime/task-runtime.module.ts`](../src/modules/task-runtime/task-runtime.module.ts) | 持久任务宿主装配，结合插件、受控 HTTP、产物和账务；只注册真正支持的有界任务能力。 |
| [`src/modules/task-runtime/task-runtime.types.ts`](../src/modules/task-runtime/task-runtime.types.ts) | 任务身份、固定 payload、claim、渠道和观察响应合同；内部身份不得由 HTTP body 直接构造。 |
| [`src/modules/task-runtime/task-worker.service.ts`](../src/modules/task-runtime/task-worker.service.ts) | 显式开启的后台消费循环，采用 PostgreSQL 租约/fencing；退出时等待有界在途提交并保留未知状态。 |

### 06 业务模块 / tasks

| 文件 | 职责与使用边界 |
| --- | --- |
| [`src/modules/tasks/README.md`](../src/modules/tasks/README.md) | 解释旧 tasks 装配壳与真实 task-runtime 的区别，不把空模块当作消费者已实现。 |
| [`src/modules/tasks/tasks-api.module.ts`](../src/modules/tasks/tasks-api.module.ts) | 早期 HTTP 任务装配壳，目前只引入空 TasksModule；真实任务路由由 TaskRuntimeModule 提供。 |
| [`src/modules/tasks/tasks-worker.module.ts`](../src/modules/tasks/tasks-worker.module.ts) | 早期 Worker 任务装配壳，目前只引入空 TasksModule；实际消费器是 task-runtime/task-worker.service.ts。 |
| [`src/modules/tasks/tasks.module.ts`](../src/modules/tasks/tasks.module.ts) | 早期共享任务边界的空 Nest 模块，目前没有 providers；实际状态机和任务业务在 task-runtime。 |

### 06 业务模块 / usage

| 文件 | 职责与使用边界 |
| --- | --- |
| [`src/modules/usage/README.md`](../src/modules/usage/README.md) | 模块使用与边界说明：Usage 模块；阅读本目录实现前先看此文件，历史描述仍需对照真实源码。 |
| [`src/modules/usage/usage-export.controller.ts`](../src/modules/usage/usage-export.controller.ts) | 受当前身份和互斥策略控制的 NDJSON 逐行导出，最终成功信封才表示导出完整。 |
| [`src/modules/usage/usage-export.types.ts`](../src/modules/usage/usage-export.types.ts) | 由服务器固定 actor/可见范围的导出选项和失败类型，不允许查询参数授予全站权限。 |
| [`src/modules/usage/usage.controller.ts`](../src/modules/usage/usage.controller.ts) | 管理端本人/全站用量、任务日志和仪表盘入口，服务端限制 query 可选择的 owner 范围。 |
| [`src/modules/usage/usage.module.ts`](../src/modules/usage/usage.module.ts) | 装配历史用量、统计和导出；不保存完整密钥或人物图片等业务原文。 |
| [`src/modules/usage/usage.service.ts`](../src/modules/usage/usage.service.ts) | 用量/任务历史筛选、统计和导出 cursor，保留请求时显示名快照并统一公开投影。 |

### 06 业务模块 / users

| 文件 | 职责与使用边界 |
| --- | --- |
| [`src/modules/users/README.md`](../src/modules/users/README.md) | 模块使用与边界说明：Go 用户管理 U1 / U2；阅读本目录实现前先看此文件，历史描述仍需对照真实源码。 |
| [`src/modules/users/user-admin.audit.ts`](../src/modules/users/user-admin.audit.ts) | 管理员用户操作的双审计适配，固定真实操作者与去敏事实，不保留整个 AuthContext 或 Bearer。 |
| [`src/modules/users/user-admin.input.ts`](../src/modules/users/user-admin.input.ts) | 管理员用户表单/查询的 Go 输入规则和业务错误，区分业务拒绝与真实鉴权/数据库错误。 |
| [`src/modules/users/user-manage.protocol.ts`](../src/modules/users/user-manage.protocol.ts) | 启停/升降角色等动作的纯协议、预期变化和回读校验；不让客户端自选任意角色字段。 |
| [`src/modules/users/users.controller.ts`](../src/modules/users/users.controller.ts) | 用户管理 HTTP 契约与白名单字段，额度和 ID 使用安全整数，不暴露用户内部行。 |
| [`src/modules/users/users.module.ts`](../src/modules/users/users.module.ts) | 装配用户管理，复用 Auth、权限锁和 Billing；账户清理由独立生命周期服务承担。 |
| [`src/modules/users/users.service.ts`](../src/modules/users/users.service.ts) | 用户列表、创建、修改、角色/启停/删除及安全操作编排；统一授权、proof、事务与资金边界。 |

### 06 业务模块 / wallet

| 文件 | 职责与使用边界 |
| --- | --- |
| [`src/modules/wallet/README.md`](../src/modules/wallet/README.md) | 模块使用与边界说明：钱包与兑换码；阅读本目录实现前先看此文件，历史描述仍需对照真实源码。 |
| [`src/modules/wallet/wallet.controller.ts`](../src/modules/wallet/wallet.controller.ts) | 钱包配置、历史与推广额度操作入口，保持 Go 订单金额/数量及分页形态。 |
| [`src/modules/wallet/wallet.module.ts`](../src/modules/wallet/wallet.module.ts) | 装配钱包与兑换管理，复用 Auth/Billing；不宣称已完成在线支付宿主。 |
| [`src/modules/wallet/wallet.policy.ts`](../src/modules/wallet/wallet.policy.ts) | 钱包相关的现有支付条款配置和搜索规则，不把历史订单查询当在线支付已实现。 |
| [`src/modules/wallet/wallet.service.ts`](../src/modules/wallet/wallet.service.ts) | 只读钱包配置/充值历史及推广码管理；真实加款、兑换和推广转入统一调用 Billing。 |

### 07 数据库 SQL 迁移

| 文件 | 职责与使用边界 |
| --- | --- |
| [`database/migrations/001-auth.sql`](../database/migrations/001-auth.sql) | 建立用户、会话、proof、限流和网关设置等基础表，为后续所有身份与业务事务提供结构。 |
| [`database/migrations/003-channels.sql`](../database/migrations/003-channels.sql) | 建立渠道表，保存上游密文与基础路由配置。 |
| [`database/migrations/004-api-keys.sql`](../database/migrations/004-api-keys.sql) | 建立模型调用 API Key 表，提供所有者、摘要、预算和有效状态存储。 |
| [`database/migrations/005-billing.sql`](../database/migrations/005-billing.sql) | 建立模型价格、请求账务流水和用量日志表，形成预留/结算的持久基础。 |
| [`database/migrations/006-identity-parity.sql`](../database/migrations/006-identity-parity.sql) | 扩充用户与 Key 的 Go 兼容字段和约束，支持原版身份/令牌投影。 |
| [`database/migrations/007-observability.sql`](../database/migrations/007-observability.sql) | 补充用量日志的性能观测字段，为延迟和成功率聚合提供来源。 |
| [`database/migrations/008-channel-parity.sql`](../database/migrations/008-channel-parity.sql) | 扩充渠道映射、分组和 Go 兼容配置字段，不代表每个配置宿主都已接线。 |
| [`database/migrations/009-go-snapshot.sql`](../database/migrations/009-go-snapshot.sql) | 建立导入收据、加密来源行、额度和性能历史存储，并补充日志来源标记。 |
| [`database/migrations/010-catalog.sql`](../database/migrations/010-catalog.sql) | 建立供应商、模型和预填组元数据表，区别于可调用渠道。 |
| [`database/migrations/011-security.sql`](../database/migrations/011-security.sql) | 扩充会话/proof 安全状态并建立安全事件审计表。 |
| [`database/migrations/012-access-tokens.sql`](../database/migrations/012-access-tokens.sql) | 建立 nap_ PAT 存储并补充 proof 相关字段，区分长期管理凭证与模型 API Key。 |
| [`database/migrations/013-two-factor.sql`](../database/migrations/013-two-factor.sql) | 建立加密 TOTP、恢复码和认证 flow 表，支持一次性消费与持久化次数约束。 |
| [`database/migrations/014-pricing.sql`](../database/migrations/014-pricing.sql) | 扩充价格和账务快照字段，保留报价依据而不按当前价格重算历史。 |
| [`database/migrations/016-channel-status.sql`](../database/migrations/016-channel-status.sql) | 补充渠道状态相关字段，支持启停及错误状态管理。 |
| [`database/migrations/017-plugins-tasks.sql`](../database/migrations/017-plugins-tasks.sql) | 建立插件版本和只读任务历史表；历史导入本身不创建可执行任务。 |
| [`database/migrations/018-plugin-jobs.sql`](../database/migrations/018-plugin-jobs.sql) | 建立真实持久 job/租约存储，与原 Go 历史任务分开。 |
| [`database/migrations/020-account-recovery.sql`](../database/migrations/020-account-recovery.sql) | 建立账户验证记录，用于注册/邮箱和密码恢复的一次性验证码。 |
| [`database/migrations/021-wallet-redemptions.sql`](../database/migrations/021-wallet-redemptions.sql) | 建立兑换码、充值历史与钱包流水，并补充对应日志结构。 |
| [`database/migrations/022-account-creation-credits.sql`](../database/migrations/022-account-creation-credits.sql) | 建立账户创建奖励收据并扩充钱包/日志字段；不向已有历史账户补发奖励。 |
| [`database/migrations/023-default-registration-token.sql`](../database/migrations/023-default-registration-token.sql) | 扩充创建收据，关联密码注册时真实发行的默认 Key。 |
| [`database/migrations/024-root-bootstrap.sql`](../database/migrations/024-root-bootstrap.sql) | 建立首次 setup 和 Root 授额单例收据，防止重复初始化发放。 |
| [`database/migrations/025-signed-wallet.sql`](../database/migrations/025-signed-wallet.sql) | 调整钱包有符号余额约束，建立手工额度调整 journal 并补充对应历史字段。 |
| [`database/migrations/026-github-oauth.sql`](../database/migrations/026-github-oauth.sql) | 建立 OAuth flow、永久身份 claim 并扩展用户绑定字段，支持 GitHub 并发仪式。 |
| [`database/migrations/027-authorization.sql`](../database/migrations/027-authorization.sql) | 建立细粒度权限规则表，供真实宿主按当前 actor 执行资源策略。 |
| [`database/migrations/028-audit-logs.sql`](../database/migrations/028-audit-logs.sql) | 建立固定 Go 兼容审计日志及导入收据，保留来源和公开字段边界。 |
| [`database/migrations/029-channel-source-forms.sql`](../database/migrations/029-channel-source-forms.sql) | 扩充渠道来源表单的加密记录，保留原敏感字段形态并支持变更判定。 |
| [`database/migrations/030-user-lifecycle.sql`](../database/migrations/030-user-lifecycle.sql) | 扩充用户/Key 的生命周期字段与约束，支持身份清理和不可认证金融父行保留。 |
| [`database/migrations/README.md`](../database/migrations/README.md) | 说明显式 SQL 迁移顺序、历史约束与数据库演进方式；编号空缺不意味着缺文件需要补号。 |

### 08 开发与盘点脚本

| 文件 | 职责与使用边界 |
| --- | --- |
| [`scripts/audit-go-dynamic-routes.mjs`](../scripts/audit-go-dynamic-routes.mjs) | 提取并核对插件/原生协议等 Go 动态注册路由，生成动态路由清单，不把声明误算成可执行接口。 |
| [`scripts/audit-go-router.mjs`](../scripts/audit-go-router.mjs) | 读取固定 Go 源码的静态路由注册，生成/核对方法、路径和中间件清单。 |
| [`scripts/audit-routes.mjs`](../scripts/audit-routes.mjs) | 对照前端调用与当前 Nest 路由，帮助发现接口缺口；匹配到路径不代表副作用已迁移。 |
| [`scripts/fixtures/go-runtime-inventory_test.go`](../scripts/fixtures/go-runtime-inventory_test.go) | 辅助采集 Go 运行时路由注册的测试源码；是兼容审计工具，不是 Nest 生产服务。 |
| [`scripts/migrate-go-snapshot.mjs`](../scripts/migrate-go-snapshot.mjs) | 受保护的离线快照导入/对比 CLI，调用 GoSnapshotImporter；运行前确认独立目标库和私有文件。 |
| [`scripts/smoke-isolated.mjs`](../scripts/smoke-isolated.mjs) | 为启动检查准备隔离环境/数据库 schema，再运行 smoke 子流程，避免污染业务数据。 |
| [`scripts/smoke.mjs`](../scripts/smoke.mjs) | 运行进程启动、健康、文档等最小烟测；不等同于真实厂商联调或全站前端验收。 |

### 09 测试 / e2e

| 文件 | 职责与使用边界 |
| --- | --- |
| [`test/e2e/README.md`](../test/e2e/README.md) | 端到端验收的预留说明；当前目录没有浏览器 E2E 测试脚本，不能宣称全站前端已自动验收。 |

### 09 测试 / fixtures

| 文件 | 职责与使用边界 |
| --- | --- |
| [`test/fixtures/README.md`](../test/fixtures/README.md) | 说明合成样本和去敏协议数据的组织要求，禁止把真实用户/密钥/图片作为测试 fixture 提交。 |
| [`test/fixtures/channel-permissions-go-golden_test.go.txt`](../test/fixtures/channel-permissions-go-golden_test.go.txt) | 保存生成 Go 对照样本的测试源码文本，供追溯 fixture 来源；.txt 不会被 Nest 或 Node 测试命令自动执行。 |
| [`test/fixtures/channel-source-form-go.json`](../test/fixtures/channel-source-form-go.json) | 合成 Go/前端对照样本：channel-source-form-go；用于字段、精确数字、错误及副作用协议回归，不含生产账号或真实业务快照。 |
| [`test/fixtures/go-admin-user-security-golden.json`](../test/fixtures/go-admin-user-security-golden.json) | 合成 Go/前端对照样本：go-admin-user-security-golden；用于字段、精确数字、错误及副作用协议回归，不含生产账号或真实业务快照。 |
| [`test/fixtures/go-admin-user-security-golden_test.go.txt`](../test/fixtures/go-admin-user-security-golden_test.go.txt) | 保存生成 Go 对照样本的测试源码文本，供追溯 fixture 来源；.txt 不会被 Nest 或 Node 测试命令自动执行。 |
| [`test/fixtures/go-admin-user-security-primitives.json`](../test/fixtures/go-admin-user-security-primitives.json) | 合成 Go/前端对照样本：go-admin-user-security-primitives；用于字段、精确数字、错误及副作用协议回归，不含生产账号或真实业务快照。 |
| [`test/fixtures/go-admin-user-security-primitives_test.go.txt`](../test/fixtures/go-admin-user-security-primitives_test.go.txt) | 保存生成 Go 对照样本的测试源码文本，供追溯 fixture 来源；.txt 不会被 Nest 或 Node 测试命令自动执行。 |
| [`test/fixtures/go-admin-user-security-stats-rounding.json`](../test/fixtures/go-admin-user-security-stats-rounding.json) | 合成 Go/前端对照样本：go-admin-user-security-stats-rounding；用于字段、精确数字、错误及副作用协议回归，不含生产账号或真实业务快照。 |
| [`test/fixtures/go-admin-user-security-stats-rounding_test.go.txt`](../test/fixtures/go-admin-user-security-stats-rounding_test.go.txt) | 保存生成 Go 对照样本的测试源码文本，供追溯 fixture 来源；.txt 不会被 Nest 或 Node 测试命令自动执行。 |
| [`test/fixtures/go-admin-user-setting.json`](../test/fixtures/go-admin-user-setting.json) | 合成 Go/前端对照样本：go-admin-user-setting；用于字段、精确数字、错误及副作用协议回归，不含生产账号或真实业务快照。 |
| [`test/fixtures/go-audit-codec-golden.json`](../test/fixtures/go-audit-codec-golden.json) | 合成 Go/前端对照样本：go-audit-codec-golden；用于字段、精确数字、错误及副作用协议回归，不含生产账号或真实业务快照。 |
| [`test/fixtures/go-audit-pagination-golden.json`](../test/fixtures/go-audit-pagination-golden.json) | 合成 Go/前端对照样本：go-audit-pagination-golden；用于字段、精确数字、错误及副作用协议回归，不含生产账号或真实业务快照。 |
| [`test/fixtures/go-channel-permissions-golden.json`](../test/fixtures/go-channel-permissions-golden.json) | 合成 Go/前端对照样本：go-channel-permissions-golden；用于字段、精确数字、错误及副作用协议回归，不含生产账号或真实业务快照。 |
| [`test/fixtures/go-ordinary-user-setting.json`](../test/fixtures/go-ordinary-user-setting.json) | 合成 Go/前端对照样本：go-ordinary-user-setting；用于字段、精确数字、错误及副作用协议回归，不含生产账号或真实业务快照。 |
| [`test/fixtures/go-user-delete-golden.json`](../test/fixtures/go-user-delete-golden.json) | 合成 Go/前端对照样本：go-user-delete-golden；用于字段、精确数字、错误及副作用协议回归，不含生产账号或真实业务快照。 |
| [`test/fixtures/go-user-manage-golden.json`](../test/fixtures/go-user-manage-golden.json) | 合成 Go/前端对照样本：go-user-manage-golden；用于字段、精确数字、错误及副作用协议回归，不含生产账号或真实业务快照。 |
| [`test/fixtures/pricing/frontend_simulation.json`](../test/fixtures/pricing/frontend_simulation.json) | 合成 Go/前端对照样本：frontend_simulation；用于字段、精确数字、错误及副作用协议回归，不含生产账号或真实业务快照。 |
| [`test/fixtures/user-delete-go-golden_test.go.txt`](../test/fixtures/user-delete-go-golden_test.go.txt) | 保存生成 Go 对照样本的测试源码文本，供追溯 fixture 来源；.txt 不会被 Nest 或 Node 测试命令自动执行。 |
| [`test/fixtures/user-manage-go-golden_test.go.txt`](../test/fixtures/user-manage-go-golden_test.go.txt) | 保存生成 Go 对照样本的测试源码文本，供追溯 fixture 来源；.txt 不会被 Nest 或 Node 测试命令自动执行。 |

### 09 测试 / integration

| 文件 | 职责与使用边界 |
| --- | --- |
| [`test/integration/README.md`](../test/integration/README.md) | 数据库/HTTP 集成测试使用说明，包括隔离 schema、测试数据与运行约束。 |
| [`test/integration/access-token-authorization-u2.test.mjs`](../test/integration/access-token-authorization-u2.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：PAT 作用域与长期管理凭证。测试标题片段：「PAT U2 grant lifecycle linearizes current policy and verifies persisted writes」；「current catalog grants delegated actions while full dictionary survives later revocation」。 |
| [`test/integration/access-tokens.test.mjs`](../test/integration/access-tokens.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：PAT 作用域与长期管理凭证。测试标题片段：「scoped access tokens bind grants proofs owners and request permissions」；「browser session reads truthful list and Go-compatible scope catalog」。 |
| [`test/integration/account-creation-credits.test.mjs`](../test/integration/account-creation-credits.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：账号创建与授额。测试标题片段：「account creation credits use Billing atomic receipts instead of chat reservations」；「base credit bypasses compliance and writes only a type4 wallet-linked system log」。 |
| [`test/integration/account-creation-http.test.mjs`](../test/integration/account-creation-http.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：账号创建与授额。测试标题片段：「password registration and administrator creation atomically use account creation Billing」；「password register grants base and independent invitation amounts and replay cannot mint again」。 |
| [`test/integration/account-creation-root.test.mjs`](../test/integration/account-creation-root.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：账号创建与授额。测试标题片段：「root assembly exposes supported account creation policy with registered financial entities」；「receipt and nullable system actor are in the production DataSource metadata」。 |
| [`test/integration/account-lifecycle-core.test.mjs`](../test/integration/account-lifecycle-core.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：账户生命周期。测试标题片段：「account lifecycle core preserves source deletion, credential shredding and financial parent invariants」；「030 appends private columns, retains default-Key FK, and enforces both live and shredded credential shapes」。 |
| [`test/integration/account-recovery.test.mjs`](../test/integration/account-recovery.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：注册和密码恢复。测试标题片段：「registration verification and password recovery preserve Go contracts and single-use security」；「missing provider fails real verification but reset remains non-enumerating」。 |
| [`test/integration/admin-role-priority.test.mjs`](../test/integration/admin-role-priority.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：管理员角色门顺序。测试标题片段：「implemented Admin routes enforce Go current-role floor before PAT static scope and keep own branches」；「browser and matching stale grants share the role error and cannot mutate access-use metadata」。 |
| [`test/integration/api-key-network-policy.test.mjs`](../test/integration/api-key-network-policy.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：模型 Key 策略。测试标题片段：「API key network and pinned model policies protect chat task admission and reads」；「IP allowlist create update preserve Go raw text including invalid entries」。 |
| [`test/integration/api-key-project-policy.test.mjs`](../test/integration/api-key-project-policy.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：模型 Key 策略。测试标题片段：「concrete-group project model policies use Go billing availability and current write authorization」；「policy-models filters current group price presence and repeated model_limit query」。 |
| [`test/integration/api-keys.test.mjs`](../test/integration/api-keys.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：模型 Key 管理。测试标题片段：「policy parser keeps omitted update status unspecified」；「API key management and relay authentication are isolated by owner and credential type」。 |
| [`test/integration/audit-app.test.mjs`](../test/integration/audit-app.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：审计读写与精确协议。测试标题片段：「production audit routes preserve Go role and resource errors, self privacy and exact JSON numbers」；「actual Swagger and route dispatcher expose audit handlers and enforce Auth before malformed query」。 |
| [`test/integration/audit-reader.test.mjs`](../test/integration/audit-reader.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：审计读写与精确协议。测试标题片段：「audit reader exposes its standalone host module」；「audit reader enforces live authorization and source event visibility over actual HTTP and PG」。 |
| [`test/integration/audit-storage.test.mjs`](../test/integration/audit-storage.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：审计读写与精确协议。测试标题片段：「independent audit storage preserves source JSON numbers and retained provenance without user cascades」；「production metadata registers separate audit and immutable source receipt with no owner relation」。 |
| [`test/integration/audit-writer.test.mjs`](../test/integration/audit-writer.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：审计读写与精确协议。测试标题片段：「audit storage module writes real retained Go events after commit without an Auth dependency」；「operation uses frozen actor fields, record-time owner name and independent sequence with no private provenance」。 |
| [`test/integration/auth-actor-expiry.test.mjs`](../test/integration/auth-actor-expiry.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：认证及当前 actor 权限。测试标题片段：「security actor rechecks real credential expiry after advisory and unchanged tuple waits」；「pg_advisory_xact_lock_shared」。 |
| [`test/integration/auth-audit-producers.test.mjs`](../test/integration/auth-audit-producers.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：认证及当前 actor 权限。测试标题片段：「Auth, factor, OAuth and PAT producers write real GoAudit only at their owning completion points」；「successful password login stores source method, full other UA, bounded top UA and no secret」。 |
| [`test/integration/auth-permissions-u2.test.mjs`](../test/integration/auth-permissions-u2.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：认证及当前 actor 权限。测试标题片段：「Auth U2 projects live safe capabilities and keeps proof role boundaries」；「login/self/refresh read the current full matrix without exposing policy or remarks」。 |
| [`test/integration/auth-role-priority.test.mjs`](../test/integration/auth-role-priority.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：认证及当前 actor 权限。测试标题片段：「role middleware wins before missing PAT static scope for current downgraded users」；「Admin missing route grant is a scope denial」。 |
| [`test/integration/auth-self-privacy.test.mjs`](../test/integration/auth-self-privacy.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：认证及当前 actor 权限。测试标题片段：「administrator-only notes remain private across password and GitHub self authentication responses」；「;」。 |
| [`test/integration/auth.test.mjs`](../test/integration/auth.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：认证及当前 actor 权限。测试标题片段：「frontend authentication contracts and security boundaries」；「;」。 |
| [`test/integration/authorization-core.test.mjs`](../test/integration/authorization-core.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：权限规则与事务锁。测试标题片段：「protected authorization core uses real locks and current same-pool policy」；「real shared and exclusive locks both return the full current matrix」。 |
| [`test/integration/authorization-storage.test.mjs`](../test/integration/authorization-storage.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：权限规则与事务锁。测试标题片段：「authorization module has no HTTP controllers」；「authorization storage keeps source overrides atomic and isolates mutation locks」。 |
| [`test/integration/authorization-write-atomicity.test.mjs`](../test/integration/authorization-write-atomicity.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：权限规则与事务锁。测试标题片段：「permission mutation plans survive all resource, Billing and session side effects before commit」；「partial update preserves untouched and unknown target p rules through the final plan」。 |
| [`test/integration/billing-pricing.test.mjs`](../test/integration/billing-pricing.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：额度预留/结算。测试标题片段：「billing freezes Go prices, free requests and complete metering facts」；「true FreeModel succeeds with zero wallet and an unlimited key and still records one real request」。 |
| [`test/integration/billing.test.mjs`](../test/integration/billing.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：额度预留/结算。测试标题片段：「concurrent reservations never overspend; settlement is idempotent and failures refund once」；「unknown or excessive usage preserves the reservation for reconciliation」。 |
| [`test/integration/catalog.test.mjs`](../test/integration/catalog.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：模型/供应商目录。测试标题片段：「catalog model/vendor/prefill CRUD and real-source metadata selection」；「provider reference without slash is a user route distinct from admin metadata with slash」。 |
| [`test/integration/channel-audit-producers.test.mjs`](../test/integration/channel-audit-producers.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：渠道配置、授权与原子写入。测试标题片段：「channel and existing plugin management audit keeps source actions, false envelopes and private fields separated」；「successful create/update use actual safe action facts and zero key/raw/credential copies」。 |
| [`test/integration/channel-authorization-locks.test.mjs`](../test/integration/channel-authorization-locks.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：渠道配置、授权与原子写入。测试标题片段：「channel management rechecks current credentials and policy in the same pool transaction」；「SELECT EXISTS(SELECT 1 FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid WHERE a.application_name=$2 AND l.locktype='advisory' AND l.objid=$1::oid AND NOT l.granted 」。 |
| [`test/integration/channel-authorization.test.mjs`](../test/integration/channel-authorization.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：渠道配置、授权与原子写入。测试标题片段：「existing channel routes consume current Go resource permissions rather than a Root-only controller gate」；「baseline Admin reads and operates, but member is denied」。 |
| [`test/integration/channel-bulk-readback.test.mjs`](../test/integration/channel-bulk-readback.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：渠道配置、授权与原子写入。测试标题片段：「bulk channel writes verify every selected row after all planned writes and trigger effects finish」；「${operation}: final collection readback catches a later trigger changing an earlier promised row」。 |
| [`test/integration/channel-operation-admission.test.mjs`](../test/integration/channel-operation-admission.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：渠道配置、授权与原子写入。测试标题片段：「channel diagnostics use committed bounded admission outside management locks」；「baseline operate performs actual bounded fetch/test without forwarding management credentials」。 |
| [`test/integration/channel-parity.test.mjs`](../test/integration/channel-parity.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：渠道配置、授权与原子写入。测试标题片段：「channel Go parity preserves imported config and implements console operations」；「preserves four imported types, non-default group and applied overrides」。 |
| [`test/integration/channel-source-form.test.mjs`](../test/integration/channel-source-form.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：渠道配置、授权与原子写入。测试标题片段：「029 is a nullable private additive migration」；「private channel forms remain atomic, recover no guessed legacy values, and stay outside existing GET projection」。 |
| [`test/integration/channel-write-integrity.test.mjs`](../test/integration/channel-write-integrity.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：渠道配置、授权与原子写入。测试标题片段：「channel configuration and private source baseline commit only after actual full readback」；「create suppression, value rewrite and private-column suppression all roll back the inserted row」。 |
| [`test/integration/channels.test.mjs`](../test/integration/channels.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：渠道管理。测试标题片段：「channels enforce root access, encrypted persistence and working upstream routing」；「channel endpoints reject anonymous and ordinary-user management」。 |
| [`test/integration/critical-rate-limit.test.mjs`](../test/integration/critical-rate-limit.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：跨进程敏感操作限流。测试标题片段：「Go configured fixed critical windows share CT and isolate UC scopes」；「default is twenty CT requests and returns a bounded Retry-After」。 |
| [`test/integration/default-registration-token.test.mjs`](../test/integration/default-registration-token.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：注册默认 Key。测试标题片段：「default registration token support and names match the fixed Go contract」；「only password registration issues one encrypted default token in the account transaction」。 |
| [`test/integration/email-binding.test.mjs`](../test/integration/email-binding.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：邮箱绑定仪式。测试标题片段：「email binding uses scoped proofs and actor-bound expiring dual-mailbox flows」；「proof context is normalized, exact, and wrong target cannot burn a usable proof」。 |
| [`test/integration/gateway.test.mjs`](../test/integration/gateway.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：HTTP 网关主链路。测试标题片段：「status advertises only implemented login and navigation capabilities」；「real management and relay lifecycle enforces ownership and settles exact usage」。 |
| [`test/integration/github-oauth-concurrency.test.mjs`](../test/integration/github-oauth-concurrency.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：GitHub 客户端与 OAuth。测试标题片段：「GitHub concurrent callbacks and immutable identity evidence cannot duplicate credits or outlive actor authorization」；「;」。 |
| [`test/integration/github-oauth-root.test.mjs`](../test/integration/github-oauth-root.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：GitHub 客户端与 OAuth。测试标题片段：「production GitHub assembly gates real settings and completes an existing identity without rewards」；「production metadata registers both non-cascading OAuth entities and provider transport」。 |
| [`test/integration/github-oauth-upgrade.test.mjs`](../test/integration/github-oauth-upgrade.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：GitHub 客户端与 OAuth。测试标题片段：「026 upgrade preserves all historical rows and only backfills unambiguous positive int64 identity claims」；「026 refuses duplicate nonempty historical affiliate codes and rolls back its schema changes」。 |
| [`test/integration/github-oauth.test.mjs`](../test/integration/github-oauth.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：GitHub 客户端与 OAuth。测试标题片段：「GitHub OAuth original frontend contract preserves state identity creation finance and session boundaries」；「;」。 |
| [`test/integration/go-audit-hydration.test.mjs`](../test/integration/go-audit-hydration.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：Go 审计快照还原。测试标题片段：「selective Go audit hydration authenticates archived rows and retains immutable source receipts without reimporting business data」；「wrong snapshot and different authenticated archive both fail before any target row or receipt appears」。 |
| [`test/integration/go-import.test.mjs`](../test/integration/go-import.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：Go 快照导入。测试标题片段：「Go snapshot imports into an empty independent schema without rebilling or exposing secrets」；「CLI decoder rejects the real decimal precision counterexample before any source rows can be written」。 |
| [`test/integration/go-snapshot-wallet.test.mjs`](../test/integration/go-snapshot-wallet.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：Go 数字/钱包快照解析。测试标题片段：「Go wallet history import preserves complete source fields without replaying credits」；「orphan historical rows make the target nonempty and cannot be overwritten」。 |
| [`test/integration/group-relay.test.mjs`](../test/integration/group-relay.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：分组策略与 Relay。测试标题片段：「Go group policy is enforced by catalogs, keys and relay with real performance collection」；「model selection and visible groups match Go permissions, including no root group bypass」。 |
| [`test/integration/identity-parity.test.mjs`](../test/integration/identity-parity.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：Go 身份字段兼容。测试标题片段：「Go identity parity preserves passwords keys settings and soft deletion」；「Argon2id source account logs in without resetting the hash」。 |
| [`test/integration/key-usage-root.test.mjs`](../test/integration/key-usage-root.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：Key 专用只读用量。测试标题片段：「production app exposes dedicated key usage and ordinary logs without compatibility fallback」；「actual root documentation contains precise readonly routes and API-key security」。 |
| [`test/integration/key-usage.test.mjs`](../test/integration/key-usage.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：Key 专用只读用量。测试标题片段：「Go read-only key usage and token logs preserve privacy, raw numbers, flags and auth boundaries」；「OpenAPI publishes exact readonly budget and ordinary log schemas with the correct API-key scheme」。 |
| [`test/integration/live-log-snapshots.test.mjs`](../test/integration/live-log-snapshots.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：请求时日志快照。测试标题片段：「live log identity is frozen before upstream work and survives settlement or task reconciliation」；「real key admission returns its nonsecret name and earlier admitted names beat later database rename」。 |
| [`test/integration/manual-log-assembly.test.mjs`](../test/integration/manual-log-assembly.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：人工调整展示日志装配。测试标题片段：「manual wallet production assembly preserves non-chat trace and privacy across log outlets」；「production journal and usage FK use real registered non-cascading financial entities」。 |
| [`test/integration/manual-quota.test.mjs`](../test/integration/manual-quota.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：人工额度 journal。测试标题片段：「manual quota uses signed Billing journal with Go role proof and post-commit log semantics」；「Go add subtract override including negative and unchanged always journal without changing usage or affiliate」。 |
| [`test/integration/new-account-preferences.test.mjs`](../test/integration/new-account-preferences.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：新建账户偏好。测试标题片段：「new password and GitHub accounts use Go ordinary preferences without backfilling existing users」；「;」。 |
| [`test/integration/oauth-affiliate.test.mjs`](../test/integration/oauth-affiliate.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：OAuth 仪式、元数据与邮件接线。测试标题片段：「OAuth accepted profile fields and shared registration affiliate allocation remain atomic」；「;」。 |
| [`test/integration/observability.test.mjs`](../test/integration/observability.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：性能与实例观测。测试标题片段：「performance and local system information match Go response and authorization semantics」；「missing routes red case is now authenticated and no-sample Go shape is exact」。 |
| [`test/integration/openai-tool-pricing.test.mjs`](../test/integration/openai-tool-pricing.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：OpenAI tools/schema/完成协议。测试标题片段：「OpenAI custom tool tariff policy fails closed before financial reservation and real HTTP dispatch」；「positive custom tariffs including unknown model prefixes block declared and undeclared tool outputs」。 |
| [`test/integration/plugin-binding-authorization.test.mjs`](../test/integration/plugin-binding-authorization.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：插件注册、授权、隔离与原子写入。测试标题片段：「binding consumers enforce current policy and keep Root source/config boundaries」；「bind defaults deny Admin, explicit grant reads only metadata and redacted instance config」。 |
| [`test/integration/plugin-jobs.test.mjs`](../test/integration/plugin-jobs.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：插件注册、授权、隔离与原子写入。测试标题片段：「durable plugin tasks preserve ownership finance idempotency leases and source pins」；「actual HTTP authentication decode submit poll status and owner isolation」。 |
| [`test/integration/plugin-write-integrity.test.mjs`](../test/integration/plugin-write-integrity.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：插件注册、授权、隔离与原子写入。测试标题片段：「existing plugin management requires real intended version and cascade storage before success」；「${operation} fails and rolls back the complete version set and success audit」。 |
| [`test/integration/plugin-writer-authorization.test.mjs`](../test/integration/plugin-writer-authorization.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：插件注册、授权、隔离与原子写入。测试标题片段：「Root plugin writers recheck the original credential after preparation and verify encrypted option storage」；「bounded compile preparation holds no global/policy/user locks; downgraded Root cannot commit it」。 |
| [`test/integration/plugins.test.mjs`](../test/integration/plugins.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：插件注册、授权、隔离与原子写入。测试标题片段：「plugin registry and task history enforce the Go management contract」；「all management routes require root while binding options allow administrator」。 |
| [`test/integration/pricing.test.mjs`](../test/integration/pricing.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：价格、表达式和预耗。测试标题片段：「model pricing HTTP, encrypted option writes, preview and CAS are real」；「empty model version and preview resolve defaults without persistence」。 |
| [`test/integration/registration-zero-rewards.test.mjs`](../test/integration/registration-zero-rewards.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：零奖励注册。测试标题片段：「zero registration rewards preserve referral association without changing inviter counters」；「${explicitZero ? 'explicit zero' : 'default zero'}, compliance ${compliance}, ${maximumCount ? 'maximum' : 'ordinary'} inviter count」。 |
| [`test/integration/relay-plugins.test.mjs`](../test/integration/relay-plugins.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：聊天编排、流式及插件。测试标题片段：「real Relay request plugins enforce ordered delivery and true financial outcomes」；「global request rejection happens before wallet reservation and network」。 |
| [`test/integration/request-processing.test.mjs`](../test/integration/request-processing.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：请求插件计划和安全变更。测试标题片段：「request processing instances and actual ordered dry runs」；「instance endpoints enforce root mutations and remove non-root config」。 |
| [`test/integration/root-bootstrap.test.mjs`](../test/integration/root-bootstrap.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：首次 Root 授额。测试标题片段：「first setup grants exactly 100M through isolated Billing receipt and encrypted Go modes」；「concurrent setup and repeated startup never duplicate root credit or receipts」。 |
| [`test/integration/root-setup-assembly.test.mjs`](../test/integration/root-setup-assembly.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：空库初始化装配。测试标题片段：「production root setup assembly preserves bootstrap accounting and stored modes」；「production metadata registers marker and immutable Root receipt relations」。 |
| [`test/integration/security-sessions.test.mjs`](../test/integration/security-sessions.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：本人会话管理。测试标题片段：「session management password rotation and deletion preserve security bindings」；「sessions list returns real owner rows and no credential fields」。 |
| [`test/integration/settings.test.mjs`](../test/integration/settings.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：站点设置和公开能力。测试标题片段：「system settings persist real Go options and enforce current authorization」；「root settings values are encrypted, credentials hidden, CAS prevents stale mutation」。 |
| [`test/integration/signed-wallet-import.test.mjs`](../test/integration/signed-wallet-import.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：有符号钱包。测试标题片段：「Go signed wallet import compares actual amounts without replaying credits or loosening counters」。 |
| [`test/integration/signed-wallet.test.mjs`](../test/integration/signed-wallet.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：有符号钱包。测试标题片段：「signed wallets preserve free admission, repayments, task reconciliation and all Key auth flavors」；「default Go zero-cost still needs positive wallet; actual FreeModel skips wallet for debt」。 |
| [`test/integration/task-billing.test.mjs`](../test/integration/task-billing.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：任务状态、产物和计费。测试标题片段：「task billing is atomic with job writes, idempotent and snapshot-metered」；「reservation and job insert commit or rollback on the same QueryRunner」。 |
| [`test/integration/two-factor.test.mjs`](../test/integration/two-factor.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：持久多因素仪式。测试标题片段：「Go TOTP enrollment recovery login challenge and factor policy」；「status is truthful and channel secrets never fall back to password without a factor」。 |
| [`test/integration/typeorm.test.mjs`](../test/integration/typeorm.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：唯一 DataSource 与 EntitySchema。测试标题片段：「DatabaseService owns a nonconnecting TypeORM DataSource with destructive schema automation disabled」；「TypeORM preserves migrated data, structured SQL results, row locks and transaction repositories」。 |
| [`test/integration/usage-export.test.mjs`](../test/integration/usage-export.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：用量历史与导出。测试标题片段：「usage exports stream real owner-bound records with terminal count and resource locks」；「\n」。 |
| [`test/integration/usage-history.test.mjs`](../test/integration/usage-history.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：用量历史与导出。测试标题片段：「historical dashboard and logs preserve Go snapshots without double counting」；「historical names, non-UUID request IDs, group and upstream filters remain queryable」。 |
| [`test/integration/user-admin-root.test.mjs`](../test/integration/user-admin-root.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：管理员用户管理。测试标题片段：「production administrator ordinary user workflow preserves source preferences, money and self privacy」；「actual root controller documents Admin workflow and rejects anonymous calls before fallback」。 |
| [`test/integration/user-admin-u1.test.mjs`](../test/integration/user-admin-u1.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：管理员用户管理。测试标题片段：「Go administrator ordinary user management U1」；「entry authentication remains 401/403 and Admin lists all roles including soft deleted rows」。 |
| [`test/integration/user-admin-u2.test.mjs`](../test/integration/user-admin-u2.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：管理员用户管理。测试标题片段：「Users U2 preserves Go administrator proof order, live matrix, finances and postcommit audit」；「all Admin entrypoints enforce current role before missing PAT scope or malformed user parameters」。 |
| [`test/integration/user-delete-identity-u4.test.mjs`](../test/integration/user-delete-identity-u4.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：身份删除及并发写入。测试标题片段：「U4 identity hosts release only hard identities and never recover old authority, receipts or credentials」；「;」。 |
| [`test/integration/user-delete-owner-writers.test.mjs`](../test/integration/user-delete-owner-writers.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：身份删除及并发写入。测试标题片段：「owner credential writers cannot publish from stale admission after deletion or auth-version change」；「;」。 |
| [`test/integration/user-delete-session-order.test.mjs`](../test/integration/user-delete-session-order.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：身份删除及并发写入。测试标题片段：「Auth session revocation and lifecycle share user-first order without a user-FK deadlock」。 |
| [`test/integration/user-delete-u4.test.mjs`](../test/integration/user-delete-u4.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：身份删除及并发写入。测试标题片段：「U4 HTTP hosts preserve delete source priorities, soft identity, hard credential shred and postcommit audit」；「;」。 |
| [`test/integration/user-lifecycle-dispatch.test.mjs`](../test/integration/user-lifecycle-dispatch.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：生命周期装配。测试标题片段：「task dispatch admission serializes deleted identity without losing in-flight financial settlement」；「expiration while awaiting owner lock cannot admit a new paid POST」。 |
| [`test/integration/user-lifecycle-entities.test.mjs`](../test/integration/user-lifecycle-entities.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：生命周期装配。测试标题片段：「lifecycle private schema remains hidden and financial credential tombstones retain real identity relations」；「production EntitySchema reflects private markers nullable shredded credentials and only partial username uniqueness」。 |
| [`test/integration/user-lifecycle-views.test.mjs`](../test/integration/user-lifecycle-views.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：生命周期装配。测试标题片段：「deleted account projections preserve financial snapshots and hide private tombstone lookups」；「admin log list and export hide shredded key markers while preserving soft and frozen names」。 |
| [`test/integration/user-manage-u3.test.mjs`](../test/integration/user-manage-u3.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：启停/角色管理协议。测试标题片段：「U3 four user actions preserve Go proofs, current authority and complete stored state」；「successful manage uses one trusted server request id for response and committed audit」。 |
| [`test/integration/user-security-u5-atomicity.test.mjs`](../test/integration/user-security-u5-atomicity.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：管理员安全重置及原子性。测试标题片段：「U5 security writes fail atomically on cross-table faults and locked stale actors」；「policy wait repeats current 」。 |
| [`test/integration/user-security-u5.test.mjs`](../test/integration/user-security-u5.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：管理员安全重置及原子性。测试标题片段：「U5 Admin security hosts obey Go priorities, current credentials and atomic final state」；「stats uses Admin floor and Go float64 ties-even without changing source numerator」。 |
| [`test/integration/users.test.mjs`](../test/integration/users.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：用户管理。测试标题片段：「root user management, quota atomicity, and account security」；「setup root and enforce authentication on list and create」。 |
| [`test/integration/wallet-redemptions.test.mjs`](../test/integration/wallet-redemptions.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：钱包/兑换。测试标题片段：「wallet and redemption console routes use real atomic credits and owner history」；「auth and source compliance gate are effective; no online provider is advertised」。 |
| [`test/integration/worker-startup.test.mjs`](../test/integration/worker-startup.test.mjs) | 隔离 PostgreSQL/HTTP 集成回归：独立 Worker 初始化与退出。测试标题片段：「standalone enabled worker stays alive and closes consumers gracefully」。 |

### 09 测试 / unit

| 文件 | 职责与使用边界 |
| --- | --- |
| [`test/unit/README.md`](../test/unit/README.md) | 单元测试职责和本地无外部付费调用的运行说明。 |
| [`test/unit/access-token-policy.test.mjs`](../test/unit/access-token-policy.test.mjs) | 纯逻辑/本地协议回归：PAT 作用域与长期管理凭证。测试标题片段：「PAT routes prefer literal rules and fail closed on undeclared actions」；「grants normalize without widening current role permissions」。 |
| [`test/unit/account-lifecycle-policy.test.mjs`](../test/unit/account-lifecycle-policy.test.mjs) | 纯逻辑/本地协议回归：账户生命周期。测试标题片段：「source deletion policy separates manage soft, strict scoped hard and self proof-only preflight」；「source missing manage keeps role0 preflight, purged targets are absent, and ID0 never selects first row」。 |
| [`test/unit/account-mail.test.mjs`](../test/unit/account-mail.test.mjs) | 纯逻辑/本地协议回归：真实邮件传输。测试标题片段：「missing SMTP configuration fails honestly and never includes message contents」；「SMTP transmits actual MIME body and never AUTHs or upgrades TLS unless configured」。 |
| [`test/unit/account-password.test.mjs`](../test/unit/account-password.test.mjs) | 纯逻辑/本地协议回归：口令派生兼容。测试标题片段：「Go PHC verifies original UTF8 and rejects altered whitespace without rewriting」；「PHC reader rejects unsupported costs versions malformed encodings and oversized inputs」。 |
| [`test/unit/account-preferences.test.mjs`](../test/unit/account-preferences.test.mjs) | 纯逻辑/本地协议回归：新账户偏好。测试标题片段：「administrator defaults equal the exact stored Go role10 golden」；「ordinary defaults retain their exact original output and have no admin block」。 |
| [`test/unit/admin-user-security.protocol.test.mjs`](../test/unit/admin-user-security.protocol.test.mjs) | 纯逻辑/本地协议回归：管理员安全操作协议。测试标题片段：「U5 exports the agreed pure protocol surface」；「Atoi IDs preserve signs and operation-specific nonpositive behavior without numeric coercion」。 |
| [`test/unit/api-error-permission.test.mjs`](../test/unit/api-error-permission.test.mjs) | 纯逻辑/本地协议回归：安全错误投影。测试标题片段：「dedicated management resource denial has exact Go 403 envelope without an invented code」；「same text on another exception does not trigger type-specific compatibility or drop Auth codes」。 |
| [`test/unit/api-key-network-policy.test.mjs`](../test/unit/api-key-network-policy.test.mjs) | 纯逻辑/本地协议回归：模型 Key 策略。测试标题片段：「IP policy normalizes Go newline space comma and Unicode whitespace semantics」；「IP policy matches Go IPv4 IPv6 CIDR mapped addresses and fail-closed invalid lists」。 |
| [`test/unit/api-key-project-policy.test.mjs`](../test/unit/api-key-project-policy.test.mjs) | 纯逻辑/本地协议回归：模型 Key 策略。测试标题片段：「Go model billing availability preserves explicit zero self-use aliases and expression existence」；「project model limits honor source modifiers legacy names and preserve actual effort model IDs」。 |
| [`test/unit/audit-json-differential.test.mjs`](../test/unit/audit-json-differential.test.mjs) | 纯逻辑/本地协议回归：审计读写与精确协议。测试标题片段：「Go production AuditOther codec differential preserves typed state and RawMessage values」；「${vector.name}/${golden.view}」。 |
| [`test/unit/audit-protocol.test.mjs`](../test/unit/audit-protocol.test.mjs) | 纯逻辑/本地协议回归：审计读写与精确协议。测试标题片段：「audit query follows source aliases bounds first-value and strict time/filter validation」；「audit typed metadata preserves raw numbers while projections remove only source privileged structures」。 |
| [`test/unit/audit-reader.test.mjs`](../test/unit/audit-reader.test.mjs) | 纯逻辑/本地协议回归：审计读写与精确协议。测试标题片段：「audit reader exports single-statement query and page projection contracts」；「query is parameterized with fixed public columns and no current-owner join」。 |
| [`test/unit/audit-writer.test.mjs`](../test/unit/audit-writer.test.mjs) | 纯逻辑/本地协议回归：审计读写与精确协议。测试标题片段：「writer freezes safe facts before I/O, keeps actor role and separates admission name from storage lookup」；「login keeps provided name and full metadata UA but top-level UA truncates exactly 512 Unicode code points」。 |
| [`test/unit/auth-audit.test.mjs`](../test/unit/auth-audit.test.mjs) | 纯逻辑/本地协议回归：认证及当前 actor 权限。测试标题片段：「security facts freeze admission actor/request and preserve PAT SHA only in op params」；「source success params drive audit_info and managed events freeze administrator identity」。 |
| [`test/unit/auth-permissions-u2.test.mjs`](../test/unit/auth-permissions-u2.test.mjs) | 纯逻辑/本地协议回归：认证及当前 actor 权限。测试标题片段：「async self projection observes each policy snapshot and preserves the synchronous whitelist」；「PAT dynamic resource catalog uses current matrix and keeps source order and errors」。 |
| [`test/unit/auth-recovery-policy.test.mjs`](../test/unit/auth-recovery-policy.test.mjs) | 纯逻辑/本地协议回归：认证及当前 actor 权限。测试标题片段：「profile serializes safe affiliate balances without exposing credentials」；「password login disabled setting rejects before credential lookup」。 |
| [`test/unit/authorization-core.test.mjs`](../test/unit/authorization-core.test.mjs) | 纯逻辑/本地协议回归：权限规则与事务锁。测试标题片段：「source role fastpaths ignore malformed rules for root and members」；「service root and member capabilities work with unavailable policy storage」。 |
| [`test/unit/channel-input.test.mjs`](../test/unit/channel-input.test.mjs) | 纯逻辑/本地协议回归：渠道配置、授权与原子写入。测试标题片段：「active unimplemented thinking conversion is rejected instead of saved as effective」；「source disabled settings and Go parameter deletes preserve ciphertext and metadata」。 |
| [`test/unit/channel-management-audit.test.mjs`](../test/unit/channel-management-audit.test.mjs) | 纯逻辑/本地协议回归：渠道配置、授权与原子写入。测试标题片段：「management audit freezes admission actor and records safe source facts without adding DTO fields」；「source generic fallback keeps HTTP200 business false and original thrown error identity without copying it」。 |
| [`test/unit/channel-operation-admission.test.mjs`](../test/unit/channel-operation-admission.test.mjs) | 纯逻辑/本地协议回归：渠道配置、授权与原子写入。测试标题片段：「exports server-only once admissions and configuration fingerprinting」；「diagnostic private capability is once only, detached from caller mutation and cannot be forged with JSON」。 |
| [`test/unit/channel-ops-policy.test.mjs`](../test/unit/channel-ops-policy.test.mjs) | 纯逻辑/本地协议回归：渠道配置、授权与原子写入。测试标题片段：「ops reads the actual global disable gate and source query intersection without inventing relay retries」。 |
| [`test/unit/channel-permission-policy.test.mjs`](../test/unit/channel-permission-policy.test.mjs) | 纯逻辑/本地协议回归：渠道配置、授权与原子写入。测试标题片段：「exports source-presence classifier and task-only binding permission helpers」；「raw source equality is exact and own presence cannot be discarded by disabled option cleanup」。 |
| [`test/unit/channel-priority.test.mjs`](../test/unit/channel-priority.test.mjs) | 纯逻辑/本地协议回归：渠道配置、授权与原子写入。测试标题片段：「exports the Go-compatible priority planner」；「undo preserves null and rejects stale previous values」。 |
| [`test/unit/channel-request-bindings.test.mjs`](../test/unit/channel-request-bindings.test.mjs) | 纯逻辑/本地协议回归：渠道配置、授权与原子写入。测试标题片段：「channel settings admit validated request instance bindings without permitting other plugin capabilities」。 |
| [`test/unit/channel-selection.test.mjs`](../test/unit/channel-selection.test.mjs) | 纯逻辑/本地协议回归：渠道配置、授权与原子写入。测试标题片段：「exports Go weighted channel selection」；「selects only the highest priority tier and uses Go weight plus ten」。 |
| [`test/unit/channel-source-form.test.mjs`](../test/unit/channel-source-form.test.mjs) | 纯逻辑/本地协议回归：渠道配置、授权与原子写入。测试标题片段：「exports the frozen seven-field channel source form core」；「capture preserves own presence and pointer null, scalar null decodes as empty, excluding secrets」。 |
| [`test/unit/channel-write-integrity.test.mjs`](../test/unit/channel-write-integrity.test.mjs) | 纯逻辑/本地协议回归：渠道配置、授权与原子写入。测试标题片段：「nullable channel integer columns require an actual integer number or PG integer string without coercing null empty or booleans」。 |
| [`test/unit/chat-input.test.mjs`](../test/unit/chat-input.test.mjs) | 纯逻辑/本地协议回归：聊天输入校验。测试标题片段：「text chat has an explicit output budget and rejects unsupported billable modalities」。 |
| [`test/unit/delegated-permission-policy.test.mjs`](../test/unit/delegated-permission-policy.test.mjs) | 纯逻辑/本地协议回归：委派资源权限。测试标题片段：「catalog and roles preserve the source seven actions and return independent data」；「deny precedence and legacy rules never fall through to permissive admin defaults」。 |
| [`test/unit/gemini-usage.test.mjs`](../test/unit/gemini-usage.test.mjs) | 纯逻辑/本地协议回归：Gemini 原生文本/usage 转换。测试标题片段：「native Gemini late content without new usage cannot reuse early billable totals」；「native Gemini explicit invalid latest usage clears an earlier valid candidate」。 |
| [`test/unit/github-client.test.mjs`](../test/unit/github-client.test.mjs) | 纯逻辑/本地协议回归：GitHub 客户端与 OAuth。测试标题片段：「GitHub client executes the original fixed OAuth protocol and preserves positive int64 identity exactly」；「GitHub client rejects invalid provider evidence and limits response bodies without leaking credentials」。 |
| [`test/unit/go-security-errors.test.mjs`](../test/unit/go-security-errors.test.mjs) | 纯逻辑/本地协议回归：Go 安全错误兼容。测试标题片段：「management auth and step-up errors preserve Go public codes and translation keys」；「anonymous native and invalid PAT credentials share source dashboard unauthorized envelope」。 |
| [`test/unit/go-snapshot-json.test.mjs`](../test/unit/go-snapshot-json.test.mjs) | 纯逻辑/本地协议回归：Go 数字/钱包快照解析。测试标题片段：「private source decoder preserves legacy business number contracts and exact ordinary audit numeric lexemes」；「source boundary rejects audit numbers before a rounded value can obtain a matching but corrupted import receipt」。 |
| [`test/unit/group-policy.test.mjs`](../test/unit/group-policy.test.mjs) | 纯逻辑/本地协议回归：分组策略与 Relay。测试标题片段：「Go usable groups include public groups and own group without a root bypass」；「special plus/minus groups, group overrides and Go own-group readdition are applied」。 |
| [`test/unit/import-cli.test.mjs`](../test/unit/import-cli.test.mjs) | 纯逻辑/本地协议回归：离线导入 CLI。测试标题片段：「import CLI never echoes malformed private JSON, connection strings or unsafe files」。 |
| [`test/unit/key-usage.test.mjs`](../test/unit/key-usage.test.mjs) | 纯逻辑/本地协议回归：Key 专用只读用量。测试标题片段：「token log ordinary metadata follows Go raw-map visibility without scalar or numeric corruption」；「readonly key syntax preserves Go raw forms and classifies legacy suffix versus exact Bearer」。 |
| [`test/unit/model-reference-scope.test.mjs`](../test/unit/model-reference-scope.test.mjs) | 纯逻辑/本地协议回归：参考模型可见范围。测试标题片段：「Go model reference path and metadata collection keep their distinct PAT permissions」；「model scope exception leaves other trailing aliases and literal route priority unchanged」。 |
| [`test/unit/oauth-mail-wiring.test.mjs`](../test/unit/oauth-mail-wiring.test.mjs) | 纯逻辑/本地协议回归：OAuth 仪式、元数据与邮件接线。测试标题片段：「OAuth MFA notifications and password recovery share exactly one account mail provider」。 |
| [`test/unit/oauth-metadata.test.mjs`](../test/unit/oauth-metadata.test.mjs) | 纯逻辑/本地协议回归：OAuth 仪式、元数据与邮件接线。测试标题片段：「OAuth entities preserve nullable anonymous ownership exact text subjects and no destructive cascades」。 |
| [`test/unit/oauth-swagger.test.mjs`](../test/unit/oauth-swagger.test.mjs) | 纯逻辑/本地协议回归：OAuth 仪式、元数据与邮件接线。测试标题片段：「GitHub Swagger names its real callback shapes and preserves anonymous login security」。 |
| [`test/unit/openai-chat-input.test.mjs`](../test/unit/openai-chat-input.test.mjs) | 纯逻辑/本地协议回归：OpenAI tools/schema/完成协议。测试标题片段：「OpenAI tool loop preserves SDK messages and structured schemas in an independent budgeted body」；「legacy functions and function results remain wire compatible and nullable assistant content is preserved」。 |
| [`test/unit/openai-chat-schema.test.mjs`](../test/unit/openai-chat-schema.test.mjs) | 纯逻辑/本地协议回归：OpenAI tools/schema/完成协议。测试标题片段：「SDK and Playground schema documents tool loop, legacy functions and structured formats without advertising tool execution」。 |
| [`test/unit/openai-completion-protocol.test.mjs`](../test/unit/openai-completion-protocol.test.mjs) | 纯逻辑/本地协议回归：OpenAI tools/schema/完成协议。测试标题片段：「actual Relay does not settle a tool stream with DONE and usage but without a choice terminal」；「actual Relay rejects malformed nonstream tool shape without reporting successful usage」。 |
| [`test/unit/openai-schema-numbers.test.mjs`](../test/unit/openai-schema-numbers.test.mjs) | 纯逻辑/本地协议回归：OpenAI tools/schema/完成协议。测试标题片段：「raw schema numeric comparison rejects precision loss but allows equal decimal exponent spellings and negative zero」；「raw schema property key order must not silently change or collapse duplicate keys」。 |
| [`test/unit/openai-tool-pricing.test.mjs`](../test/unit/openai-tool-pricing.test.mjs) | 纯逻辑/本地协议回归：OpenAI tools/schema/完成协议。测试标题片段：「custom function billing guard rejects any positive override including model prefixes and undeclared result names」；「builtin seed names and three reserved names are not custom function tariffs, while malformed maps fail closed」。 |
| [`test/unit/openai-tools-relay.test.mjs`](../test/unit/openai-tools-relay.test.mjs) | 纯逻辑/本地协议回归：OpenAI tools/schema/完成协议。测试标题片段：「normal local HTTP supports tools and a second-round tool result without mutating admission facts or leaking host headers」；「fragmented real HTTP SSE preserves interleaved tool IDs and UTF8 arguments for SDK assembly and charges final raw usage」。 |
| [`test/unit/plugin-binding-projection.test.mjs`](../test/unit/plugin-binding-projection.test.mjs) | 纯逻辑/本地协议回归：插件注册、授权、隔离与原子写入。测试标题片段：「Go typed instance projection drops unknown outer fields while only Root receives private config」。 |
| [`test/unit/plugin-capacity.test.mjs`](../test/unit/plugin-capacity.test.mjs) | 纯逻辑/本地协议回归：插件注册、授权、隔离与原子写入。测试标题片段：「one-shot watchdog rejection retains capacity until actual child close before a reply session starts」；「synchronous one-shot spawn failure returns its slot exactly once」。 |
| [`test/unit/plugin-isolation.test.mjs`](../test/unit/plugin-isolation.test.mjs) | 纯逻辑/本地协议回归：插件注册、授权、隔离与原子写入。测试标题片段：「original Go builtins execute filter redaction and reasoning in QuickJS」；「isolated plugins cannot access Node environment files or imports」。 |
| [`test/unit/plugin-registry.test.mjs`](../test/unit/plugin-registry.test.mjs) | 纯逻辑/本地协议回归：插件注册、授权、隔离与原子写入。测试标题片段：「disabled override binding and execution use the enabled factory metadata and source」。 |
| [`test/unit/plugin-session.test.mjs`](../test/unit/plugin-session.test.mjs) | 纯逻辑/本地协议回归：插件注册、授权、隔离与原子写入。测试标题片段：「reply IPC reuses its child while creating fresh isolated contexts for every call」；「reply IPC bounds each CPU heap and output and recovers in a new context」。 |
| [`test/unit/plugin-write-integrity.test.mjs`](../test/unit/plugin-write-integrity.test.mjs) | 纯逻辑/本地协议回归：插件注册、授权、隔离与原子写入。测试标题片段：「plugin planned rows reject suppression, mutated source or nullable/invalid integer coercion」。 |
| [`test/unit/pricing-admission.test.mjs`](../test/unit/pricing-admission.test.mjs) | 纯逻辑/本地协议回归：价格、表达式和预耗。测试标题片段：「Go free admission preserves the actual pre-consume switch and final billing mode」。 |
| [`test/unit/pricing-expression.test.mjs`](../test/unit/pricing-expression.test.mjs) | 纯逻辑/本地协议回归：价格、表达式和预耗。测试标题片段：「Go shared expression fixture: ${fixture.name}」。 |
| [`test/unit/pricing.test.mjs`](../test/unit/pricing.test.mjs) | 纯逻辑/本地协议回归：价格、表达式和预耗。测试标题片段：「pricing engine exists and uses exact decimals and Go half-up rounding」；「fixed zero is free, per-call price and group override preserve decimals」。 |
| [`test/unit/provider-parity.test.mjs`](../test/unit/provider-parity.test.mjs) | 纯逻辑/本地协议回归：上游文本调用。测试标题片段：「Gemini native request translates system/assistant roles, parameters, authentication and usage」；「Gemini native SSE translates chunks, real usage and terminal completion」。 |
| [`test/unit/provider-prepared.test.mjs`](../test/unit/provider-prepared.test.mjs) | 纯逻辑/本地协议回归：上游文本调用。测试标题片段：「prepared completion sends exactly the priced body without reapplying channel context」；「prepared Gemini preserves native text patches and applies native parameter overrides last」。 |
| [`test/unit/provider.test.mjs`](../test/unit/provider.test.mjs) | 纯逻辑/本地协议回归：上游文本调用。测试标题片段：「exports the provider adapter API」；「validates exact host allowlist and rejects unsafe URL components」。 |
| [`test/unit/recovery-policy.test.mjs`](../test/unit/recovery-policy.test.mjs) | 纯逻辑/本地协议回归：注册/恢复策略。测试标题片段：「email normalization shares domain and alias policy with Go defaults」；「registration policy honors real switches and rejects unsupported side effects」。 |
| [`test/unit/relay-billing-origin.test.mjs`](../test/unit/relay-billing-origin.test.mjs) | 纯逻辑/本地协议回归：聊天编排、流式及插件。测试标题片段：「actual Relay pricing preserves incoming model across channel mapping and native conversion」；「Go billing body preserves omitted defaults and explicit raw group without weakening wire budgets」。 |
| [`test/unit/relay-lifecycle.test.mjs`](../test/unit/relay-lifecycle.test.mjs) | 纯逻辑/本地协议回归：聊天编排、流式及插件。测试标题片段：「disconnect during reservation refunds without dispatching upstream」；「close」。 |
| [`test/unit/relay-plugins.test.mjs`](../test/unit/relay-plugins.test.mjs) | 纯逻辑/本地协议回归：聊天编排、流式及插件。测试标题片段：「configured original request filter prevents reservation and dispatch」；「local upstream timeout never triggers channel auto ban」。 |
| [`test/unit/relay-stream-plugins.test.mjs`](../test/unit/relay-stream-plugins.test.mjs) | 纯逻辑/本地协议回归：聊天编排、流式及插件。测试标题片段：「SSE reply hold masks across frames while emitting safe prefixes before EOF」；「\n\n」。 |
| [`test/unit/relay-test-fixture.mjs`](../test/unit/relay-test-fixture.mjs) | Relay 单元测试共用的合成渠道、账务、Provider 与流式样本；不是生产 mock 服务，也不计入 test:unit 的 *.test.mjs 入口。 |
| [`test/unit/reply-session.test.mjs`](../test/unit/reply-session.test.mjs) | 纯逻辑/本地协议回归：回复会话与安全释放。测试标题片段：「real redaction holds split email and releases only masked text at final」；「real reply filter releases safe prefixes but stops a keyword split across calls」。 |
| [`test/unit/reply-transport.test.mjs`](../test/unit/reply-transport.test.mjs) | 纯逻辑/本地协议回归：回复会话与安全释放。测试标题片段：「actual Relay reuses one bounded child across hundreds of reply hooks and waits for cleanup」；「client cancellation during reply hook kills child without leaking its slot or refunding known usage」。 |
| [`test/unit/request-config.test.mjs`](../test/unit/request-config.test.mjs) | 纯逻辑/本地协议回归：请求插件计划和安全变更。测试标题片段：「builtin config defaults and keyword views are validated in the bounded interpreter」；「explicit same-value reasoning effect is reported in Go dry run result」。 |
| [`test/unit/request-effects.test.mjs`](../test/unit/request-effects.test.mjs) | 纯逻辑/本地协议回归：请求插件计划和安全变更。测试标题片段：「RFC6902 operations apply atomically without prototype or pricing mutation」；「stage and authentication header guards reject unsafe or partially valid effects」。 |
| [`test/unit/request-record.test.mjs`](../test/unit/request-record.test.mjs) | 纯逻辑/本地协议回归：请求插件计划和安全变更。测试标题片段：「request plugin log metadata contains bounded public records and administrator steps only」；「request plugin logging validates request identity and reports an absent usage log」。 |
| [`test/unit/runtime-plugin-source.test.mjs`](../test/unit/runtime-plugin-source.test.mjs) | 纯逻辑/本地协议回归：真实插件能力注入。测试标题片段：「runtime pricing bridge exposes effective executable task pins and disabled records only」。 |
| [`test/unit/settings-optional-auth.test.mjs`](../test/unit/settings-optional-auth.test.mjs) | 纯逻辑/本地协议回归：站点设置和公开能力。测试标题片段：「optional authentication preserves known expired PAT errors and permits unknown or ungranted tokens anonymously」。 |
| [`test/unit/settings.test.mjs`](../test/unit/settings.test.mjs) | 纯逻辑/本地协议回归：站点设置和公开能力。测试标题片段：「settings normalize scalar values and reject unsupported or invalid mutations」；「status code ranges match original Go normalization and reject invalid bounds」。 |
| [`test/unit/sse-reader.test.mjs`](../test/unit/sse-reader.test.mjs) | 纯逻辑/本地协议回归：SSE 分帧与 EOF。测试标题片段：「SSE reader preserves UTF8 and CRLF boundaries across arbitrary byte chunks」；「SSE frame limit applies to each UTF8 frame rather than the whole network chunk」。 |
| [`test/unit/task-artifacts.test.mjs`](../test/unit/task-artifacts.test.mjs) | 纯逻辑/本地协议回归：任务状态、产物和计费。测试标题片段：「pinned Seed3D artifacts expose a route bound capability and original ZIP type」；「legacy Suno dashboard preview exposes only Go clip fields without scheduling」。 |
| [`test/unit/task-option-flags.test.mjs`](../test/unit/task-option-flags.test.mjs) | 纯逻辑/本地协议回归：任务状态、产物和计费。测试标题片段：「task capability honors literal Go flags while request transforms remain independent」。 |
| [`test/unit/task-pricing.test.mjs`](../test/unit/task-pricing.test.mjs) | 纯逻辑/本地协议回归：任务状态、产物和计费。测试标题片段：「task fixed/free snapshot exists and uses Go truncation with trusted positive multipliers」；「task USD expression scales once and uses bounded actual facts」。 |
| [`test/unit/task-routes.test.mjs`](../test/unit/task-routes.test.mjs) | 纯逻辑/本地协议回归：任务状态、产物和计费。测试标题片段：「artifact GET HEAD and authenticated dashboard routes are actually registered」；「unknown submission exposes recovery identifiers before returning its error」。 |
| [`test/unit/task-runtime.test.mjs`](../test/unit/task-runtime.test.mjs) | 纯逻辑/本地协议回归：任务状态、产物和计费。测试标题片段：「task HTTP sends one request and hashes the complete bounded JSON response」；「task HTTP rejects redirects non JSON and unsafe request capabilities」。 |
| [`test/unit/totp.test.mjs`](../test/unit/totp.test.mjs) | 纯逻辑/本地协议回归：TOTP/恢复码。测试标题片段：「SHA1 TOTP agrees with RFC6238 vectors including leading zeros and large counters」；「TOTP and backup credentials use real randomness and Go normalization」。 |
| [`test/unit/trusted-proxies.test.mjs`](../test/unit/trusted-proxies.test.mjs) | 纯逻辑/本地协议回归：可信代理地址链。测试标题片段：「trusted proxy settings preserve Go private ranges, none and custom CIDR behavior」。 |
| [`test/unit/user-admin-input.test.mjs`](../test/unit/user-admin-input.test.mjs) | 纯逻辑/本地协议回归：管理员用户管理。测试标题片段：「Go ordinary user forms trim names normalize create role0 and preserve map update empty values」；「Go user form limits count code points and reject typed known-field failures without accepting client money」。 |
| [`test/unit/user-admin-permissions.test.mjs`](../test/unit/user-admin-permissions.test.mjs) | 纯逻辑/本地协议回归：管理员用户管理。测试标题片段：「management form snapshots distinguish nil, empty resources and Go null booleans」；「update passwords preserve source post-proof length validation while create stays bounded」。 |
| [`test/unit/user-manage-protocol.test.mjs`](../test/unit/user-manage-protocol.test.mjs) | 纯逻辑/本地协议回归：启停/角色管理协议。测试标题片段：「manage projection is the genuine production Go zero User, not the target profile」；「manage input freezes action and positive id, checks Go known types and ignores spoof fields」。 |
| [`test/unit/user-role-policy.test.mjs`](../test/unit/user-role-policy.test.mjs) | 纯逻辑/本地协议回归：角色层级策略。测试标题片段：「user role contracts separate admin reads target hierarchy and root hard deletion」；「profile and creation contracts preserve proof presence and strict creation hierarchy」。 |
| [`test/unit/wallet.test.mjs`](../test/unit/wallet.test.mjs) | 纯逻辑/本地协议回归：钱包/兑换。测试标题片段：「redemption draft matches Go unicode count quota and expiration boundaries」；「source topup LIKE keeps limited percent wildcards and escapes underscores and bangs」。 |

### 10 部署资料

| 文件 | 职责与使用边界 |
| --- | --- |
| [`deploy/Caddyfile.example`](../deploy/Caddyfile.example) | 反向代理/站点配置示例，供按实际域名设置 HTTPS 和后端转发；不是已经生效的服务器配置。 |
| [`deploy/README.md`](../deploy/README.md) | 部署步骤、环境要求、数据库与 Worker 运行边界，和本机开发方式的区别。 |
| [`deploy/compose.yaml`](../deploy/compose.yaml) | 本项目 API、独立 PostgreSQL 与可选 Worker 的服务编排；数据库不默认暴露宿主端口。 |

### 11 文档 / compatibility 兼容盘点

| 文件 | 职责与使用边界 |
| --- | --- |
| [`docs/compatibility/README.md`](../docs/compatibility/README.md) | 兼容审计资料入口，连接前端调用、Go 静态/动态/运行时路由和来源基线。 |
| [`docs/compatibility/api-coverage-baseline.md`](../docs/compatibility/api-coverage-baseline.md) | 接口覆盖基线与统计口径；路由数量仅用于盘点，不证明鉴权或资金副作用完整一致。 |
| [`docs/compatibility/audit-go-dynamic-routes.test.mjs`](../docs/compatibility/audit-go-dynamic-routes.test.mjs) | 契约测试：核对 Go 动态路由清单和提取规则，发现新增/缺失注册。 |
| [`docs/compatibility/audit-go-router.test.mjs`](../docs/compatibility/audit-go-router.test.mjs) | 契约测试：核对固定 Go 路由及中间件提取，保护静态盘点基线。 |
| [`docs/compatibility/audit-storage-and-source.md`](../docs/compatibility/audit-storage-and-source.md) | Go 审计日志存储、来源导入和私有字段边界的说明。 |
| [`docs/compatibility/baseline.md`](../docs/compatibility/baseline.md) | 固定 Go 源码 revision、本地差异与已部署版本的来源证据，防止比较对象漂移。 |
| [`docs/compatibility/channel-source-form.md`](../docs/compatibility/channel-source-form.md) | 渠道敏感字段来源形态、变更权限及加密投影的专题说明。 |
| [`docs/compatibility/dynamic-router.md`](../docs/compatibility/dynamic-router.md) | 动态任务/插件原生协议的路由与宿主支持边界，区分声明和实际可执行能力。 |
| [`docs/compatibility/frontend-routes.json`](../docs/compatibility/frontend-routes.json) | 机器可读的前端请求路径盘点，供缺口审计使用；不是 Nest 运行时路由配置。 |
| [`docs/compatibility/go-dynamic-route-inventory.json`](../docs/compatibility/go-dynamic-route-inventory.json) | 机器可读的 Go 动态路由注册清单，辅助审计工具和契约测试。 |
| [`docs/compatibility/go-router-routes.json`](../docs/compatibility/go-router-routes.json) | 机器可读的 Go 静态路由与中间件清单，来自固定源码基线。 |
| [`docs/compatibility/go-runtime-route-inventory.json`](../docs/compatibility/go-runtime-route-inventory.json) | Go 运行时路由盘点数据，用于交叉核对静态提取与动态注册。 |

### 11 文档 / releases 历史发布

| 文件 | 职责与使用边界 |
| --- | --- |
| [`docs/releases/2026-11-30-preview-19030e4.md`](../docs/releases/2026-11-30-preview-19030e4.md) | 固定提交的历史发布/预览记录：Root与Key生命周期预览发布19030e4；用于追溯验证与回退，不能单独证明当前线上已升级到该提交。 |
| [`docs/releases/2026-11-30-preview-1cf9a1f.md`](../docs/releases/2026-11-30-preview-1cf9a1f.md) | 固定提交的历史发布/预览记录：独立比较预览发布；用于追溯验证与回退，不能单独证明当前线上已升级到该提交。 |
| [`docs/releases/2026-11-30-preview-4971bf6.md`](../docs/releases/2026-11-30-preview-4971bf6.md) | 固定提交的历史发布/预览记录：注册奖励预览发布4971bf6；用于追溯验证与回退，不能单独证明当前线上已升级到该提交。 |
| [`docs/releases/2026-11-30-preview-5c1267b.md`](../docs/releases/2026-11-30-preview-5c1267b.md) | 固定提交的历史发布/预览记录：025有符号钱包独立预览发布；用于追溯验证与回退，不能单独证明当前线上已升级到该提交。 |
| [`docs/releases/2026-11-30-preview-ef99198.md`](../docs/releases/2026-11-30-preview-ef99198.md) | 固定提交的历史发布/预览记录：可计费模型选择器预览发布ef99198；用于追溯验证与回退，不能单独证明当前线上已升级到该提交。 |
| [`docs/releases/2026-12-01-preview-2444206.md`](../docs/releases/2026-12-01-preview-2444206.md) | 固定提交的历史发布/预览记录：OpenAI工具与普通管理员用户管理预览发布；用于追溯验证与回退，不能单独证明当前线上已升级到该提交。 |
| [`docs/releases/2026-12-01-preview-2a400cb.md`](../docs/releases/2026-12-01-preview-2a400cb.md) | 固定提交的历史发布/预览记录：Key只读宿主独立预览发布；用于追溯验证与回退，不能单独证明当前线上已升级到该提交。 |
| [`docs/releases/2026-12-01-preview-5cf9056.md`](../docs/releases/2026-12-01-preview-5cf9056.md) | 固定提交的历史发布/预览记录：U2 委派权限、管理消费者与审计预览发布；用于追溯验证与回退，不能单独证明当前线上已升级到该提交。 |
| [`docs/releases/2026-12-01-preview-7ebbb38.md`](../docs/releases/2026-12-01-preview-7ebbb38.md) | 固定提交的历史发布/预览记录：U3 用户启停与角色变更预览发布；用于追溯验证与回退，不能单独证明当前线上已升级到该提交。 |
| [`docs/releases/2026-12-01-preview-86ccbef.md`](../docs/releases/2026-12-01-preview-86ccbef.md) | 固定提交的历史发布/预览记录：GitHub与锁等待到期修复预览发布；用于追溯验证与回退，不能单独证明当前线上已升级到该提交。 |
| [`docs/releases/2026-12-01-preview-aa31aaa.md`](../docs/releases/2026-12-01-preview-aa31aaa.md) | 固定提交的历史发布/预览记录：U4 账户删除与财务留存预览发布；用于追溯验证与回退，不能单独证明当前线上已升级到该提交。 |

### 11 文档 / superpowers / plans 历史计划

| 文件 | 职责与使用边界 |
| --- | --- |
| [`docs/superpowers/plans/2026-11-30-account-creation-credits.md`](../docs/superpowers/plans/2026-11-30-account-creation-credits.md) | 分阶段实施计划：Account creation financial slice；记录目标、步骤和验收条件，完成情况需结合当前源码与 docs/verification.md 核实。 |
| [`docs/superpowers/plans/2026-11-30-api-docs.md`](../docs/superpowers/plans/2026-11-30-api-docs.md) | 分阶段实施计划：API documentation Implementation Plan；记录目标、步骤和验收条件，完成情况需结合当前源码与 docs/verification.md 核实。 |
| [`docs/superpowers/plans/2026-11-30-api-key-auto-project-policy.md`](../docs/superpowers/plans/2026-11-30-api-key-auto-project-policy.md) | 分阶段实施计划：API Key Auto 分组与默认模型编辑后续计划；记录目标、步骤和验收条件，完成情况需结合当前源码与 docs/verification.md 核实。 |
| [`docs/superpowers/plans/2026-11-30-api-key-network-pin.md`](../docs/superpowers/plans/2026-11-30-api-key-network-pin.md) | 分阶段实施计划：API Key 网络限制与模型锁定实施计划；记录目标、步骤和验收条件，完成情况需结合当前源码与 docs/verification.md 核实。 |
| [`docs/superpowers/plans/2026-11-30-auth-recovery-mail.md`](../docs/superpowers/plans/2026-11-30-auth-recovery-mail.md) | 分阶段实施计划：Go 邮件与账号恢复 Implementation Plan；记录目标、步骤和验收条件，完成情况需结合当前源码与 docs/verification.md 核实。 |
| [`docs/superpowers/plans/2026-11-30-billing-request-origin.md`](../docs/superpowers/plans/2026-11-30-billing-request-origin.md) | 分阶段实施计划：Go billing request origin correction；记录目标、步骤和验收条件，完成情况需结合当前源码与 docs/verification.md 核实。 |
| [`docs/superpowers/plans/2026-11-30-default-registration-token.md`](../docs/superpowers/plans/2026-11-30-default-registration-token.md) | 分阶段实施计划：Password registration default token；记录目标、步骤和验收条件，完成情况需结合当前源码与 docs/verification.md 核实。 |
| [`docs/superpowers/plans/2026-11-30-github-oauth.md`](../docs/superpowers/plans/2026-11-30-github-oauth.md) | 分阶段实施计划：GitHub OAuth 首片实施计划（Root 已批准实施，提交仍 hold）；记录目标、步骤和验收条件，完成情况需结合当前源码与 docs/verification.md 核实。 |
| [`docs/superpowers/plans/2026-11-30-go-nest-full-parity.md`](../docs/superpowers/plans/2026-11-30-go-nest-full-parity.md) | 分阶段实施计划：Go New API → NestJS 全量迁移计划；记录目标、步骤和验收条件，完成情况需结合当前源码与 docs/verification.md 核实。 |
| [`docs/superpowers/plans/2026-11-30-go-router-inventory.md`](../docs/superpowers/plans/2026-11-30-go-router-inventory.md) | 分阶段实施计划：Go Router Inventory Implementation Plan；记录目标、步骤和验收条件，完成情况需结合当前源码与 docs/verification.md 核实。 |
| [`docs/superpowers/plans/2026-11-30-live-log-snapshots.md`](../docs/superpowers/plans/2026-11-30-live-log-snapshots.md) | 分阶段实施计划：Live Log Identity Snapshot Plan；记录目标、步骤和验收条件，完成情况需结合当前源码与 docs/verification.md 核实。 |
| [`docs/superpowers/plans/2026-11-30-log-export.md`](../docs/superpowers/plans/2026-11-30-log-export.md) | 分阶段实施计划：Go 日志导出；记录目标、步骤和验收条件，完成情况需结合当前源码与 docs/verification.md 核实。 |
| [`docs/superpowers/plans/2026-11-30-plugins-tasks.md`](../docs/superpowers/plans/2026-11-30-plugins-tasks.md) | 分阶段实施计划：Plugins and Tasks Implementation Plan；记录目标、步骤和验收条件，完成情况需结合当前源码与 docs/verification.md 核实。 |
| [`docs/superpowers/plans/2026-11-30-relay-request-plugins.md`](../docs/superpowers/plans/2026-11-30-relay-request-plugins.md) | 分阶段实施计划：Relay Request Plugins Implementation Plan；记录目标、步骤和验收条件，完成情况需结合当前源码与 docs/verification.md 核实。 |
| [`docs/superpowers/plans/2026-11-30-reply-plugin-ipc.md`](../docs/superpowers/plans/2026-11-30-reply-plugin-ipc.md) | 分阶段实施计划：Bounded reply plugin IPC implementation plan；记录目标、步骤和验收条件，完成情况需结合当前源码与 docs/verification.md 核实。 |
| [`docs/superpowers/plans/2026-11-30-root-bootstrap.md`](../docs/superpowers/plans/2026-11-30-root-bootstrap.md) | 分阶段实施计划：Go first-root bootstrap implementation plan；记录目标、步骤和验收条件，完成情况需结合当前源码与 docs/verification.md 核实。 |
| [`docs/superpowers/plans/2026-11-30-system-settings.md`](../docs/superpowers/plans/2026-11-30-system-settings.md) | 分阶段实施计划：通用设置与公开站点配置；记录目标、步骤和验收条件，完成情况需结合当前源码与 docs/verification.md 核实。 |
| [`docs/superpowers/plans/2026-11-30-typeorm.md`](../docs/superpowers/plans/2026-11-30-typeorm.md) | 分阶段实施计划：TypeORM Persistence Implementation Plan；记录目标、步骤和验收条件，完成情况需结合当前源码与 docs/verification.md 核实。 |
| [`docs/superpowers/plans/2026-11-30-user-administration-authorization.md`](../docs/superpowers/plans/2026-11-30-user-administration-authorization.md) | 分阶段实施计划：Go User Administration and Delegated Authorization Implementation Plan；记录目标、步骤和验收条件，完成情况需结合当前源码与 docs/verification.md 核实。 |
| [`docs/superpowers/plans/2026-11-30-wallet-history-import.md`](../docs/superpowers/plans/2026-11-30-wallet-history-import.md) | 分阶段实施计划：Wallet History Import Implementation Plan；记录目标、步骤和验收条件，完成情况需结合当前源码与 docs/verification.md 核实。 |
| [`docs/superpowers/plans/2026-11-30-wallet-redemptions.md`](../docs/superpowers/plans/2026-11-30-wallet-redemptions.md) | 分阶段实施计划：Wallet and Redemption Implementation Plan；记录目标、步骤和验收条件，完成情况需结合当前源码与 docs/verification.md 核实。 |
| [`docs/superpowers/plans/2026-12-01-admin-user-security-protocol.md`](../docs/superpowers/plans/2026-12-01-admin-user-security-protocol.md) | 分阶段实施计划：Admin User Security Pure Protocol Implementation Plan；记录目标、步骤和验收条件，完成情况需结合当前源码与 docs/verification.md 核实。 |
| [`docs/superpowers/plans/2026-12-01-administrator-account-preferences.md`](../docs/superpowers/plans/2026-12-01-administrator-account-preferences.md) | 分阶段实施计划：Admin10 默认偏好纯合同计划；记录目标、步骤和验收条件，完成情况需结合当前源码与 docs/verification.md 核实。 |
| [`docs/superpowers/plans/2026-12-01-audit-reader-u2.md`](../docs/superpowers/plans/2026-12-01-audit-reader-u2.md) | 分阶段实施计划：U2 AuditReader 实施计划；记录目标、步骤和验收条件，完成情况需结合当前源码与 docs/verification.md 核实。 |
| [`docs/superpowers/plans/2026-12-01-auth-u2-core.md`](../docs/superpowers/plans/2026-12-01-auth-u2-core.md) | 分阶段实施计划：U2 Auth/PAT/Proof Core；记录目标、步骤和验收条件，完成情况需结合当前源码与 docs/verification.md 核实。 |
| [`docs/superpowers/plans/2026-12-01-new-account-preferences.md`](../docs/superpowers/plans/2026-12-01-new-account-preferences.md) | 分阶段实施计划：New ordinary account preferences implementation plan；记录目标、步骤和验收条件，完成情况需结合当前源码与 docs/verification.md 核实。 |
| [`docs/superpowers/plans/2026-12-01-openai-tools-structured-output.md`](../docs/superpowers/plans/2026-12-01-openai-tools-structured-output.md) | 分阶段实施计划：OpenAI tools and structured output implementation plan；记录目标、步骤和验收条件，完成情况需结合当前源码与 docs/verification.md 核实。 |
| [`docs/superpowers/plans/2026-12-01-u2-resource-authorization.md`](../docs/superpowers/plans/2026-12-01-u2-resource-authorization.md) | 分阶段实施计划：U2 资源委派、PAT 与审计实施计划；记录目标、步骤和验收条件，完成情况需结合当前源码与 docs/verification.md 核实。 |
| [`docs/superpowers/plans/2026-12-01-user-account-lifecycle-core.md`](../docs/superpowers/plans/2026-12-01-user-account-lifecycle-core.md) | 分阶段实施计划：User Account Lifecycle Core Implementation Plan；记录目标、步骤和验收条件，完成情况需结合当前源码与 docs/verification.md 核实。 |
| [`docs/superpowers/plans/2026-12-01-user-delete-u4-host.md`](../docs/superpowers/plans/2026-12-01-user-delete-u4-host.md) | 分阶段实施计划：U4 身份删除宿主实施计划；记录目标、步骤和验收条件，完成情况需结合当前源码与 docs/verification.md 核实。 |
| [`docs/superpowers/plans/2026-12-01-user-manage-u3.md`](../docs/superpowers/plans/2026-12-01-user-manage-u3.md) | 分阶段实施计划：U3 用户状态与角色迁移；记录目标、步骤和验收条件，完成情况需结合当前源码与 docs/verification.md 核实。 |
| [`docs/superpowers/plans/2026-12-01-user-security-u5-host.md`](../docs/superpowers/plans/2026-12-01-user-security-u5-host.md) | 分阶段实施计划：U5 已实现管理安全宿主接线；记录目标、步骤和验收条件，完成情况需结合当前源码与 docs/verification.md 核实。 |
| [`docs/superpowers/plans/2026-12-01-users-u2.md`](../docs/superpowers/plans/2026-12-01-users-u2.md) | 分阶段实施计划：Users U2：Root Admin创建、矩阵与Admin密码重置；记录目标、步骤和验收条件，完成情况需结合当前源码与 docs/verification.md 核实。 |

### 11 文档 / superpowers / specs 设计

| 文件 | 职责与使用边界 |
| --- | --- |
| [`docs/superpowers/specs/2026-11-30-plugins-tasks-design.md`](../docs/superpowers/specs/2026-11-30-plugins-tasks-design.md) | 方案设计文档：Go 插件与任务兼容设计；描述插件/任务的职责、隔离与执行边界，不等同已实现清单。 |

### 11 文档 / 总览与专题

| 文件 | 职责与使用边界 |
| --- | --- |
| [`docs/api-docs.md`](../docs/api-docs.md) | Swagger/OpenAPI 使用和前后端接口调试指南，不将文档部署等同业务代码已经部署。 |
| [`docs/architecture.md`](../docs/architecture.md) | 模块职责与请求/后台任务架构说明，解释控制器、编排、厂商适配和账务如何协作。 |
| [`docs/auth-security.md`](../docs/auth-security.md) | 会话、PAT、敏感 proof 和认证安全约束的专题说明。 |
| [`docs/compatibility.md`](../docs/compatibility.md) | Nest 与固定 Go New API 的已迁移行为、兼容边界和未完成范围。 |
| [`docs/implementation-order.md`](../docs/implementation-order.md) | 按依赖和业务价值安排开发先后顺序的历史规划，实际完成状态以验证记录和当前代码为准。 |
| [`docs/project-organization.md`](../docs/project-organization.md) | 本项目组织说明书：完整受跟踪文件树、逐文件职责、调用链、修改入口和预留实现边界。 |
| [`docs/verification.md`](../docs/verification.md) | 固定源码树的类型、构建、单元/契约/PostgreSQL/启动验证结果及其局限。 |

## 按需求定位修改入口

| 需求或问题 | 首先阅读/修改 | 还需要一起检查 |
| --- | --- | --- |
| 新增 HTTP 接口 | 所属 `*.controller.ts`、`*.service.ts`、`*.module.ts` | app.module 装配、Swagger、当前角色/scope、输入校验和相关测试 |
| 新增模型厂商 | `providers/provider.service.ts`、`provider.options.ts`、对应适配器 | channels 输入/类型、目录引用、usage、定价/账务、SSE 终态和本地协议样本 |
| 调整渠道选路 | `channels/channel-selection.ts`、`channel-priority.ts`、`relay.service.ts` | 模型/分组权限、冻结价格、失败是否已发送；不要直接套重试循环 |
| 开发自动分组/跨组重试 | `api-keys/key-project-policy.ts`、`infrastructure/settings/group-policy.ts`、Models/Relay | 令牌保存、当前权限、可用目录、最终组价格、预留与未知结果处理；当前仍为待办 |
| 修改价格或收费逻辑 | `pricing/`、`billing/billing.service.ts` | 精确整数/十进制、预耗上界、快照、退款和任务事实；不要直接 UPDATE users.quota |
| 修改登录和敏感操作 | `auth/`、`security/` | PAT/浏览器来源、当前角色顺序、proof 范围、版本轮换、会话撤销和审计 |
| 增加 OAuth 厂商 | 当前 `oauth/` 的 GitHub 实现 | state/nonce、防重放、身份唯一、邮箱归属、创建奖励及外部联调；复制文件名不足以完成支持 |
| 修改用户删除 | `account-lifecycle/`、Auth/Users 的删除宿主 | 凭证集合、身份命名空间锁、金融父行保留、并发写者、当前 actor 重验 |
| 增加插件 hook | `plugins/runtime/`、`request-processing/` | QuickJS 隔离、资源预算、版本快照、effect 白名单和回复释放边界 |
| 增加异步生成任务 | `task-runtime/`、插件工厂、`task-pricing.*` | 一次性提交、超时不确定状态、租约/fencing、产物下载权限；不要把历史任务重新调度 |
| 调整站点配置 | `settings/`、`infrastructure/settings/go-options.ts` | 秘密字段不可回读、公开能力准确性、CAS/事务锁、真实执行宿主是否已存在 |
| 新增数据库字段 | 新的 `database/migrations/*.sql` 与所属实体 | 显式实体注册、SQL 查询/白名单、导入映射、旧数据默认值和迁移指纹 |
| 对比 Go/Nest 数据 | `scripts/migrate-go-snapshot.mjs`、`go-snapshot-importer.ts` | 独立目标库、来源指纹、ID/精确数字、只读历史、禁止公开真实快照 |
| 前端提示未实现 | `docs/compatibility/` 清单、`status.controller.ts`、对应真实 Controller | 查明目标行为、权限/字段/数据库副作用后实现；不能只把 501 改成 success |
| 排查历史/审计显示 | `usage/`、`audit-reader/`、`audit-storage/` | 请求时快照、Go 公开字段、普通用户可见性、精确数字和 NDJSON 完整性 |
| 修改部署 | Dockerfile、deploy/compose.yaml、deploy/README.md | API/Worker 同密钥同库、备份、回退、独立数据库；本次文档整理未更新线上服务 |

## 数据库结构与运行资料

**目录名称不是数据库表名。** 一个业务模块可能访问多张表，一张表也可能被不同只读模块查询。TypeORM 实体提供映射，`database/migrations/` 决定真实结构，服务中的同连接事务决定业务一致性。

| 数据领域 | 主要表/结构 | 主要负责人 |
| --- | --- | --- |
| 用户和浏览器认证 | users、auth_sessions、auth_proofs、auth_throttles、system_setup | Auth / Security / AccountLifecycle |
| 长期凭证和多因素 | user_access_tokens、two_fas、two_fa_backup_codes、auth_flows | Security |
| OAuth / 恢复 | oauth_flows、oauth_identity_claims、account_verifications | OAuth / Recovery |
| 模型调用 Key | api_keys | ApiKeys；账务消费经 Billing |
| 渠道和元数据 | channels、models、vendors、prefill_groups | Channels / Catalog |
| 设置与授权 | gateway_settings、authorization_policy_rules | Settings / Authorization |
| 请求资金与用量 | model_prices、billing_ledger、usage_logs | Pricing / Billing；Usage 只读展示 |
| 钱包与创建收据 | redemptions、top_ups、wallet_transactions、account_creation_receipts、root_bootstrap_receipts、manual_quota_adjustments | Redemptions 管凭证；Billing 管资金事实 |
| 插件与任务 | task_plugins、task_history、plugin_jobs | Plugins / TaskRuntime |
| 审计 | security_audit_events、audit_logs、go_audit_import_receipts | 对应安全宿主 / AuditStorage / AuditReader |
| 导入对照资料 | go_imports、go_source_rows、go_quota_data、go_perf_metrics | 离线导入器；禁止 HTTP 公开来源行 |

这些表名用于定位，并非逐字段数据字典；字段、约束和索引应阅读对应迁移。历史 SQL 编号存在空缺，这是现有序列，**不要给已发布迁移重编号或修改其内容指纹**。新结构使用新的迁移文件。

### 本机运行时会出现、但不在公开源码中的资料

| 路径/资料 | 如何产生 | 用途 |
| --- | --- | --- |
| `.env` | 从 .env.example 复制并填写 | 本机/服务端秘密配置，禁止提交；不要把主密钥换成随机新值后再读取旧密文 |
| `node_modules/` | npm ci | 安装依赖，不应手动维护其源码作为项目改动 |
| `dist/` | npm run build | 编译的 JS、source map 和复制的插件资源；运行 npm start/start:worker 使用它 |
| `work/` | 本机调查或验证 | 临时日志、审计过程和私人工作资料，不作为公共交付内容 |
| `coverage/` | 若运行覆盖率工具 | 覆盖率产物；当前 npm 命令不等于已自动生成覆盖率报告 |
| PostgreSQL 数据卷/数据目录 | 本机数据库或 Compose 启动 | 真正的业务数据；不在 Git 仓库，备份和迁移须按环境管理 |

### 三类凭证不要混淆

浏览器会话用于管理端交互；`nap_` PAT 是具有 scope 的长期管理凭证；用户发行的模型 API Key 用于 `/v1` 和已支持任务调用。它们不是三套数据库，也不能互相替代。管理员角色、静态 scope、当前资源权限和敏感 proof 是需要分别满足的条件。

## 建议的阅读顺序

1. 阅读 [README](../README.md) 的当前能力和待办，再看根目录 [AGENTS.md](../AGENTS.md)。
2. 看 `package.json` 的命令与依赖，接着看 `src/main.ts`、`src/app.module.ts`，建立“运行什么、装了什么”的认识。
3. 看 `common/` 和 `infrastructure/database/`，理解输入、秘密、唯一连接池与显式迁移。
4. 看 Auth → Security → Authorization，先分清身份、凭证来源和当前授权，再读具体管理接口。
5. 按 RelayController → RelayService → ChannelService → ProviderService → Pricing/Billing 读通一次聊天请求，再跟 SSE 和异常分支。
6. 看 Plugins/RequestProcessing，理解版本冻结、隔离执行和回复文本的安全释放。
7. 看 TaskRuntime 与 Worker，理解持久任务和导入历史之间的区别。
8. 看 Usage/Audit/Observability，最后阅读对应测试、兼容基线、部署与验证记录。

每读完一个流程，可以在 `test/unit/` 和 `test/integration/` 找同主题文件对照输入、结果与异常。修改后运行覆盖真实变化的验证；仅整理文档时检查文件覆盖、路径、链接和差异，不把旧运行日志说成刚运行的测试。
