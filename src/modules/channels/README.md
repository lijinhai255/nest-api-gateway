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
