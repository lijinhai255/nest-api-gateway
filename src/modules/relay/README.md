# Relay 模块

同步与流式请求编排：鉴权上下文、选渠道、参数转换、调用上游、返回结果与结算。

`chat.input.ts` 校验有界文字/函数工具请求；`chat.schema.ts`为SDK和Playground共用Swagger契约。`request-policy.ts`在实际出站前检查完整wire和输出上限；全部工具声明、schema、历史参数、工具结果、系统提示与插件注入共同参与UTF8字节预算。

`completion-protocol.ts`只检查工具回复的必要形状、choice/tool index分片、短身份及真实finish_reason，不执行工具，不要求被length截断的arguments是有效JSON。`relay.service.ts`继续使用原始usage、最终DONE与物理EOF决定是否可信结算；未完成请求保留预算，不伪造调用或成功终态。参数碎片在客户端按OpenAI SDK习惯拼接，宿主不另存完整工具输出。

`reply-adapter.ts`继续只对content执行文字回复插件；其余协议字段原样保留。工具参数不是文字插件的过滤范围。请求插件改写在wire预算前完成，但不改变早期ingress固定的计费表达式事实。原始HTTP对象不被渠道映射/系统提示/插件变更污染。

此片工具/response_format仅OpenAI渠道；Gemini、Zhipu、Volc既有文字/SSE适配保持，新协议明确501。多模态、Responses、厂商内置工具和任何外部函数执行不在本宿主范围。
