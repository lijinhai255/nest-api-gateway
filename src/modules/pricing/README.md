# 模型价格与账务快照

此模块从 Nest 自有库的加密 `go.option.*` 选项读取价格，不连接原 Go 数据库。`PricingService.describe` 与配置编辑器共用有效价格规则；`snapshot` 冻结组倍率、模型倍率及版本；Relay 必须把 `quote` 返回的 **snapshot** 写入账本，不能使用绑定上下文之前的快照。

原版 `ModelRatio`、`CompletionRatio`、缓存读写、Claude 1h / OpenAI 12h、`ModelPrice`、组间倍率和显式免费值均保留。旧倍率使用 BigInt 十进制计算及半入舍入；单请求结算上限沿用 Go int32 饱和边界，预留预算超出上限直接拒绝。表达式使用有界解析器和解释器，禁止执行 JavaScript，预算以区间覆盖分支和内部最大值，不能安全界定时出站前拒绝。请求/时间函数只绑定所需标量，不把完整消息、Cookie 或认证头保存进价格快照。未知用量与无界公式不能作为零费用处理。`validatedUsage`只保留明确白名单的计数字段，未知厂商cost/字符串/对象不进入账本与日志。

`GET/PATCH /api/option/model_pricing`、`GET /issues`、`POST /preview`、`POST /convert` 均需 root 管理会话。PATCH 通过设置全局事务锁及逐模型 SHA256 CAS 原子替换完整草稿；冲突返回 409，整批回滚。预览/转换不保存、不请求厂商。显式 `{}` 与缺失选项不同，缺失选项使用原版静态默认。导入 Go 后未定价模型按 SelfUseModeEnabled 决定是否使用 37.5 倍率；关闭时拒绝，不回退预览测试价。

`PRICING_PLUGIN_SOURCE` 由宿主注入真实插件元数据。缺少适配器时不编造工厂兼容性，已保存的未知插件覆盖展示为 stale；未变化旧覆盖可保留。新覆盖必须符合真实插件的计费事实 Schema。普通 token / fixed 公式不能假冒插件任务价格。

文本聊天计价/缓存分类与任务固定价、u()预算及结算均已提供；任务宿主调用合同见[TASK_PRICING.md](TASK_PRICING.md)，是否可执行由真实插件Runtime注册决定。工具附加费用、Realtime专用音频价格、DALL-E尺寸/质量规则、按图数量及厂商特殊用量重映射仍需要相应宿主协议；当前文本Relay不开放这些请求。转换不能无损表达相关模态规则时返回 `unsupported_reason`，不输出貌似成功的通用替代价。缓存/任务预算故意保守，不能把预留额度当作实际消费。

来源：原仓库 `QuantumNous/new-api`，本地提交 `f7561205e2b0da1ce72b885cd917b8baf07ffac0`。静态默认由 `setting/ratio_setting` 提取；`expression/{parser,runtime,types}.ts` 保留原前端实现和版权头；公开 golden `test/fixtures/pricing/frontend_simulation.json` 来源 `pkg/billingexpr/testdata`。许可见同目录 `UPSTREAM-LICENSE.txt`（AGPL-3.0-or-later）。没有复制私有快照或任何凭证。

请求字符串仅允许在预留前折叠成布尔或数值定价事实；不能安全折叠的param/header字符串依赖会在出站前拒绝，避免把原始提示词或请求头写进账务快照。纯Nest旧预览库的整数扩展价优先于内置默认；导入Go或保存Go定价后不允许这种回退。


025将Go免费准入单独冻结到priceSnapshot.admission。quota_setting.enable_free_model_pre_consume默认true：即使报价0，也要求wallet>0。设置false后fixed/ratio只有对应模型价或组倍率为零才为FreeModel，可跳过钱包检查并保留负余额；expression只有组倍率为零才是FreeModel，表达式算出零不等于免费准入。Key的正常TokenAuth仍独立要求正余额或unlimited。legacy预览保持独立兼容，不能用预算0推断Go免费。任务quote复用最终模式的同一准入快照，已预留请求不按后来的设置重新分类。
