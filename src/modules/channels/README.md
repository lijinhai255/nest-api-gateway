# Channels 模块

上游渠道、凭证引用、模型支持范围、分组、优先级、权重与健康状态。

当前支持 New API 控制台的单渠道 CRUD、分页/搜索、手动启停、模型辅助查询和带单次 proof 的密钥查看。仅支持 OpenAI 兼容 type=1、default 分组、每渠道一把密钥。

凭证使用 `SecretsService` 加密后写入 `key_ciphertext`，普通列表和详情固定返回 `********`。`payload` 只保存校验后的模型映射、测试模型、标签、备注及 auto_ban，不保存原始请求或密钥。更新省略或清空 key 时保留已有密文。

`ChannelService.select(model,group)` 每次查询启用渠道，并按 priority 降序、id 升序选择，不跨组、不重试。`listModels(group='default')` 从启用渠道的 `TEXT[]` 模型字段得到去重列表，不依赖模型价格表。

状态 0 是手动禁用，1 是启用，2 是自动禁用。auto_ban 默认 1；Relay 在明确收到上游 401/403 时调用 `recordFailure`，仅此时自动禁用该渠道。网络失败、超时、429 和 5xx 不会触发自动禁用；root 可通过状态接口重新启用。手动状态接口只接受 0/1。

实时模型发现调用上游 `/models`。渠道测试会发出 `max_tokens=8` 的非流式聊天请求，使用真实响应校验和实际耗时，可能消耗厂商额度。上游失败只返回去敏的 502，不报告伪造成功。

非空 header/param/status-code 覆盖、自定义代理、TLS 跳过校验、插件、协议转换、加权路由、多密钥、其他厂商/分组等当前未实现能力返回 501；不静默忽略客户端安全设置。部署主机白名单与请求/流超时由 Providers 统一执行。

OpenAPI 在 `/docs` 中列出实际鉴权、请求字段与响应结构。协议集成测试使用随机 PostgreSQL schema 和本地 Node HTTP 样本，不调用真实厂商：构建后运行 `node --env-file=.env --test test/integration/channels.test.mjs`。
