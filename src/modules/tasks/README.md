# Tasks 装配边界

这里保留早期模块划分，目前三个文件均为装配壳：

| 文件 | 当前实际状态 |
| --- | --- |
| `tasks.module.ts` | 空模块，没有 providers 或 controllers。 |
| `tasks-api.module.ts` | 仅导入 TasksModule，没有真实任务 HTTP handler。 |
| `tasks-worker.module.ts` | 仅导入 TasksModule，没有真实队列消费者。 |

当前任务提交、查询、持久状态、后台消费、受控产物与结算接线位于 [TaskRuntime](../task-runtime/README.md)。HTTP 主入口和 Worker 分别显式装配该真实模块。任务在 PostgreSQL 中持久化，不能因这里存在 API/Worker 文件名就宣称已接入 Redis、任意回调或全部厂商任务。
