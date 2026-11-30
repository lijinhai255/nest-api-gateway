# Channels 模块

上游渠道、凭证引用、模型支持范围、分组、优先级、权重与健康状态。

当前支持 New API 控制台的单渠道 CRUD、分页/搜索、标签分页/编辑/启停、批量启停/删除/设标签、复制、禁用渠道清理、Go优先级预览/提交/撤销、模型发现、带单次proof的密钥查看。支持实际导入的四种类型：1 OpenAI、24 Gemini、26 Zhipu v4、45 VolcEngine；保留多分组、setting/settings、映射及源参数覆盖，每渠道仍为一把密钥。

凭证使用 `SecretsService` 加密后写入 `key_ciphertext`，普通列表和详情固定返回 `********`。`payload` 只保存白名单非凭证配置，不保存原始请求或密钥。编辑时保留已导入的历史统计与配置，空key不替换原密文。实际源配置中的 `thinking:{type:'disabled'}` 和 `operations.delete` 会作用于真实出站请求，不只保存JSON。

`ChannelService.select(model,group='default')` 每次从启用且模型/组匹配的最高优先级层选择，沿用Go `weight+10` 抽签与原边界行为，不跨组、不重试。返回type/groups/setting/settings/param_override供Provider使用。`listModels(group='default')` 从启用渠道的 `TEXT[]` 字段去重，不依赖模型价格表。优先级支持安全整数与null，Go原11种层级位移/边界案例和精确null撤销均有单测，revision过时不写库。

状态与Go和真实前端常量一致：1启用、2手动禁用、3自动禁用。旧0手动禁用作为写入2的兼容别名；016迁移将旧网关0→2、旧网关2→3，必须在导入Go原始状态前执行。auto_ban默认1；`recordFailure`仅对确认的上游401/403将启用渠道设为3，网络未知、429和5xx不自动禁用。手动状态接口支持Go的1/2及旧0别名。

模型发现支持已有渠道和未保存草稿：普通兼容厂商调用对应API前缀的 `/models`，Gemini调用原生模型目录并按有界pageToken分页。渠道测试仍只执行8个最大输出token的非流式文本请求，记录真实耗时，可能消耗厂商额度；不支持的厂商模型目录会据实失败，不拿静态模型清单伪造成功。

仍未完成全部Go逻辑：批量创建/多密钥管理、全部渠道后台测试任务、真实远端余额更新、Codex凭据与积分操作、Ollama资源管理、插件登录/执行、其他厂商、通用header/status映射、代理/TLS bypass、任意参数操作、跨组/重试/亲和策略仍不受支持。原生Gemini的disabled thinking、基础采样、usage与思考文本展示已适配，其他完整思考预算/多模态/工具/Responses/WebSocket/音视频等不在本文本切片中。其他厂商启用thinking_to_content明确501。未支持的非空配置在保存或选择渠道时拒绝，不假称执行成功。

`fix`检查直接派生的路由配置，返回实际有效/异常渠道数量；本实现没有Go的abilities物化副本，因而不声称重建不存在的缓存。优先级算法来源与原AGPL许可证见 `channel-priority.ts` 和 `UPSTREAM-LICENSE.txt`。

OpenAPI 在 `/docs` 中列出实际鉴权、请求字段与响应结构。协议集成测试使用随机 PostgreSQL schema 和本地 Node HTTP 样本，不调用真实厂商：构建后运行 `node --env-file=.env --test test/integration/channels.test.mjs`。

## U2：现有27入口的真实授权

管理请求首先检查当前Admin角色（10），再消费该**静态路由**声明的PAT scope。事务按 `GO_OPTIONS → policy shared →（需要时plugin）→ 当前user/原session或PAT → 渠道ID升序` 检查当前用户规则并写入。条件追加的 `sensitive_write` / `task_plugin.bind` 只检查当前用户规则，不额外向PAT要求动态scope；因此具有静态`channel:write`的Root PAT可以条件修改key。配置矩阵不能代替当前规则，绑定权限不能代替Root源码管理。

| 静态动作 | 当前已接宿主（均在 `/api/channel` 下） |
| --- | --- |
| `read` | GET `/`、`/search`、`/models`、`/models_enabled`、`/default_base_urls`、`/ops`、`/priority/order`、`/tag/models`、`/:id` |
| `write` | PUT `/`、`/tag`；POST `/priority/reorder`、`/batch/tag` |
| `operate` | GET `/fetch_models/:id`、`/test/:id`；POST `/:id/status`、`/status/batch`、`/tag/disabled`、`/tag/enabled`、`/fix` |
| `sensitive_write` | POST `/`、`/fetch_models`、`/copy/:id`、`/batch`；DELETE `/disabled`、`/:id` |
| 原额外秘密门槛 | POST `/:id/key` 保留Root、静态PAT秘密scope、精确`channel.key.read`上下文和单次proof，未因授权矩阵开放给Admin |

