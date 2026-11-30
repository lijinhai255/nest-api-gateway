# Plugins and Tasks Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 为原NewAPI前端提供真实持久化插件管理、任务历史、隔离dryrun及逐步可执行的任务能力。

**Architecture:** 插件registry/CRUD与任务历史分别负责持久化和Go投影，QuickJS子进程只处理有界JSON。request-processing按显式实例列表执行，task-runtime处理持久job；根应用由root装配。

**Tech Stack:** NestJS12/ESM、Node24、TypeORM唯一池、PostgreSQL、quickjs-emscripten0.32.0。

## Global Constraints

- 不修改历史迁移、共享AppModule/entities index、原Go源码或服务器；017一旦测试应用即保持不变，后续变更用018。
- 原Go源码携带AGPL/NOTICE；秘密只在加密列和受控进程内，不进入错误文案。
- 不使用node:vm作为安全隔离，不把未实现厂商运行能力标为可用。
- 测试只写专用PG随机schema、不产生付费推理或历史任务调度。

### Task 1: Registry, persistent plugin versions and task history

Files: src/modules/plugins/**, src/modules/task-runtime/task-history*, database/migrations/017-plugins-tasks.sql, test/integration/plugins.test.mjs, test/unit/plugin-isolation.test.mjs.

- [x] 写Go管理GET鉴权与历史DTO样本失败测试，运行确认404。
- [x] 迁移固定task_plugins/task_history，定义独立实体导出供root统一注册。
- [x] 创建有界QuickJS子进程编译器，原样携带21个内置源码及许可证。
- [x] 实现工厂/override版本、安装/激活/停用/移除、市场来源与实际引用保护。
- [x] 实现Go task列表筛选/用户权限/公共字段白名单；回报导入列合同。
- [x] 真实PG回归、Swagger schema检查、显式小提交。

### Task 2: Isolated hook execution and request processing

Files: src/modules/request-processing/**, src/modules/plugins/runtime/**, test/unit/plugin-isolation.test.mjs, test/integration/request-processing.test.mjs.

- [x] 先写三种原始builtin hooks和无限循环/环境/导入逃逸的失败测试。
- [x] 实现必要utils、schema默认值/验证、JSON效果验证、有序dryrun/作用域/回复投影。
- [x] instance加密持久化，普通admin不可见config；dryrun不联网不扣费。
- [x] 导出真实relay处理接口给root，列明格式/流式/host能力缺口，提交。

### Task 3: Durable execution jobs

Files: src/modules/task-runtime/**, database/migrations/018-plugin-jobs.sql, test/integration/plugin-jobs.test.mjs.

- [x] 固定实际提交/轮询与Billing接口后先写本机fixture生命周期、并发claim、取消/重放失败测试。
- [x] 实现隔离job和lease，不调度is_historical，不重试已接受/结果不确定的提交。
- [x] 回报worker装配接口，执行安全回归并提交；未实现协议必须明确失败。

当前第三批只注册原始Seed3D45 JSON/按次计费/ZIP完整链路，其他任务插件继续明确未注册。TaskRuntimeModule、PluginJobEntity与独立worker入口的根装配由root负责；本批经独立审查放行后精准提交，根装配与整体验证完成后由root统一推送。PG验证使用授权的临时verification-pg随机schema及专属node容器，不触碰生产/原Go/对照库。后续真实厂商协议、native reply wrapper、批量查询和必要crypto/media宿主能力按原Go逐组补齐，不以工厂元数据替代执行。

本批最终验证：独立TypeScript编译通过；授权临时PG内随机schema真实集成11项，离线回归23项，共34/34通过；独立review未发现可确认P1/P2，另fresh tsc与10项窄单测通过。提交前再次独立编译及23项离线回归通过。未运行真实收费厂商请求。
