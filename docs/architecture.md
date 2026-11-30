# 目录架构与模块边界

## 架构选择

采用一个 Nest.js 项目、两个进程入口。早期不拆分微服务；API 和 Worker 共享任务、渠道、厂商适配和账务业务。基础设施细节由 infrastructure 提供。

## 请求链路

普通调用：客户端 → API Key 校验 → 模型与渠道选择 → 额度预留 → Relay → Provider Adapter → 厂商 → 响应转换 → 用量记录与最终结算。

异步生成：客户端 → 任务 API → 数据库保存任务与预留 → 可靠投递 → Worker 提交上游 → 查询或回调 → 保存结果 → 幂等结算。数据库任务记录是业务事实，队列是调度机制；数据库写入与队列投递之间需在实现时使用可靠投递方案，例如事务 outbox。

## 模块依赖方向

- API 入口只负责装配，不保存业务状态。
- Auth 管理后台会话；API Keys 管理模型调用凭证，二者分开。
- Relay 调用 Channels、Models、Providers、Billing、Usage。
- Tasks 的 API 与 Worker 使用同一份任务状态规则，Worker 同样复用 Providers、Billing 与 Usage。
- Providers 实现协议转换，不直接修改用户余额。
- Billing 是额度变更的唯一入口，Usage 查询不能反向修改账务。
- Infrastructure 提供数据库连接、队列连接和对象存储；业务查询留在模块 repository。
- Common 仅包含无业务归属的设施，避免成为跨模块业务聚集地。

## TypeORM 持久化与独立数据库

Go、Nest、未来 Python 后端分别连接各自独立数据库、分别运行自己的迁移。共用前端是 HTTP 契约复用，不是共享用户、渠道、密钥或账务表；Nest 不接入或改写 Go 数据库。

Nest 全局 DatabaseModule 只有一个 DatabaseService；其 TypeORM 1.1.3 DataSource 是当前进程唯一连接池所有者。十个显式 EntitySchema 按既有表定义真实关系，用户/渠道/Key 常规读取已经使用 Repository/QueryBuilder。账务、Auth 和复杂查询使用同一池的 QueryRunner 参数 SQL；事务 Repository 必须来自当前 runner.manager，不可通过全局 manager 逸出事务。

实体 BIGINT 转成安全整数；原始 SQL 保持 pg 字符串返回契约。`synchronize`、`dropSchema`、TypeORM 自动迁移和扩展安装全部关闭。原四份 SQL 不改写，启动沿用 schema_migrations 的原文内容指纹及事务 advisory lock；ORM 不建立额外迁移表，不重建数据库。明确保留无 FK 的 ledger/key/channel 历史 ID，不能自动 cascade 删除账务。详细实体映射、生命周期和升级测试见 [数据库说明](../src/infrastructure/database/README.md)。

## 同步与流式

客户端协议与上游厂商分别建模；支持情况由适配器明确声明。同协议可透传，跨协议需显式转换消息、图片、工具调用、错误、用量和流式事件。转发必须传递取消信号，正确处理背压与超时；不能先读取完整流式响应再一次性返回。

## 异步任务与计费

任务记录应保存本地任务 ID、上游任务 ID、模型、渠道、状态、重试次数、下一次查询时间和输出引用。提交超时不等于上游未执行，重试必须区分提交阶段与查询阶段。回调及轮询使用同一终态更新逻辑。账务使用唯一幂等键与数据库事务保证一笔任务不会重复结算。

## 当前实现与规划的界线

当前同步文本调用已实现：PostgreSQL版本迁移、认证/用户/渠道/令牌、OpenAI兼容JSON/SSE、账务与用量查询，并通过独立前端联调。异步任务、Redis/BullMQ、对象存储及非OpenAI协议仍为规划；Worker初始化后显式关闭连接退出。完整边界见README和兼容范围文档。

## 官方参考

- Nest Modules：https://docs.nestjs.com/modules
- Standalone Applications：https://docs.nestjs.com/standalone-applications
- Queues：https://docs.nestjs.com/techniques/queues