PUT `/`保留原请求字段presence和Go七字段raw字符串/NULL分类，不用canonical JSON近似比较。未知/漂移基线需`sensitive_write`；坏密文在实际需要该基线时固定503。统计字段只校验类型后忽略；`status`任何presence都走Go HTTP200 `success:false`、`message_key:Invalid parameters`，状态须用专用入口。`key:''`/null/省略保持原key；Go没有`********`哨兵，显式提交它是literal替换并按新key分类。现代前端编辑表单本身不回填GET掩码。

`type`、key、七raw字段、key_mode和未知字段按固定Go生产classifier决定条件敏感权限。任务主/扩展绑定比较排序去重集合，发生变化或显式type61需要当前`task_plugin.bind`，且先于条件敏感拒绝；`request_plugins`不属于该任务绑定集合。该字段仍因修改原setting需要敏感权限，但其真实transform实例引用检查在同一Go配置锁内完成。type60/61、任务/provider渠道未接宿主仍明确501，取得权限不制造执行能力。

入口角色不足是403含`AUTH_INSUFFICIENT_PRIVILEGE`；PAT静态scope不足保留`ACCESS_TOKEN_SCOPE_DENIED`。静态资源规则拒绝是403无code。Go handler内条件拒绝是HTTP200：敏感拒绝含英文message及同值`message_key`，任务绑定拒绝只有固定message。仅本域专用异常/filter实现这些业务200，不修改共享错误过滤器；其它既有严格输入400、上游去敏502和过时409仍是本预览宿主的明确边界，并非声称所有Go错误都已逐字迁移。

创建/更新/复制的加密私有`go_form_ciphertext`与配置同事务写入，校验RETURNING与最终readback；抑制、改写、AFTER再次写入均回滚；批量在全部写完后统一复核全部目标，复制同时复核源行，优先级另在PG内比较不含priority的整行SHA256私有摘要，避免把全表密钥/大配置装入Node。数字列严格接受PG整数字符串或安全number，不能把NULL/空白/boolean当0。七字段逐项指纹，不因priority/status/健康/显示名变化失效，复制按新行身份重新加密。普通GET永远使用原显式canonical白名单，不解码raw绕过安全投影，不承诺历史raw GET字节保真；key、完整请求与私有基线都不进入payload/响应/审计。

实时test/fetch在短事务内固定私有一次性command，然后释放全部管理锁再访问上游；上限60秒单调时钟、客户端取消、原上游限额/无重定向/无重试继续生效。准入后撤权不追溯取消已准入单次请求；下一次请求重新验证。健康结果按dispatch配置指纹CAS，配置变更返回409，不覆盖新配置。后台Relay的select/listModels/recordFailure仍是可信运行态，不误加渠道管理权限。`ops`读取真实全局自动禁用开关及渠道auto_ban交集；当前没有通用重试宿主，retry_times诚实为0。

本域管理写在提交后await共享AuditWriter的best-effort。成功手动事件沿源显式白名单，`changed_fields`比较Go Update重读后的真实配置，不记录所有body键；失败/未显式埋点写操作沿Go generic fallback，HTTP200业务false不会记success。入场actor名称/角色仅用于admin_info，普通operation不自动复制PAT token_ref；请求模板固定，绝不记录key、raw、密文、配置、源码或原错误。只有实际写URL且旧raw指针仍unknown的legacy更新无法证明旧Go指针，此时记录generic而不猜变更参数。审计故障不撤回已提交操作，也不自动重发。

Go依据为固定`f7561205e2b0da1ce72b885cd917b8baf07ffac0`的router/channel-router.go、controller/channel.go、model/channel.go及relaykit/dto/channel_settings.go。`test/fixtures/go-channel-permissions-golden.json`来自32个实际生产classifier观察与4个真实UpdateChannel失败观察，附source/harness/vectors摘要；harness保存在相邻`channel-permissions-go-golden_test.go.txt`。在只读源归档副本中将该文件复制到controller同package，重建cases的name/input为`/audit/vectors.json`，指定生产controller GoFiles加该测试执行；无网络、独立SQLite、未启动main或AdminAuth router。它不能冒充49个Go声明入口全量运行，也不能冒充真实厂商验证。Nest补充随机PG/真实HTTP验证27宿主权限、锁等待线性化、写回抑制/改写、取消与审计去敏。
