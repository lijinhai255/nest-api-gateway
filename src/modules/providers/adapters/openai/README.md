# OpenAI 适配器

当前宿主实现 Chat Completions 的文本、函数工具和结构化输出；不包含 Responses 或工具执行。

- type=1（省略type的旧OpenAI调用同义）保留 `tools` / `tool_choice` / `parallel_tool_calls`，以及旧 `functions` / `function_call`。只支持 `type:function`；搜索、custom、MCP等厂商内置/外部工具没有执行宿主，明确拒绝。
- 消息支持 `tool` + `tool_call_id`、旧 `function` + `name` 结果，以及带 `tool_calls` / `function_call` 的 assistant `content:null` 或省略content。SDK重放的assistant `refusal:null|string`保留；网关不执行任何函数。
- `response_format` 支持 `text` / `json_object` / `json_schema`。被接受的schema保持JSON对象的属性顺序和数值/布尔/null语义，不解析引用，不做schema代码执行。`strict`支持省略、布尔和null；函数parameters支持省略/null；现代tools函数的顶层null按Go归一省略，legacy functions的RawMessage/null原样保留。上游拒绝或length截断按原协议返回，不伪造合格JSON。
- 每次最多128个函数声明/每条消息128个调用，名称匹配 `[a-zA-Z0-9_-]{1,64}`；schema最多32层/10000节点。声明、schema、工具结果均计入整个输入64KiB预算；最终系统提示和插件注入另在出站前重算。
- 其他3种已实现厂商（Gemini24/Zhipu26/Volc45）本片只保留既有文字协议；工具和response_format在预留/网络之前501，不能误当OpenAI透传。其旧文字映射/SSE/usage不受影响。

Relay原帧透传工具id/name/arguments碎片，SDK按choice和tool index自行拼接。宿主只持有有界短身份和参数字节计数，不复制储存整段参数；不重新序列化未被文本回复插件修改的帧。每个工具候选必须有真实finish_reason，且最后可信usage、`[DONE]`和物理EOF都到达才确认完成；`length`允许未闭合JSON参数。调用ID/函数名/arguments类型不合法、截断、取消或缺usage保持原不确定预算语义，错误文案不回显上游正文、参数、渠道密钥或URL。

现有请求/回复插件仍按Go文字合同处理 `content`；函数参数及reasoning不属于文字回复过滤覆盖范围，既不自动遮盖也不执行。结构化content若被管理员配置的文字插件改写，网关不承诺它仍符合客户schema。

协议依据固定Go `relaykit/dto/openai_request.go`、`relay/channel/openai/{adaptor.go,relay-openai.go,helper.go}`。Go `FunctionRequest.Parameters` / `ResponseFormat.JsonSchema` 是RawMessage，Node HTTP入口保留Nest默认解析及100KiB上限，同时启用rawBody保存原文。控制器只核对三处schema中的数字原文与实际JSON.stringify数字的十进制值：发生高精度小数舍入、非有限溢出或非零下溢到零时明确400；0.1/1.2300/1e0/-0等数值等价写法可通过。schema里的非安全整数也明确400，属于当前有意受限子集。原数字比较不构造巨大10次幂，且不检查普通message文本或任意metadata数字。内部直接JS对象调用没有原文，只按已有JS值检查。此片没有实现全链RawMessage透传，因此部分Go合法高精度schema明确拒绝，不能计为全量等价。工具arguments是原始字符串，包含数字时不作解析/舍入。

标准developer角色已在入口和Swagger支持，与原Go `GetSystemRoleName`/协议转换的developer合同一致；当前提取Playground消息编辑器仍只提供system/user/assistant三个角色，SDK可以提交developer。验证全部使用合成loopback HTTP，无真实厂商付费请求。

Go自定义function按次费（`tool_price_setting.prices`）尚未迁移。真实加密配置中只要存在任意正价custom override，所有OpenAI Chat在报价/预留/出站前501，包括未声明tools的请求，防止上游返回未声明带价函数时漏收；prefix规则也保守全拒，不按当前模型猜测。价格0、缺省空覆盖可继续真实token收费。Go内建seed名称（含只有prefix默认的google_search_grounded_prompt）及reserved web_fetch/code_execution/tool_search同名客户端functions不按这些宿主价收费，不被误封。坏JSON/非对象/非法价格503；坏密文或设置读取失败也不回退免费。三厂商旧文字不读取该新OpenAI能力限制。当前公开设置写入器明确不支持ToolPrice键（501），没有受支持的运行时写入该键的入口；能力固定于此请求准入读取，绝不持DB锁跨网络。后续实现ToolPrice写入口必须一并实现收费快照/预留和设置并发协议，不能仅解除设置guard。

Go RawMessage也保留schema属性顺序；JS会重新排序整数键并合并重复键。原文窄扫描对这些无法无损表示的schema明确400（如properties按2、1排列），不擅自改变；原序已符合JS枚举或普通属性名时继续通过。数字键本身并非全面禁止，__proto__/constructor等原有键保持自有属性。内部JS对象调用没有原文顺序，沿用其已表示的顺序。

现代parameters:null归一只发生在parseChat的出站深副本：原HTTP/early-ingress计费事实仍null，nested null和strict:null不变；内部JS对象若共享现代/旧声明引用，也不允许删掉legacy的null。其他omitempty字段不在此处泛化处理。
