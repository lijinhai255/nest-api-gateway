# Nest API Gateway

基于 **NestJS、TypeORM 和 PostgreSQL** 的自托管 AI 网关，按固定的 [New API](https://github.com/QuantumNous/new-api) 源码基线迁移常用管理与模型调用能力。

提供管理端认证、用户与渠道管理、API Key、OpenAI 兼容聊天与 SSE、额度账务、插件和持久任务。前后端分离，数据库独立，适合研究 NestJS 网关架构、进行二次开发或逐步替换已有后端。

**项目处于兼容预览阶段，尚未完整迁移 Go New API。** 已实现、尚未实现和未经真实外部服务验证的能力分别列出，不以接口存在代表业务完成。

[在线接口文档](https://api-docs.allstack.me/docs) · [OpenAPI JSON](https://api-docs.allstack.me/docs-json) · [项目组织说明书](docs/project-organization.md) · [兼容范围](docs/compatibility.md) · [验证记录](docs/verification.md) · [AGPL-3.0](LICENSE)

## 项目状态

截至 **2026-12-01**：

- 最近业务提交为 [`ca8fbcd`](https://github.com/lijinhai255/nest-api-gateway/commit/ca8fbcd036b44622ca66fcff3c4990a47a0d903a)，包括管理员 TOTP 重置、GitHub/邮箱解绑及对应权限、事务和错误响应。
- 同一固定源码树完成类型检查、构建、**501 项单元测试、16 项契约测试、880 项 PostgreSQL/HTTP 测试、5 项启动检查**，均无失败或跳过。
- 上述最新业务代码**尚未部署到在线预览**。在线预览仍为 `aa31aaa`，其接口和仓库主分支可能存在差异。
- 自动测试使用隔离数据库和本地协议样本；真实厂商、邮件、OAuth 和支付的外部联调单独记录，未据此宣称已完成。

本仓库仅包含后端。独立管理前端位于 [ai-gateway-console](https://github.com/lijinhai255/ai-gateway-console)，当前该前端仓库需访问权限；后端可以独立通过 Swagger 或兼容客户端使用。

## 已实现能力

| 模块 | 当前范围 |
| --- | --- |
| 认证与安全 | 用户名/口令登录、浏览器会话、PAT、TOTP/恢复码、单次敏感操作 proof；GitHub 登录/绑定/验证、邮件验证与密码恢复 |
| 用户与权限 | 用户列表/搜索/创建/资料修改、管理员权限矩阵、低级用户密码重置、启停与角色变更、本人及管理员删除、安全重置 |
| API Key | 所有者隔离、启停/期限/额度、模型限制、IP 白名单、具体组授权、默认模型锁定、专用只读用量与日志 |
| 渠道与目录 | 渠道分组、模型映射、优先级与权重、批量/标签操作、部分诊断；模型/厂商/预填组管理与元数据同步 |
| 文本模型调用 | `/v1/models`、`/v1/chat/completions`、普通 JSON/SSE、Playground；有界 tools/functions 与结构化输出 |
| 额度与账务 | 预留、结算、退款、未知结果待对账；Go 费率与价格快照、有符号钱包、管理员调整、兑换码与推广额度转入 |
| 插件与任务 | 21 份内置插件工厂、隔离 QuickJS 执行、请求/回复插件、dry-run；Seed3D 提交/轮询、PostgreSQL 租约与 fencing、独立 Worker |
| 历史与观测 | 用量/任务历史、仪表盘与性能统计、权限受控审计、NDJSON 导出 |
| 数据库 | TypeORM 单一 DataSource、显式 EntitySchema、同连接事务、有内容校验的 SQL 迁移、独立 Go 快照导入与核对工具 |
| 接口文档 | 由实际控制器生成 Swagger UI 与 OpenAPI JSON |

### 已接入的厂商文本适配

| Go 渠道类型 | 厂商 | 支持范围 |
| --- | --- | --- |
| `1` | OpenAI | 已实现聊天与 SSE；支持范围受当前请求校验和计费能力约束 |
| `24` | Google Gemini | 原生 `generateContent` / `streamGenerateContent`，转换为当前网关聊天响应 |
| `26` | 智谱 Zhipu | v4 文本请求、流式及最终 usage |
| `45` | 火山引擎 VolcEngine | 已支持的文本路径、模型映射及相关命名套餐前缀 |

这是上游文本适配范围，不代表这些厂商的图片、音频、全部模型或所有原生客户端协议都已实现。细节见 [Providers 模块](src/modules/providers/README.md)。

## 后续功能清单

已具备主体能力的模块继续补实际使用中的缺口；新增功能按下面优先级推进。

### 优先完成常用网关能力

- [ ] **自动分组完整接线**：令牌配置、可用模型目录、当前权限过滤、运行时有序选组和实际选中组计价保持一致。
- [ ] **跨组重试与渠道策略**：补齐重试预算、优先级层级、亲和及请求状态；与价格快照、预留和最终账务一同验收。
- [ ] **常用协议扩展**：Embedding、Rerank 等入口按实际需求分批实现，补齐对应鉴权、usage 与计费。
- [ ] **现有适配的剩余管理能力**：按厂商补齐余额、健康与诊断等尚未完成的操作。
- [ ] **目标前端页面验收**：令牌、渠道、模型、用量等主要操作与后端逐项对照，处理实际阻断问题。

### 按需求后置

- [ ] Passkey/WebAuthn、Discord、LinuxDO、Telegram、微信、OIDC 和自定义 OAuth，以及相关安全操作；Turnstile 等反滥用接入。
- [ ] 在线支付与订阅：订单、签名回调、幂等入账、权益发放/到期、升级/降级等。
- [ ] 图片、音频、Responses、Realtime，以及更多厂商适配与原生协议入口。
- [ ] 完整工具按次计费、任意 RawMessage 的无损透传、自定义模型黑名单 RE2 等高级策略。
- [ ] 其余插件执行宿主、绘图/生成任务协议及完整任务接口。
- [ ] 其余宿主的审计覆盖、日志保留/清理、排行榜、节点同步、监控和外部部署管理。
- [ ] 更多语言与非主线界面细节。

### 独立记录的最终验收

- [ ] 真实厂商、邮件、OAuth 和支付联调；需要对应服务配置与授权。
- [ ] 固定 Go 基线与 Nest 的完整接口、权限、字段和数据库副作用对照。
- [ ] 全站前端操作、重启持久化、运行维护与回退场景验收。

自动分组及真正的跨组请求重试当前仍明确拒绝，不能通过仅保存配置或套一层重试循环假装支持。未知计费结果保留待对账，不自动退款后重复发送。目录中预留的适配器说明文件也不代表已经有可执行能力。

详细历史和分阶段范围见 [迁移计划](docs/superpowers/plans/2026-11-30-go-nest-full-parity.md)；后续工作不影响现有 Go 服务继续独立运行。

## 快速开始

### 方式一 Docker Compose

需要 Docker Engine 和 Docker Compose 插件。此方式创建项目自己的 PostgreSQL，不连接现有 Go 数据库。

```bash
git clone https://github.com/lijinhai255/nest-api-gateway.git
cd nest-api-gateway
cp .env.example .env
```

编辑 `.env`，至少设置：

| 配置 | 用途 |
| --- | --- |
| `POSTGRES_PASSWORD` | Compose 数据库口令，可用 `openssl rand -hex 24` 生成 |
| `ENCRYPTION_KEY` | 64 位十六进制主密钥，可用 `openssl rand -hex 32` 生成 |
| `PUBLIC_ORIGIN` | 浏览器访问的精确 origin；仅体验本机 Swagger 时为 `http://127.0.0.1:3310` |
| `CHANNEL_ALLOWED_HOSTS` | 允许的上游精确主机名，默认示例为 `api.openai.com`；使用其他厂商时补充配置 |

```bash
docker compose --env-file .env -f deploy/compose.yaml up -d --build
```

打开：

- Swagger UI：<http://127.0.0.1:3310/docs>
- OpenAPI JSON：<http://127.0.0.1:3310/docs-json>
- 进程存活检查：<http://127.0.0.1:3310/health/live>

首次空库通过 `POST /api/setup` 创建管理员，再调用 `POST /api/user/login` 登录。**项目不内置默认账号或密码。** 接着配置渠道、模型费率和用户 API Key。

异步任务的后台消费者需显式启用：

```bash
docker compose --env-file .env -f deploy/compose.yaml --profile worker up -d --build
```

API 默认不运行后台循环。Worker 使用同一后端镜像、数据库和加密主密钥，处理当前已支持的任务；导入历史任务不会触发重新执行。

### 方式二 本地开发

需要 **Node.js ≥ 24.11.0**、npm 和独立 PostgreSQL；最近验证使用 Node.js 24.21.0 / PostgreSQL 17。邮件 TLS 单元测试另需本机 `openssl` 命令。

```bash
npm ci
cp .env.example .env
```

设置 `DATABASE_URL` 为本机可访问的独立数据库，填写 `ENCRYPTION_KEY` 和 `PUBLIC_ORIGIN`，然后：

```bash
npm run dev
```

本机默认监听 `127.0.0.1:3100`，文档地址为 <http://127.0.0.1:3100/docs>。Compose 内的 PostgreSQL 默认不发布宿主端口；使用宿主 Node 开发时应准备可访问的开发数据库。

编译后启动或运行独立 Worker：

```bash
npm run build
npm start

# 单独的终端；填写正确配置并显式启用后台消费者
TASK_WORKER_ENABLED=true npm run start:worker
```

更多配置见 [.env.example](.env.example)、[部署说明](deploy/README.md) 和 [数据库说明](src/infrastructure/database/README.md)。密钥与环境配置保存在服务端；`ENCRYPTION_KEY` 用于已保存密文的解密，迁移环境时应保留原值。

## 调用模型

模型接口使用用户创建的网关 **API Key**，管理端会话和 PAT 的用途不同。先在管理接口配置有效渠道、模型、费率和 Key，再用配置中的实际模型名调用：

```bash
export GATEWAY_API_KEY='sk-replace-with-your-gateway-key'

curl http://127.0.0.1:3310/v1/chat/completions \
  -H "Authorization: Bearer ${GATEWAY_API_KEY}" \
  -H 'Content-Type: application/json' \
  -d '{
    "model": "your-configured-model",
    "messages": [{"role": "user", "content": "你好"}],
    "max_tokens": 128,
    "stream": false
  }'
```

需要 SSE 时把 `stream` 设为 `true`，并为 `curl` 添加 `-N`。兼容客户端的 Base URL 为 `http://127.0.0.1:3310/v1`；宿主 Node 启动时改为端口 `3100`。

独立前端应通过同源代理连接 `/api`、`/v1`、`/pg` 和已支持的任务路径；仅修改 Axios 的一个地址不足以覆盖刷新、流式和原生任务路由。见 [接口调试指南](docs/api-docs.md)。

## 架构与目录

完整目录树和逐文件职责见 **[项目组织说明书](docs/project-organization.md)**，覆盖全部公开源码、SQL 迁移、测试、脚本、部署及文档，并附调用链和阅读顺序。

控制器负责 HTTP 契约；业务服务处理授权和事务；ProviderService 执行受控上游协议；**BillingService 是额度变更的统一入口**。持久任务采用 PostgreSQL 租约与 fencing，当前运行不要求 Redis/BullMQ。

```text
src/
  main.ts / app.module.ts           HTTP 入口与模块装配
  worker.ts / worker.module.ts      独立后台消费者
  common/                          错误、加密、输入校验与可信代理
  config/                          环境配置
  infrastructure/
    database/                      TypeORM、实体、SQL 事务与导入核对
    settings/                      加密设置与分组策略
  modules/
    auth/ security/ oauth/         认证、PAT、TOTP、GitHub 与 proof
    authorization/ users/          用户、角色与当前权限
    account-lifecycle/              身份清理、凭证销毁与金融父行保留
    api-keys/ key-usage/            模型凭证及专用只读用量
    channels/ providers/ relay/    渠道、上游适配与聊天编排
    models/ catalog/ pricing/      模型目录与计价
    billing/ wallet/ redemptions/  账务、钱包与兑换
    plugins/ request-processing/   插件管理、隔离执行与请求处理
    task-runtime/                  持久任务与受控产物
    usage/ observability/         日志、统计与导出
    audit-storage/ audit-reader/   审计写入、精确协议与权限受控读取
    recovery/ notifications/       注册恢复、邮箱与邮件传输
    status/ health/                能力发现与健康接口
database/migrations/               显式、按内容校验的 SQL 迁移
test/unit/ integration/            单元与隔离 PostgreSQL/HTTP 验证
docs/                             架构、兼容范围、计划和验证记录
deploy/                           Docker Compose 与代理说明
```

TypeORM 禁用 `synchronize` 和 `dropSchema`。启动时按版本与内容指纹检查迁移；历史价格、账务和导入数据不能因为升级而重新扣款或改写。

删除账户时，当前身份、认证材料与可用 Key 凭证按操作清理；私有、不可认证的金融父行保留以维护账务关系。此存储方式与 Go 物理删除有明确差异，见 [生命周期说明](src/modules/account-lifecycle/README.md)。

## 开发与验证

测试数据库需具备创建/删除临时 schema 的权限，并与业务库分开。自动测试使用合成身份和本地上游，不需要真实付费模型。

```bash
npm run typecheck
npm run build
npm run test:unit
npm run test:contracts

# .env 的 DATABASE_URL 指向专用测试库
npm run test:integration
npm run smoke
```

`npm test` 包含构建、单元、契约及数据库集成测试；启动检查通过 `npm run smoke` 单独执行。集成测试串行运行，每项使用随机隔离 schema 并清理。详细范围见 [验证记录](docs/verification.md)。

欢迎通过 Issue 或 Pull Request 提交修复。新增功能请明确支持范围，提供对应协议或数据库测试，并更新兼容说明；协作与注释约定见 [AGENTS.md](AGENTS.md)。真实密钥、环境文件、业务快照和生成结果不进入仓库。

## 文档导航

- [项目组织说明书：完整目录与逐文件职责](docs/project-organization.md)
- [模块架构](docs/architecture.md)
- [认证与安全](docs/auth-security.md)
- [Go 兼容范围](docs/compatibility.md)
- [来源基线与部署状态](docs/compatibility/baseline.md)
- [完整验证记录](docs/verification.md)
- [部署说明](deploy/README.md)
- [后续迁移清单](docs/superpowers/plans/2026-11-30-go-nest-full-parity.md)

## 许可证与来源

本项目采用 **GNU Affero General Public License v3.0（AGPL-3.0）**，完整条款见 [LICENSE](LICENSE)，上游与第三方声明见 [NOTICE](NOTICE)。

部分业务规则、表达式逻辑和内置插件移植自 [QuantumNous/new-api](https://github.com/QuantumNous/new-api)，保留原始许可证、版权与署名。NestJS 实现由本仓库独立维护，修改范围与兼容差异在文档中说明。

公开部署应提供与运行版本对应的源码，并保留适用的上游声明与署名；发布包中不包含真实环境配置或业务快照。运行镜像已包含 `LICENSE` 与 `NOTICE`。
