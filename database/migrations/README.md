# 数据库迁移

按版本保存结构变更；后续至少包含用户、调用凭证、渠道、模型、任务、用量和额度流水。

当前 `001-auth.sql`、`003-channels.sql`、`004-api-keys.sql`、`005-billing.sql` 是已经应用的历史版本，禁止编辑原内容。TypeORM DataSource 初始化后仍通过同一 QueryRunner 事务/advisory lock 检查 `schema_migrations.source` 原文内容指纹，仅执行未登记版本；TypeORM synchronize、dropSchema、migrationsRun 均关闭，不建立第二套迁移表。新结构变更需要新增编号 SQL，并同步更新 EntitySchema。仅在 Nest 独立数据库执行，不指向现有 Go 数据库。
