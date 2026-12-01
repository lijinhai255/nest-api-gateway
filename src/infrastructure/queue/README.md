# 队列基础设施（预留）

本目录目前没有 Redis/BullMQ 依赖接线或消费者实现。当前任务调度使用 PostgreSQL 持久 job、租约和 fencing，实际代码在 [TaskRuntime](../../modules/task-runtime/README.md)。

只有确有调度需求时再评估额外队列组件；安装目录或写下名称不代表已经具备该基础设施。
