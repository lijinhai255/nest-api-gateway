# Providers 模块

厂商协议适配与适配器注册；不承担用户额度和渠道数据库管理。

当前提供 `ProviderService`，由 `ProvidersModule` 导出供 Relay 使用：

- `complete(channel, body, signal?)` 调用 OpenAI 兼容 `/chat/completions`，支持模型名映射、普通响应和原始 SSE，流式请求强制 `stream_options.include_usage=true`。
- `listModels(channel, signal?)` 调用 `/models`，最多读取 2 MiB，最多接受 10000 条候选记录，忽略空白、非字符串和超过 256 字符的 ID，保留首次出现的唯一 ID。
- `validateBaseUrl(baseUrl)` 要求 http/https、无认证信息/查询/片段，并精确匹配 `CHANNEL_ALLOWED_HOSTS` 逗号分隔的主机名；默认仅 `api.openai.com`。本地测试须显式加入 `127.0.0.1` 或 `localhost`。
- 出站仅发送服务端渠道密钥；不转发管理头或 Cookie，不跟随重定向，不重试。失败正文直接取消且不读取，错误只提供通用文案和 HTTP 状态。
- `UpstreamError.responseReceived` 只在明确收到非成功 HTTP 响应时为 true。网络失败、重定向错误和超时为 false，调用方不能据此假定上游没有消耗额度；计费策略由 Billing 决定。
- `UPSTREAM_TIMEOUT_MS` 默认 60000 毫秒，使用原生 AbortSignal，持续覆盖响应体和 SSE；可与客户端断开信号组合。流已返回后的读取中断由 Relay 关闭下游连接。

协议样本测试使用本地 Node HTTP 服务，不调用真实厂商、不消耗付费额度：构建后运行 `node --test test/unit/provider.test.mjs`。
