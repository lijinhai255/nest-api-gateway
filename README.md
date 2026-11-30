# Nest API Gateway

NestJS 12 / TypeORM 1.1.3 / TypeScript ESM / Node.js 24 实现的 AI 网关兼容预览。以独立 New API 前端作为调用方，按固定 Go 源码基线迁移认证、渠道、令牌、模型目录、文本转发与账务，支持独立数据库对照。

在线接口文档：[Swagger UI](https://api-docs.allstack.me/docs) · [OpenAPI JSON](https://api-docs.allstack.me/docs-json)

独立前端仓库：[ai-gateway-console](https://github.com/lijinhai255/ai-gateway-console)。同一份管理端 `/api` 与模型 `/v1` 契约可用于后续 Python 后端；前端通过同源反向代理切换服务，不能只改一个 Axios baseURL。

## 当前能力与边界

| 模块 | 已实现 |
| --- | --- |
| 认证 | Argon2id/scrypt/兼容旧bcrypt，登录与轮换、会话撤销、作用域PAT、TOTP/恢复码、单次敏感操作proof与并发actor重验 |
| 用户 | root用户管理、偏好/语言/侧栏、密码变更与注销；Go软删除和认证版本兼容 |
| 渠道 | OpenAI、原生Gemini、智谱、火山文本适配，分组、优先级CAS预览/提交/撤销、批量/标签、模型映射与已支持参数覆盖 |
| 目录 | 模型/厂商/预填组CRUD、搜索、引用关系、元数据同步预览/选择应用；按可用组过滤 |
| API Key | 48字符Go凭证与Nest凭证、所有者隔离、期限/模型/分组与额度；IP/自动分组等策略尚待补齐 |
| 调用 | `/v1/models`、OpenAI纯文本普通/SSE聊天、前端Playground；真实取消、有效usage终态和测量 |
| 持久化 | TypeORM唯一DataSource、显式EntitySchema与QueryRunner事务；SQL内容校验迁移、禁止synchronize |
| 账务 | Go倍率/按次/表达式与缓存细分、不可变价格快照、零价请求；预留/结算/退款/未知保留，可信任务终态对账 |
| 插件 | 21份原版内置工厂真实编译，隔离QuickJS进程、版本/摘要/启停/市场校验；请求实例与真实dry-run。目录明确标识尚未注册的宿主能力 |
| 历史与观测 | Go历史日志/任务、原仪表盘聚合与性能桶，加新Nest真实样本；按角色/组投影、待对账预留与实际节点信息 |
| 文档 | 实际控制器生成的Swagger与OpenAPI；路由审计区分路径存在和业务验收 |

**全量迁移仍在进行，本分支尚不能替换Go全部业务。** 完整委派权限、注册/邮件恢复/OAuth/Passkey、钱包支付/订阅、其他厂商、多模态/Responses/Realtime、完整插件任务宿主及导出/清理等仍按[总计划](docs/superpowers/plans/2026-11-30-go-nest-full-parity.md)推进。不支持的分支明确失败，不将下载/编译过的插件冒充可执行厂商。当前独立Worker入口仍只初始化，不自动重发任何历史任务。

实际Go快照在独立对照库中保留2用户、5渠道、13令牌、356日志、13历史任务、39用量聚合和31性能桶；所有38张源表另加密存档。原Go库、旧Nest库均保留，导入不重扣款、不激活原会话。线上部署进度和验证范围见[迁移基线](docs/compatibility/baseline.md)。

数据库字段与接口契约见 [兼容范围](docs/compatibility.md)，安全边界见 [认证说明](docs/auth-security.md)，协作规范见 [AGENTS.md](AGENTS.md)。

## 启动与接口文档

需要 Node.js 24.11 或更新版本（已验 Node 24.21.0）；本机运行还需一个独立 PostgreSQL 数据库。Go、Nest 与未来 Python 各自使用独立数据库与迁移，复用同一前端 HTTP 契约，不共享用户/渠道/账务表。TypeORM 配置固定禁止 synchronize/dropSchema；已部署 SQL 迁移与数据按原内容指纹检查保留。实体、Repository 和事务边界见 [数据库说明](src/infrastructure/database/README.md)。

```bash
npm ci
cp .env.example .env
# 填写 DATABASE_URL、PUBLIC_ORIGIN 和 ENCRYPTION_KEY；不要提交真实配置。
# ENCRYPTION_KEY: openssl rand -hex 32
npm run build
npm start
```

本机文档：<http://127.0.0.1:3100/docs>。首次启动通过文档中的 `POST /api/setup` 设置 root，随后 `POST /api/user/login` 登录。

使用 Docker 同时启动 API 与独立 PostgreSQL：

```bash
# 先填写 .env 中 POSTGRES_PASSWORD、ENCRYPTION_KEY、PUBLIC_ORIGIN
# 只使用API文档时 PUBLIC_ORIGIN=http://127.0.0.1:3310
# 与本机独立前端联调时 PUBLIC_ORIGIN=http://127.0.0.1:5173
docker compose --env-file .env -f deploy/compose.yaml up -d --build
```

文档入口改为 <http://127.0.0.1:3310/docs>；对应前端配置 `VITE_REACT_APP_SERVER_URL=http://127.0.0.1:3310`。部署配置不会使用现有 Go 服务的数据库。详细步骤见 [部署说明](deploy/README.md) 与 [文档调试指南](docs/api-docs.md)。

## 费率与失败处理

500000额度单位等于1USD。已复制Go配置的库使用原ModelRatio、CompletionRatio、ModelPrice、GroupRatio、缓存与表达式设置；通过`/api/option/model_pricing`管理版本化价格。历史请求按自己的快照解释，配置变更不重算已结束账务。未知/缺少必要费率的导入模型拒绝调用，不使用演示价格收费。

仅未导入且未启用Go定价设置的旧预览库保留1单位/token演示费率与`PUT /api/gateway/prices/:model`扩展，以兼容早期调试数据。
调用前按 UTF-8 输入字节数加固定开销预留预算，输出默认限制1024 token，最多8192。收到完整成功响应及有效 usage 后，按真实 token 结算并退回多余预留。明确上游HTTP失败全额退回；超时、断流、缺失usage、超出预算或在途余额溢出保留预算，并写明原因。root 可在 `GET /api/gateway/ledger/pending` 查看，需按上游账单对账；当前没有自动对账/退款任务。进程崩溃遗留的 reserved 也保持可见。

上游域名必须进入 `CHANNEL_ALLOWED_HOSTS` 精确白名单。模型调用与渠道测试会产生真实上游请求；项目自动测试只使用本地协议样本，不证明真实付费厂商已验收。

## 验证

```bash
npm run typecheck
npm run build
npm run test:unit
# .env 必须指向明确授权的测试库；创建并清理随机 schema，不用于生产库。
npm run test:integration
npm run smoke # 自动创建并清理随机schema，不在public迁移或初始化账户
```

完整集成采用单进程并发度，避免在轻量测试数据库上同时开过多连接。见 [验证记录](docs/verification.md)。

## 目录

```text
nest-api-gateway/
├── src/
│   ├── main.ts                     # HTTP API 启动
│   ├── worker.ts                   # 后台任务启动
│   ├── app.module.ts               # API 模块装配
│   ├── worker.module.ts            # Worker 模块装配
│   ├── config/                     # 统一环境配置
│   ├── common/                     # 通用错误、请求上下文等
│   ├── infrastructure/
│   │   ├── database/               # TypeORM 实体、唯一连接池与事务
│   │   ├── queue/                  # Redis / BullMQ
│   │   └── storage/                # 输入图片与结果存储
│   └── modules/
│       ├── auth/                   # 管理端认证与权限
│       ├── users/                  # 用户
│       ├── api-keys/               # 网关调用凭证
│       ├── channels/               # 上游渠道与路由策略
│       ├── models/                 # 可见目录与分组
│       ├── catalog/                # 模型/厂商/预填组元数据
│       ├── security/               # PAT、会话、TOTP与proof
│       ├── pricing/                # Go定价/表达式/任务报价
│       ├── plugins/                # 内置工厂/隔离执行与版本管理
│       ├── request-processing/     # 请求插件实例与dry-run
│       ├── task-runtime/           # 历史任务；宿主执行按计划接入
│       ├── observability/          # 性能桶与真实运行信息
│       ├── relay/                  # 同步和流式请求编排
│       ├── providers/
│       │   ├── contracts/          # 厂商适配契约
│       │   ├── registry/           # 适配器注册与查找
│       │   └── adapters/
│       │       ├── openai/
│       │       ├── anthropic/
│       │       ├── gemini/
│       │       └── fashn/          # 模特换装任务
│       ├── tasks/                  # 任务状态、API 与 Worker
│       ├── billing/
│       │   └── ledger/             # 额度流水与幂等结算
│       ├── usage/                  # 用量日志与查询
│       └── health/                 # 存活检查
├── AGENTS.md                       # 项目与通用协作规范
├── scripts/smoke.mjs               # 启动、HTTP 与 Worker 冒烟验证
├── database/migrations/            # 数据库结构版本
├── test/
│   ├── unit/
│   ├── integration/
│   ├── e2e/
│   └── fixtures/
├── deploy/                         # 部署与容器配置位置
├── docs/
│   ├── architecture.md             # 模块依赖与数据流
│   └── implementation-order.md     # 后续实现顺序
├── .nvmrc                        # Node.js 24
├── .env.example
├── package.json
├── nest-cli.json
├── package-lock.json
└── tsconfig.json
```

## 代码组织

控制器处理 HTTP，业务服务编排授权和事务，DatabaseService 统一连接池与版本迁移，ProviderService 只负责受控上游协议。账务由 BillingService 统一修改。凭证只存散列或认证加密密文，不记录请求提示词及模型输出。

后续扩展见 [架构说明](docs/architecture.md) 和 [实现进度](docs/implementation-order.md)。

## 来源与许可证

本项目移植部分 Go New API 业务规则、表达式逻辑及内置插件，保留[LICENSE](LICENSE)、[NOTICE](NOTICE)与来源基线。公开部署必须同时提供对应发布版本的可获取源码；源码包不得包含环境文件、真实快照、凭证或本地工作目录。
