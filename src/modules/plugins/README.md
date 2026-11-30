# Plugins / Tasks 兼容切片

管理API使用Go `/api/plugin/task` 的root权限；`task_plugin_options`和任务全站列表为管理员权限，`task/self`为用户本人。当前模块不读取Go服务或原数据库。

## 第一切片

- 原样携带Go的21份内置源码及图标，逐份在QuickJS实际编译；见builtin/NOTICE和LICENSE。
- 插件上传/版本记录、SHA256、同版本字节不可覆盖、唯一active版本、激活/停用/删除/引用保护、工厂回退、源码/图标读取、运行状态、市场来源均持久化。
- 市场安装须配置精确允许主机并提供摘要；实际读取所配置index核验key/version/digest，不信任客户端自报摘要，不跟重定向。不会上报安装遥测。
- 实际隔离hook执行支持Go原始源码。request-filter/request-redact/auto-reasoning确实可执行并进入绑定选项；其它内置插件目前仍缺任务/provider/媒体或网络宿主能力，显示not_registered，不虚报可路由或可计费。
- task_history保存真实历史：分页/精确筛选/submit_time时间窗/普通用户隔离、admin/root来源信息白名单。列表data=null；self的channel_id=0；不输出完整private_data或原始结果。

## 导入和ORM

017固定task_plugins和task_history结构。pluginEntities位于plugins.entities.ts，由根应用加入唯一DataSource。源码和私有字段默认不从Repository选出。

root导入历史任务应保留id/created_at/updated_at/task_id/platform/user_id/group→group_name/channel_id/quota/action/status/fail_reason/submit_time/start_time/finish_time/progress；properties、data解析原Go JSON文本存JSONB，空值存null。private_data原始JSON文本经SecretsService.encrypt写private_data_ciphertext，空文本/null按Go零值读取。全部设置is_historical=true，前移sequence；不创建job、不轮询、扣费或退款。没有强加历史用户/渠道外键或级联删除。

## 解释器边界

Node24子进程只运行受信宿主，QuickJS WASM运行插件；无node:vm、无Node对象/模块/文件/网络桥，禁用Go v1不允许的eval/Function及对应构造器。每次新解释器，32MiB堆、256KiB栈、500ms计算期限；父进程5秒总期限、最大12MiB输入/4MiB输出、每进程最多4个子解释器；子进程环境不继承DATABASE_URL/ENCRYPTION_KEY/凭证。

参考执行器官方API：https://github.com/justjake/quickjs-emscripten 。QuickJS显式内存和中断限制配合父进程终止用于有界执行，不能据此宣称已通过恶意插件多租户安全审计。图片接口带CSP sandbox和nosniff，SVG不允许脚本及事件处理器。

## 后续切片

有序request_plugin实例配置、schema验证、dry_run与Relay接口已由RequestProcessingModule提供。PluginsModule单独装配时仅有已实现transform；主App装配TaskRuntime后仅由其真实支持谓词注册的JSON任务宿主获得task能力，见相邻task-runtime文档。本U2不增加任务/厂商执行能力；provider/login/refresh与渠道60/61仍未迁移，不能因声明或bind授权假称可执行。历史任务不会因导入自动恢复执行。

U2仅将`GET /api/task_plugin_options`接入源`AdminAuth + task_plugin.bind`：入口先当前角色10再静态PAT声明scope；同池GO shared/policy shared/current actor交易检查当前user规则，列表只含现有可执行绑定metadata，不输出source/source_hash/私有config。`request_plugin/instances`遵循同样规则。默认Admin未被授予bind，不因前端能打开编辑器即自动允许。

原`/api/plugin/task`源码、安装、市场、版本、启停、删除及实例保存/调试继续Root，不随bind开放。有界编译、市场HTTP、QuickJS校验不持全局/策略/actor锁；原mutator提交交易现在固定 `GO exclusive → policy shared → plugin advisory → 当前Root与原credential → 版本/渠道行`，Root已降级/撤销/凭证到期则不能提交。没有可由客户端传入的trusted boolean旁路。本域加密选项writer（来源、实例与工厂禁用集合）提交前同client回读，抑制或改写不伪造保存成功。管理写按Go已存在的generic审计fallback提交后best-effort，不把安装源码、市场URL、实例配置或错误内容写审计；审计失败不让客户端重发已提交安装。

本U2触及的插件安装/更新、激活、开关和删除均验证实际RETURNING及最终整版本集合；只切换active/enabled时，使用PG内SHA256摘要保护其它完整行配置，不把全版本大源码/图标装进Node。新/更新的单版本先按已编译白名单计划核对源码、摘要、meta、hooks和标量；抑制、改写、后续版本AFTER回改旧版本、删除后无法切回fallback均整笔回滚。级联渠道和工厂禁用选项在全部版本DML结束后再最终核对，不能报告未生效的disabled/unbound计数或success审计。这是现有管理宿主的存储守恒，不代表新增type60/61宿主或插件市场能力。
