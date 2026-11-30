# Nest API Gateway

NestJS 12 / TypeORM 1.1.3 / TypeScript ESM / Node.js 24 实现的 AI 网关兼容预览。以独立 New API 前端作为调用方，提供可运行的认证、渠道、令牌、文本聊天和整数账务闭环。

在线接口文档：[Swagger UI](https://api-docs.allstack.me/docs) · [OpenAPI JSON](https://api-docs.allstack.me/docs-json)

独立前端仓库：[ai-gateway-console](https://github.com/lijinhai255/ai-gateway-console)。同一份管理端 `/api` 与模型 `/v1` 契约可用于后续 Python 后端；前端通过同源反向代理切换服务，不能只改一个 Axios baseURL。

## 当前能力与边界

| 模块 | 已实现 |
| --- | --- |
| 认证 | 首次空库 root 初始化、口令登录、短期随机 Bearer、HttpOnly 刷新 Cookie、轮换/注销、单次敏感操作 proof |
| 用户 | root 创建普通用户、分页搜索、资料/密码修改、会话撤销、并发安全额度调整、启停 |
| 渠道 | OpenAI 兼容渠道、AES-GCM 凭证加密、启停/优先级、模型映射、真实上游诊断、401/403 自动禁用 |
| API Key | 所有者隔离的签发/搜索/编辑/删除/查看、期限/模型限制、有限或无限令牌额度 |
| 调用 | `/v1/models`、普通与 SSE `/v1/chat/completions`、前端 `/pg/chat/completions` |
| 持久化 | TypeORM 唯一 DataSource、十表 EntitySchema、Repository/QueryBuilder 查询、QueryRunner 行锁事务；原 SQL 迁移兼容升级 |
| 账务 | PostgreSQL 行锁预留、价格快照、幂等结算/明确失败退额、未知费用保留待对账 |
| 查询 | 用户/root 用量日志、费用与吞吐、仪表盘时序和流向、待对账预留列表 |
| 文档 | 从实际控制器生成 `/docs` 和 `/docs-json`，53条路径、63个操作（当前版本） |

**这是一版可联调的基础闭环，尚未实现完整 New API 的所有功能。** 当前只支持 `default` 分组和 OpenAI 兼容的纯文本聊天；委派管理员、OAuth/MFA、钱包支付、订阅、插件、多密钥、工具调用、图片/音频/视频及 FASHN 换装任务未实现。不支持的操作明确返回501，前端按能力配置隐藏入口。Worker 当前只初始化并关闭容器，没有 Redis/BullMQ 消费者。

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

500000额度单位等于1USD。未配置模型默认输入/输出均为 **1额度单位/token的测试费率**，不代表厂商成本。root 使用 `PUT /api/gateway/prices/:model` 配置正式网关费率；输入/输出均为整数额度单位/token。

调用前按 UTF-8 输入字节数加固定开销预留预算，输出默认限制1024 token，最多8192。收到完整成功响应及有效 usage 后，按真实 token 结算并退回多余预留。明确上游HTTP失败全额退回；超时、断流、缺失usage、超出预算或在途余额溢出保留预算，并写明原因。root 可在 `GET /api/gateway/ledger/pending` 查看，需按上游账单对账；当前没有自动对账/退款任务。进程崩溃遗留的 reserved 也保持可见。

上游域名必须进入 `CHANNEL_ALLOWED_HOSTS` 精确白名单。模型调用与渠道测试会产生真实上游请求；项目自动测试只使用本地协议样本，不证明真实付费厂商已验收。

## 验证

```bash
npm run typecheck
npm run build
npm run test:unit
# .env 必须指向明确授权的测试库；创建并清理随机 schema，不用于生产库。
npm run test:integration
npm run smoke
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
│       ├── models/                 # 模型目录与别名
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
