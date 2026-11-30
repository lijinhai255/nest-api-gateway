# Providers 模块

厂商协议适配与适配器注册；不承担用户额度和渠道数据库管理。

当前提供 `ProviderService`，由 `ProvidersModule` 导出供 Relay 使用：

- `complete(channel,body,signal?)`依据type调用真实厂商协议，返回现有Relay可读取的OpenAI JSON/SSE。OpenAI/Volc流请求强制include_usage，Zhipu沿用原生最终usage，Gemini将原生metadata转换为usage。
- 四种Go渠道文本适配：1 OpenAI、24 Gemini原生generateContent/streamGenerateContent（x-goog-api-key）、26 Zhipu v4、45 VolcEngine（含bot路径与coding-plan前缀）。Gemini结果转换成OpenAI JSON/SSE，真实thoughts计入completion tokens，缺usage不估造，截断未结束不补[DONE]。
- 源配置中的参数thinking.disabled和operations.delete会实际执行；模型映射/系统提示词同样作用于出站副本。命名glm/doubao coding-plan解析为Go常量的真实API前缀，仍检查主机白名单。
- `listModels(channel, signal?)` 调用厂商对应模型路径，每页最多2MiB；Gemini最多10页并拒绝重复pageToken；总计最多10000个模型ID。普通单页与原接口保持一致，忽略空白、非字符串或过长ID，保留首次出现顺序。
- `validateBaseUrl(baseUrl)`要求HTTP(S)、无认证信息/查询/片段，精确匹配`CHANNEL_ALLOWED_HOSTS`。默认白名单为四种厂商及Go命名套餐使用的官方主机；显式环境配置会覆盖默认值。本地地址必须显式加入；调用方提供的查询始终拒绝，原生协议pageToken/alt参数仅由适配器构造。
- 出站仅发送服务端渠道密钥；不转发管理头或 Cookie，不跟随重定向，不重试。失败正文直接取消且不读取，错误只提供通用文案和 HTTP 状态。
- `UpstreamError.responseReceived` 只在明确收到非成功 HTTP 响应时为 true。网络失败、重定向错误和超时为 false，调用方不能据此假定上游没有消耗额度；计费策略由 Billing 决定。
- `UPSTREAM_TIMEOUT_MS` 默认 60000 毫秒，使用原生 AbortSignal，持续覆盖响应体和 SSE；可与客户端断开信号组合。流已返回后的读取中断由 Relay 关闭下游连接。

协议样本测试使用本地 Node HTTP 服务，不调用真实厂商、不消耗付费额度：构建后运行 `node --test test/unit/provider.test.mjs`。
