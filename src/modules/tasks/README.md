# Tasks 模块

`tasks.module.ts`：共享任务业务规则与状态，API 和 Worker 都可使用。
`tasks-api.module.ts`：提交任务、查询任务、获取结果、接收回调的 HTTP 入口。
`tasks-worker.module.ts`：队列消费、上游提交与轮询、结果落库和最终结算。

数据库保存任务状态和上游任务 ID；队列负责调度。提交上游之前标记提交阶段，避免超时后盲目重试导致重复收费。回调和轮询共同经过幂等的终态更新与结算。
