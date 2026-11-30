# Nest API Gateway

NestJS 12 / TypeORM 1.1.3 / TypeScript ESM / Node.js 24 实现的 AI 网关兼容预览。以独立 New API 前端作为调用方，按固定 Go 源码基线迁移认证、渠道、令牌、模型目录、文本转发与账务，支持独立数据库对照。

在线接口文档：[Swagger UI](https://api-docs.allstack.me/docs) · [OpenAPI JSON](https://api-docs.allstack.me/docs-json)

独立前端仓库：[ai-gateway-console](https://github.com/lijinhai255/ai-gateway-console)。同一份管理端 `/api` 与模型 `/v1` 契约可用于后续 Python 后端；前端通过同源反向代理切换服务，不能只改一个 Axios baseURL。

**代码与部署状态（2026-12-01）：** 管理员 TOTP 重置、GitHub/邮箱解绑及对应错误响应已在 `ca8fbcd` 完成验收并提交。完整类型检查、构建、501 项单元、16 项契约、880 项数据库/HTTP 和 5 项启动检查全部通过。本批尚未部署，当前在线预览仍为 `aa31aaa`，线上 Go 保持不变。后续按实际需求补齐常用 AI 网关能力，其余功能后置。

## 当前能力与边界

| 模块 | 已实现 |
| --- | --- |
| 认证 | Argon2id/scrypt/旧bcrypt，登录/会话/PAT、TOTP与恢复码、单次proof；GitHub登录/绑定/验证、旧身份安全迁移与首设密码；Admin按目标层级重置TOTP、清除GitHub/邮箱绑定 |
| 用户 | Admin用户列表/搜索/新建与资料编辑、Root创建Admin/矩阵、低级密码重置、用户启停/提权/降级；偏好/密码与本人软删除、管理软删除/身份与凭证硬清理；注册/邮箱/找回及SMTP/Resend传输；硬清理保留私有财务父行 |
| 渠道 | OpenAI、原生Gemini、智谱、火山文本适配，分组、优先级CAS预览/提交/撤销、批量/标签、模型映射与已支持参数覆盖 |
| 设置 | 加密持久化通用选项、秘密不读回、CAS、GitHub实际配置与公开发现、原Go内容与弱缓存、导航访问策略、真实渠道自动禁用开关；专用root会话支付声明 |
| 钱包 | 有符号钱包、管理员精确加减/覆盖与原子journal；兑换/推广转入可部分抵债、退款结算保留负数；在线支付待实现 |
| 目录 | 模型/厂商/预填组CRUD、搜索、引用关系、元数据同步预览/选择应用；按可用组过滤 |
| API Key | 48字符Go凭证与Nest凭证、所有者隔离、期限/模型/分组与额度；IP白名单、可计费模型pin；专用只读Key用量/日志与可控owner额度；自动分组待补齐 |
| 调用 | `/v1/models`、OpenAI文本普通/SSE聊天、前端Playground；有界function tools/旧functions与结构化response_format；真实取消、有效usage终态和测量 |
| 持久化 | TypeORM唯一DataSource、显式EntitySchema与QueryRunner事务；SQL内容校验迁移、禁止synchronize |
| 账务 | Go倍率/按次/表达式与缓存细分、不可变价格快照、零价请求；预留/结算/退款/未知保留，可信任务终态对账 |
| 插件 | 21份原版内置工厂真实编译，隔离QuickJS进程、版本/摘要/启停/市场校验；请求实例与真实dry-run。目录明确标识尚未注册的宿主能力 |
| 任务 | Seed3D真实JSON提交/轮询、固定源码和价格pin、PG租约/fencing、发送前当前身份与到期末核、最多一次POST、待对账与受控产物；独立Worker显式启用 |
| 历史与观测 | Go历史日志/任务、原仪表盘聚合与性能桶，加新Nest真实样本；按角色/组投影、待对账预留与实际节点信息 |
| 导出 | 与Go列表共享筛选/身份投影，逐行NDJSON、完成标记、每用户PG锁、只读cursor、背压/中断与故障清理 |
| 审计与委派权限 | 独立保留表、权限受控全局/本人查询、Go metadata与大整数HTTP兼容；当前矩阵∩PAT静态scope、Auth/Users/现有渠道与插件管理审计；发布状态见迁移基线 |
| 文档 | 实际控制器生成的Swagger与OpenAPI；路由审计区分路径存在和业务验收 |

**全量迁移仍在进行，本分支尚不能替换Go全部业务。** Passkey/其余provider安全重置与未接宿主权限、Auto分组/跨组重试、自定义模型黑名单RE2、其余OAuth/Passkey、在线支付/订阅、其他厂商、多模态/Responses/Realtime、其余插件宿主及审计/清理等仍按[总计划](docs/superpowers/plans/2026-11-30-go-nest-full-parity.md)推进。不支持的分支明确失败，不将下载/编译过的插件冒充可执行厂商。独立Worker默认只初始化；显式 `TASK_WORKER_ENABLED=true` 才消费新任务，历史导入不会生成job或重新执行。通用Compose用 `--profile worker` 启用。

实际Go快照在独立对照库中保留2用户、5渠道、13令牌、356日志、13历史任务、39用量聚合和31性能桶；所有38张源表另加密存档。注册与邀请奖励在代码中已接入Billing原子收据；密码注册可按服务端开关签发一次性初始Key，auto宿主缺失时仍明确拒绝对应组合。API Key已执行原Go IP白名单、具体组可计费选择器和默认模型CRUD/精确锁定；首次Root按Go固定100M，已有Root不补发，初始化模式与marker同事务。历史导入不重发。原Go库、旧Nest库均保留，导入不重扣款、不激活原会话。线上部署进度和验证范围见[迁移基线](docs/compatibility/baseline.md)。

数据库字段与接口契约见 [兼容范围](docs/compatibility.md)，安全边界见 [认证说明](docs/auth-security.md)，协作规范见 [AGENTS.md](AGENTS.md)。

U2实现当前委派权限/PAT校验、Root创建Admin与矩阵写、Admin低级用户密码重置、已支持渠道/插件宿主的真实权限消费和审计历史保留。按同一版本验收后发布，未实现宿主仍明确拒绝；U3角色启停/提权/降级已发布；U4管理/本人删除按独立低层核心和身份/任务宿主整合，实际公开版本以发布记录为准，U5已接TOTP重置与GitHub/email清绑定，Passkey/其它provider仍未接；公开版本以发布记录为准。进度见[U2计划](docs/superpowers/plans/2026-12-01-u2-resource-authorization.md)，历史保留与提交后写入合同见[审计存储说明](docs/compatibility/audit-storage-and-source.md)。

U4硬清理与Go物理删除在存储上有明确差异：当前Nest业务表中的身份、口令、绑定、认证材料及模型Key凭证清除，内部只保留不可认证的用户/Key金融父行与原收据、流水、历史。私有 `purged_at` 不进入公开DTO，硬删身份从列表/搜索/占用检查中消失并可用新ID重建；软删除仍占原身份。已准入请求继续按原账本终结，未准入任务不得在删除后发送；UNKNOWN不因删除伪造失败退款。030切换后旧身份writer不兼容，即使零硬删记录也必须选择同能力版本修复，不能回退旧应用或恢复旧财务备份覆盖新流水。具体合同见[生命周期说明](src/modules/account-lifecycle/README.md)。

## 目录

```text
src/
  main.ts / openapi.ts          HTTP入口与实际控制器文档
  worker.ts / worker.module.ts  显式独立后台消费者
  common/                      加密、校验、错误出口与可信代理
  config/                      运行环境配置
  infrastructure/database/     TypeORM实体、迁移、Go快照导入与核对
  infrastructure/settings/     加密Go选项与分组策略
  modules/
    auth/ security/ oauth/     登录、会话、PAT、TOTP、GitHub与单次proof
    authorization/             内部角色/权限合同与规则存储；完整HTTP委派仍在迁移
    recovery/ notifications/   注册、邮箱验证/变更、恢复与邮件传输
    users/ api-keys/ key-usage/ 用户、模型API Key与专用只读用量
    channels/ providers/       渠道路由与厂商协议适配
    models/ catalog/ pricing/  模型目录、元数据与计价
    billing/ wallet/ redemptions/ 统一资金入口、钱包与兑换
    plugins/ request-processing/  隔离插件与实际请求/回复流水线
    task-runtime/              持久任务、Worker、轮询与产物
    usage/ observability/      日志导出、仪表盘与真实性能
    tasks/                     原任务边界占位；实际宿主见task-runtime
    status/ health/            公开发现与运行健康
  app.module.ts                HTTP模块装配
database/migrations/           有内容校验的显式SQL迁移
test/unit/ integration/        离线协议与隔离真实PG/HTTP回归
docs/compatibility/            固定Go/前端清单与静态路由证据
deploy/                        镜像、Compose与代理部署说明
```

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

## 验证

```bash
npm run typecheck
npm test
npm run smoke
```

数据库集成与smoke始终使用独立随机schema，不向Go生产库测试写入。邮件TLS单测需要测试机的openssl CLI；生产运行不依赖该命令。026/027根候选f1ae4c06已通过232单测、16静态契约、468PG/HTTP及5启动烟测；并发凭证到期另由a16f9d6锁后实时时钟检查修复，8项精确及关联回归通过，真实厂商/SMTP/支付验收范围见[验证记录](docs/verification.md)。


GitHub使用真实OAuth App配置，默认关闭；生产客户端只连接GitHub官方固定地址，Secret加密且不读回。原前端无需换字段，callback为`PUBLIC_ORIGIN/oauth/github`。匿名state有按浏览器、按仪式隔离的HttpOnly Cookie，登录/绑定/验证不混用；新OAuth账号使用Billing创建收据，不签密码注册默认Key。026同时保留合法长显示名，并为非空邀请码建立包含软删记录的唯一约束；注册/GitHub/钱包三个入口共用有界无偏分配，不改已有代码归属。外部真实GitHub授权未验收，详见[OAuth说明](src/modules/oauth/README.md)。

当前已验证预览为U2后端`5cf9056`：474单测、16契约、742真实PG/HTTP和5启动检查全绿；实际复制库已受控保留170历史审计与5渠道原文基线，原财务/用户配置未变。具体运行状态和回退边界见[发布记录](docs/releases/2026-12-01-preview-5cf9056.md)。用户启停/角色变更U3正在独立审核，尚不以其工作区代码代表已发布。

U3已更新至后端`7ebbb38`：478单测、16契约、776真实PG/HTTP、5启动检查全绿，四动作和proof header已在公网Swagger核对，原财务/账户字段保持。详情见[U3发布记录](docs/releases/2026-12-01-preview-7ebbb38.md)。U4金融安全软/硬删除已公开`aa31aaa`，固定源码树481单测/16契约/842真实PGHTTP/5smoke全绿，实际库030及源码/Swagger已核验；[U4发布记录](docs/releases/2026-12-01-preview-aa31aaa.md)说明财务父行与旧writer不兼容边界。U5其它安全重置和总计划未完成项继续。
