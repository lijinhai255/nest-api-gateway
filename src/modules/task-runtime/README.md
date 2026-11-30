# 持久任务宿主

`TaskRuntimeModule` 为真实 JSON 任务提供 API Key 授权、固定插件源码、提交计价快照、资金预留、一次性提交、只读轮询和产物下载。当前完整支持原 Go `seed3d` 插件与类型 45 渠道，模型为 `doubao-seed3d-2-0-260328`。其他内置插件仍保留真实源码与清单；没有对应宿主能力时不会出现在可执行任务绑定选项中。类型 60/61、multipart、provider/relay hooks、登录刷新、批量查询、厂商回调和厂商取消没有在此模块假实现。

根应用已导入模块、注册 `PluginJobEntity`，并通过 `RuntimePluginSourceModule` 提供真实的 `PRICING_PLUGIN_SOURCE` 全局只读适配器。适配器必须使用 `registry.effective()` 对应的实际启用版本、源码 hash、模型及 usageSchema；未提供匹配 pin 时，报价在预留和出站之前失败。018 SQL 新建独立 job 表；017 的历史任务从不自动转为 job，不产生扣款或上游请求。

接口包括通用 `POST /v1/tasks/:key`、`GET /v1/tasks/:taskId`、Seed3D 原生 `POST /seed3d/v1/tasks` / `GET /seed3d/v1/tasks/:taskId`，以及 Go 面板/通用产物列表与 GET/HEAD 内容下载。面板列表使用浏览器会话，API 使用 API Key；任务身份和资金所有者不接受请求体或查询参数赋值。`Idempotency-Key` 可传 UUID；相同身份与规范输入只创建一个历史/job/预留，不因重试重新 POST，输入冲突返回 409。

`TaskJobsService.enqueue()` 使用同一个 TypeORM QueryRunner 原子预留资金并插入 history/job。只有 `queued` 可以被某个租约领取为 `submitting`；提交标记在网络请求前持久化。每个租约使用随机 `lease_token` 作为 fencing。上游 POST 不自动重试；网络错误、5xx、截断 JSON、无法确认的提交和提交租约过期保留预算并进入 `UNKNOWN/pending`。可证明未发送和明确厂商拒绝可以退款。暂时 GET 轮询错误继续退避，不提前把资金结为不确定终态。

每次 `buildSubmitRequest` 和 URL 校验完成后，宿主还以 GO 设置锁 → 原 job 租约 → 用户 → Key 的短事务确认提交准入。已删除/禁用的身份、失效 Key、过期租约或已恢复的 UNKNOWN 不会再发新 POST；准入事务不持锁跨插件执行或网络。先取得准入的有界单次请求可以在账号删除后接收响应，继续使用原任务 ID 轮询和原账本结算；030 保留的用户/Key 金融父行只更新额度和计数，不恢复已销毁凭证。删除操作不倒取 job/ledger 锁，不能把不确定在途请求解释为失败退款。

已知上游 ID 的 pending 可以由后台 `reconcile(requestId)` 重新 GET，绝不重新 POST。原始解析器确认完整 2xx 响应为终态后，宿主构造绑定固定源码、上游 ID hash、完整响应 hash 和服务端时钟的证据，在更新 job/history 的同一事务调用 Billing 对账，复用原日志。未知上游 ID 不允许自动恢复映射或退款，需可靠厂商查证。租约过期后迟到的有效提交响应仅可补齐原 pending 的 ID。重复/乱序旧轮询响应不能覆盖新租约的终态。资金计数溢出继续保留 pending，不把任务标为已退款。

Seed3D 的 `requests=1` 为宿主可证明的按次计费事实。原始 `extractUsage` 必须与此事实完全一致；宽高、提示词长度等诊断字段不混入 Go 按次倍率。固定按次价格、零价格和受约束表达式由 Pricing/Billing 的任务接口处理，禁止调用文本报价代替。

Worker 默认关闭。独立 Worker 已导入该模块；设置 `TASK_WORKER_ENABLED=true` 后保持 Nest context 存活。未显式启用时只验证初始化并关闭。通用Compose通过 `--profile worker` 启动独立消费者，API固定关闭后台循环。`TASK_WORKER_CONCURRENCY` 为 1..4，默认 1。每次 HTTP 最多 10 秒，租约 60 秒；空闲退避 1 秒，轮询间隔 10 秒。默认轮询期限 24 小时、最多 1000 次；达到边界保留预算，需明确后台对账。关闭时停止新领取，等待当前有界操作安全落库。

产物清单使用固定的原始插件 `listArtifacts`，只返回当前网关地址。`TASK_PUBLIC_ADDRESS` 可指定公开地址和路径前缀；省略时使用 `PUBLIC_ORIGIN`，绝不读取不可信 Host。下载 token 为使用独立 Nest 加密主密钥、域隔离和 task/artifact 绑定的 HMAC，采用 Go 前端识别的 43 字符 base64url 形状，无过期时间；每次下载仍检查原所有者存在、启用且未删除。禁用所有者立即使 capability 失效。旧 Go 安全密钥不导入或共用。

必须显式配置 `TASK_ARTIFACT_ALLOWED_HOSTS` 的逐主机精确清单，未配置即拒绝外部下载；不能从厂商返回的任意 URL 自动扩大清单。只支持原始插件声明的 credentialless GET/HEAD，禁止重定向、Cookie、上游 Authorization 和任意请求头，只转发 Range/4 个缓存头。内容以流发送，单文件最多 256 MiB、总下载 60 秒；客户端断开中止源站读取，不改变账务。历史 Suno 音频仅从实际保存的数据投影 Go 白名单字段，不补造缺失结果或触发历史生成。

验证使用独立 `work/jobs-dist` 输出和随机 PostgreSQL schema；所有厂商协议请求都指向本地 HTTP fixture。离线测试覆盖原始 QuickJS 产物函数、下载流、路由和 Worker；真实数据库测试另验证并发预留/租约/对账。未执行真实收费生成。
