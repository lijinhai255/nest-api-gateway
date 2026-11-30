# Nest API Gateway

面向多厂商 AI 网关的 Nest.js 目录骨架。采用模块化单体，共享一份业务代码，提供 API 与 Worker 两个启动入口。

技术栈：NestJS 12、TypeScript、Node.js 24，使用 ESM（NodeNext）和 npm。

协作规范见 [AGENTS.md](./AGENTS.md)。模块边界见 [架构说明](./docs/architecture.md)。

## 当前交付

- 可编译的 Nest.js 基础应用与模块装配。
- API 存活接口：`GET /health/live`。
- 独立 Worker 入口：验证依赖容器初始化，待接入队列消费者后持续运行。
- 各业务目录的职责和依赖说明。

用户、API Key、厂商转发、计费和队列均为目录与模块预留；目前没有这些业务接口，也没有连接数据库、Redis 或真实厂商。健康接口只报告 API 进程存活。

## 启动

要求 Node.js 24 或更新版本。

```bash
npm ci
cp .env.example .env
npm run dev
```

访问 `http://127.0.0.1:3100/health/live`。

编译运行：

```bash
npm run typecheck
npm run build
npm run smoke
npm start
```

Worker：

```bash
npm run dev:worker
# 或编译后运行
npm run start:worker
```

当前 Worker 没有队列连接，初始化后退出是预期行为，不表示已运行任务消费者。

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
│   │   ├── database/               # PostgreSQL 连接与事务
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

## 添加业务文件的习惯

按业务模块组织代码。实现具体功能时再添加 `*.controller.ts`、`*.service.ts`、`dto/`、`*.repository.ts`，避免创建没有职责的空业务类。控制器处理 HTTP，服务编排业务，repository 访问存储，provider adapter 处理厂商协议。

详见 [模块依赖与数据流](./docs/architecture.md) 和 [后续实现顺序](./docs/implementation-order.md)。

## 请求与任务的数据流

- 同步和流式调用：API → API Key → Models / Channels → Billing 预留 → Relay → Providers → 响应与用量 → Billing 结算。
- 图片和视频任务：API → Tasks → 数据库任务记录与可靠投递 → Worker → Providers → 保存结果 → 幂等结算。

PostgreSQL、Redis / BullMQ 和对象存储是后续实现的基础设施选择；当前基础壳启动不要求它们运行。
