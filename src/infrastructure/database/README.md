# 数据库基础设施：TypeORM

生产代码只使用 `DatabaseService.dataSource` 一个 TypeORM 1.1.3 DataSource 管理 PostgreSQL 连接池。底层驱动仍为 pg；不额外创建 pg.Pool，也不需要 Nest 专属包装插件。全局 DatabaseModule 注入同一服务到所有业务模块，API/Worker 各自在自身进程内持有一个池。

## 实体与关系

`entities/` 使用显式 EntitySchema，属性保留 SQL snake_case，HTTP 输出继续走业务白名单。

| 定义 | 既有表 | 实际外键/删除行为 |
| --- | --- | --- |
| identity.entities.ts | users | 用户主记录，不从账务反向级联删除 |
| identity.entities.ts | auth_sessions | user_id → users，原有 ON DELETE CASCADE |
| identity.entities.ts | auth_proofs | user_id → users、session_id → auth_sessions，原有 CASCADE |
| identity.entities.ts | auth_throttles | 无外键，存哈希限流桶 |
| identity.entities.ts | gateway_settings | 无外键，存 JSONB 设置 |
| channel.entities.ts | channels | 无外键，历史账务中的渠道 ID 只是历史引用 |
| key.entities.ts | api_keys | user_id → users，原有 CASCADE |
| billing.entities.ts | model_prices | 无外键，记录网关整数费率 |
| billing.entities.ts | billing_ledger | user_id → users，无级联；key_id/channel_id **不是外键** |
| billing.entities.ts | usage_logs | user_id → users、request_id → billing_ledger.request_id，无级联；token_id/channel **不是外键** |

`synchronize:false`、`dropSchema:false`、`migrationsRun:false`、`installExtensions:false` 固定在构造配置。ORM 不能重建库、补建索引、改外键、创建自己的迁移表或自动装扩展。默认 ORM 查询不选入口令、会话凭证或 Key 检索摘要；需要这些字段的认证/账务参数 SQL 保持显式。渠道密文仅在内部实体/服务中出现，HTTP 仍经掩码序列化。

## Repository 和事务边界

- `database.repository(UserEntity)` / `createQueryBuilder()` 用于普通用户分页、搜索、详情。
- 渠道详情使用 ChannelEntity Repository；Key 所有者列表/详情使用 ApiKeyEntity Repository，同时绑定 owner 条件。
- `database.query<T>(sql, params)` 创建临时 QueryRunner，只提取结构化 `records/affected` 为 `{rows,rowCount}`。不伪造 command/oid/fields，BIGINT 保留 pg 原始字符串，让已有序列化器继续校验。
- `database.transaction(async client => ...)` 的 `client.query()` 和 `client.manager` 绑定同一 QueryRunner/连接。事务内实体操作只能用 `client.manager.getRepository()`；不能使用全局 Repository 逃出事务。成功 commit，失败 rollback，最终 release。
- 账务行锁、Auth proof 原子消费和复杂筛选继续使用参数化 SQL。ORM 接入不改变额度预留/结算、会话轮换或错误 HTTP 契约。
- 实体 BIGINT 使用 `bigintTransformer`：转换到 JS 安全整数，范围外直接失败；不全局修改 pg parseInt8，避免无声丢失精度。schema 约束依然由原 SQL 提供。

## 生命周期与迁移

构造函数只读取必需 DATABASE_URL 并创建配置，不连接。Nest `onModuleInit` 合并并发初始化；DataSource initialize 成功后，在事务 advisory lock `739201001` 中按编号检查/执行原有 `database/migrations/*.sql`。`schema_migrations.source` 保存原 SQL 全文作为逐字内容指纹，已执行内容发生变化就拒绝启动。四个历史迁移不改写；TypeORM 没有第二套迁移版本来源。

元数据/连接初始化或迁移失败时清理已打开连接，清空初始化 promise，允许修正配置/迁移记录后的明确重试。`onModuleDestroy` 等待初始化结束再 destroy；重复关闭安全。连接池 max=10、connectionTimeoutMillis=5000，初始化 connectTimeoutMS=5000；不打印含连接参数的池错误。

## 独立数据库与测试

Go、Nest、未来 Python 后端各有自己的 DATABASE_URL、用户/账务数据、迁移版本和运维生命周期；复用的是前端 HTTP 契约，**不是数据库**。不得把 Nest 的迁移指向 Go 数据库来试运行，也不自动复制用户密码/余额。切换后端应按各自数据库执行初始化与配置。

测试只在明确授权的 PostgreSQL 测试库创建随机 schema，并通过 URL `options=-c search_path=<schema>` 限定每个连接。已经实测 TypeORM 1.1.3/pg 8.23.1 会保留该 URL 参数，实体元数据和 Repository 使用当前 schema。`test/integration/typeorm.test.mjs` 先构建旧 SQL 版本并写入真实记录，再切换 TypeORM，验证数据/表集合不变、真实关系、BIGINT、RETURNING 行数、事务回滚与行锁、初始化失败重试、销毁重启；不删除 public 用户或渠道数据。

```bash
# Node.js 24.21.0，.env 指向明确授权的测试 PostgreSQL
npm run typecheck
npx tsc --outDir work/typeorm-dist --rootDir src
TYPEORM_TEST_DIST=../../work/typeorm-dist node --env-file=.env --test test/integration/typeorm.test.mjs
npm run build
npm run test:unit
npm run test:integration
npm run smoke
```

官方依据：[DataSource](https://typeorm.io/docs/data-source/data-source/)、[EntitySchema](https://typeorm.io/docs/entity/separating-entity-definition/)、[QueryRunner](https://typeorm.io/docs/query-runner/)、[事务 manager 限制](https://typeorm.io/docs/transactions/)、[PostgreSQL 配置](https://typeorm.io/docs/drivers/postgres/)。
