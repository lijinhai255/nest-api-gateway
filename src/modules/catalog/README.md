# Catalog：模型、供应商与预填组

本模块对齐 Go `controller/model_meta.go`、`controller/model_sync.go`、`controller/vendor_meta.go`、`controller/prefill_group.go` 和对应前端 API；不调用 Go 服务，不读取 Go 原数据库。

- `/api/models`：分页、搜索、状态/能力/供应商/广场状态筛选；按精确、前缀、后缀、包含规则解析元数据；真实渠道运行字段；缺失模型、广场日志统计；单条与批量软删除。
- `/api/vendors`：CRUD、大小写不敏感名称唯一、实际模型引用数、乐观版本；assign/merge/delete 先预览再原子应用，引用保护返回 `VENDOR_REFERENCED` 和 `reference_counts`。
- `/api/prefill_group`：持久化 CRUD，`items` 保留 JSON 数组、字符串或 null；更新省略的字段保留旧值。
- 全部接口要求有效管理员会话（role ≥ 10）；`remove_pricing` 要求 root（100）。前端提供的运行字段、时间戳、软删除标记不能通过普通写接口覆盖。

## 数据与导入约定

迁移 `010-catalog.sql` 新建 `models`、`vendors`、`prefill_groups`；历史迁移不变。三个 EntitySchema 位于 `infrastructure/database/entities/catalog.entities.ts`，根应用应注册 `catalogEntities` 并导入 `CatalogModule`，同时移除旧占位 `GET /api/prefill_group`。

导入器可直接在同一事务插入以下列，保留 Go ID、Unix 秒时间戳与 `deleted_at`，然后将各 BIGSERIAL sequence 前移到当前最大 ID。数据库主键、vendor_id 必须处于 JavaScript 安全整数范围。

| 表 | 列 |
| --- | --- |
| models | id, model_name, description, icon, tags, capabilities(jsonb/null), vendor_id, endpoints(text), status, sync_official, name_rule, created_time, updated_time, deleted_at |
| vendors | id, name, description, icon, status, created_time, updated_time, deleted_at |
| prefill_groups | id, name, type, items(jsonb/null), description, created_time, updated_time, deleted_at |

`vendor_id=0` 保留 Go 未分配语义；没有强加外键或级联删除。活跃供应商引用在共同元数据 advisory transaction lock 下检查。模型/供应商软删除不改动历史日志、账务、Key 或用户额度。普通详情查询使用唯一 TypeORM DataSource 的 Repository，其余参数 SQL 与事务使用同一 QueryRunner。

删除模型选择同时清价格时，锁顺序固定为 `GO_OPTIONS_LOCK` → 元数据锁；解密并清理 Go 的 11 个价格/表达式映射，包括 `plugin::model` 变体，只重写改变的加密选项，并清理本地 `model_prices`。损坏的密文或 JSON 导致整个事务回滚。

## 官方目录依赖

预览和应用从实际目录读取 `models.json`、`vendors.json`：默认 `https://basellm.github.io/llm-metadata/api/i18n/{zh|en|ja}/newapi/`。部署可配置 `SYNC_UPSTREAM_BASE`，额外主机须明确列入 `METADATA_SYNC_ALLOWED_HOSTS`。客户端不能指定 URL；拒绝重定向；每个下载限制 15 秒和 10 MiB。外部目录不可用时返回 502，不伪造同步成功。

应用重新读取来源，校验来源与记录版本，先验证完整选择集，再原子更新明确勾选的 7 类元数据字段；需要的供应商只能从实际目录创建。版本字符串是不透明并发令牌，不要求与 Go 进程跨实现通用。目录同步不代表推理厂商模型已创建、已部署或可用。

`bound_channels`、`enable_groups`、`configured_channel_count`、`square_state` 来自独立 Nest 库的真实渠道。支持协议集合包含当前网关实际支持的类型 1/24/26/45 及元数据端点对象声明；没有据此宣称其它尚未实现的厂商路由可用。`quota_types` 按 Go 的 ModelPrice 是否显式命中区分次数价（1）和 token 比率价（0）；实际扣费仍由 Billing 实施。

## 验证

`test/integration/catalog.test.mjs` 使用随机 PostgreSQL schema 和本机官方目录协议样本，覆盖授权、CRUD/导入字段保留、搜索、规则运行字段、引用/版本冲突、批量删除回滚、加密价格清理、预填 JSON、真实读取与选择性同步。不会访问线上推理或写入 public schema。
