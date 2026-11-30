# Go 日志导出

实现原Go `GET /api/log/export` / `GET /api/log/self/export`：真实日志逐行NDJSON，最后一行为 `{success:true,message:'',data:{count}}` 或去敏失败信封。管理员全站/本人均应用最大日期范围；普通用户受user_export_enabled控制且本人投影，PAT执行原scope，分页参数不限制导出。

复用UsageService同一过滤/投影，禁止复制一套会泄露root_info的序列化。独立事务内只读快照与PG cursor逐行读取，避免把所有日志放内存；每用户跨进程advisory transaction lock确保同一时刻一个导出。客户端中断停止读取并释放cursor/事务/锁，写出处理背压；不更改业务数据。失败时未发送头走正常Go业务失败；已开始流用最后一行失败，不追加假success。

文件：usage.service.ts（抽共享projection+新增流式方法）、usage-export.controller.ts、usage.module.ts、settings公开能力、test/integration/usage-export.test.mjs。无新依赖/表/迁移。先红灯验证缺失endpoint，再真实PG/HTTP验证角色、所有者、字段投影、大于分页行数、排序、过滤、开关、所有角色时间范围、并发锁与客户端中断释放。原Go生产库和现有Nest对照库不参与写测试。
