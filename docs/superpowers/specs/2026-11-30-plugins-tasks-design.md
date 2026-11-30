# Go 插件与任务兼容设计

root 已批准此切片，不额外请求用户确认。范围为新 plugins/request-processing/task-runtime 目录、新017/018迁移及测试；根模块、旧TasksModule和worker入口由root装配。

先实现可独立验收的插件管理与任务历史，再实现有界执行/请求处理/持久作业。所有Go内置源码原样保留并附AGPL来源说明；工厂目录与数据库override分层，持久化版本不可被同key/version不同hash覆盖。选项仅承诺实际执行能力；尚未实现host能力明确不可用。

执行器选 quickjs-emscripten 0.32.0，在独立Node子进程运行QuickJS WASM。插件不存在Node对象/模块加载/环境/任意网络能力，32MiB JS堆、256KiB栈、500ms计算中断、父进程5s总期限、最大12MiB输入/4MiB输出。父进程只接收JSON，不接受插件改变可执行路径/参数/环境。初始HTTP能力关闭，后续由显式主机白名单和摘要校验的host接口提供，不借node:vm隔离。

管理接口与Go对应：root管理 `/api/plugin/task` CRUD/versions/activate/status/dryrun/icon/runtime/marketplace；管理员可读 `/api/task_plugin_options` 与实例绑定列表；实例保存及dryrun要求root。保存instance采用整个有序列表，配置加密保管，普通管理员不读取config。插件停用/删除检查启用渠道与进行中任务引用；force/cascade必须真实处理，不能忽略选项。

`task_history` 保存原Go公共DTO、加密private_data与is_historical。用户只能读本人，管理员可跨用户；root/admin私有投影遵循Go白名单，绝不输出key/完整private_data。导入13条历史任务只插此表且is_historical=true，不派生作业、不轮询、不重扣/退款。新任务作业与历史分开，持久化恢复必须避免上游提交重放，不确定结果进入人工核对状态。

第一轮验收覆盖404→鉴权、Go响应形状、工厂实际编译、版本冲突/引用保护/并发激活、历史筛选与越权/秘密不泄露。第二轮覆盖三种原始builtin实际hooks、无限循环/内存/模块导入/环境逃逸、配置schema、顺序/作用域/效果校验及执行作业失败恢复。所有PG测试用随机schema，外部网络只用本地fixture；不发付费推理。

官方执行器说明：https://github.com/justjake/quickjs-emscripten 。QuickJS中断/内存API为当前版本真实支持，仍不把WASM执行器宣称为经安全审计的多租户安全边界。
