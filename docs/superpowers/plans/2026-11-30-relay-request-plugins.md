# Relay Request Plugins Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Root已授权直接实施，独立业务提交后统一审查装配。

**Goal:** 让已保存的请求插件真正参与同步与流式聊天，拒绝/遮盖/业务头/推理强度可观察，并按真实物理完成用量结算。

**Architecture:** Relay持有单请求固定的RequestPluginPlan；Provider暴露实际wire请求的准备和一次性发送两个边界。请求四阶段全部在预留前结束，reply使用独立有界UTF16多实例流水线，响应解析器保持原上游usage副本与物理完成标志。

**Tech Stack:** NestJS12 ESM、Node24、现有TypeORM唯一PG池、原始Go QuickJS插件、本地HTTP协议样本。

## Global Constraints

- 只改src/modules/relay/**、providers/provider.service.ts及provider.options.ts、相关request-processing和协议测试；不改根app/index/main/package/worker、Billing钱包逻辑或历史迁移。
- 保留e792de8的legacy模型/隐私价格绑定/URL预检/取消监听/usage晚内容失效与[DONE]+EOF完整性规则。
- Source依据：Go relay/requestplugin/relay.go:312,343,354,382；pluginkit/v1.md:2541..2640；reply.go:releaseReply及eventFields。
- Go顺序：early ingress(client JSON) → 选渠道/映射 → request(client normalized summary) → 厂商转换 → late ingress → outbound → 渠道param override → readonly egress(final wire JSON) → host/协议/预算预检 →报价/预留 → 一次出站。
- 不支持的输入模态/预算字段/原生强度转换在出站与预留前明确失败；enabled而无法执行的适用实例不能静默略过。optional运行故障按Go回滚该实例并审计。
- 原始请求对象不变；最大输出不得大于初始已校验上限。Gemini guard覆盖generationConfig.maxOutputTokens/candidateCount，OpenAI guard覆盖n/stream/model/max tokens及价格字段。
- 物理完整JSON或最终[DONE]+EOF+可信最新usage之后，reply stop/failure也按原始usage结算；中途策略stop立即取消上游，无法确认费用则pending，绝不因为策略拦截退款。
- 只有UpstreamError.responseReceived=true才调用ChannelService.recordFailure；所有local policy在perf中ignored。
- 所有网络测试用localhost，不调用收费模型；PG仅专用随机schema。无新增migration。

## Task 1: Prepared wire request and ordered pre-dispatch hooks

**Files:** providers/provider.service.ts、provider.options.ts、relay/relay.service.ts、relay/relay.module.ts、relay/chat.input.ts、request-processing/request-plan.ts/types/service/effects、test/unit/relay-plugins.test.mjs、provider-parity.test.mjs及relay-lifecycle.test.mjs。

**Interfaces:**

```ts
interface PreparedCompletion {
 channel: ProviderChannel;
 body: Record<string, unknown>; // 最终厂商JSON，冻结前可由stage更新
 model: string; // mapped模型，仅用于固定路径及响应转换
 path: string; // 宿主固定协议路径
 stream: boolean;
}
ProviderService.prepare(channel, body): PreparedCompletion;
ProviderService.applyOverrides(prepared): PreparedCompletion;
ProviderService.completePrepared(prepared, signal?, headers?): Promise<Response>;
// 原complete(channel,body,signal)保留为prepare→override→completePrepared包装，渠道测试不变。
```

- [x] 写真实Relay失败测试：已配置request-filter拒绝时reserve/fetch均为0；本地504 responseReceived=false时不auto-ban；有HTTP401才记录厂商失败。
- [x] 独立编译work/relay-plugin-dist并运行，确认当前会发送被禁止文本/误调用recordFailure。
- [x] Provider分离映射/系统提示与最后param override，保留原完整complete wrapper。原生JSON字段映射明确，禁止将未知模态或超预算原生字段带出站。
- [x] Relay导入RequestProcessingModule并调用固定计划；按源码顺序执行，逐阶段检查rejected/failed。原始消息不重复注入；最终egress后对象就是报价和completePrepared发送的对象。
- [x] 真实HTTP样本断言阶段先后、映射/提示词一次、红action确实到达上游、业务头实际set/remove、认证头不可改、override最后生效、预算不增、原请求不变、Gemini原生cap拒绝、失载实例拒绝。
- [x] 运行provider旧协议+取消/预检/最终usage等root回归，完成第一独立业务提交。

## Task 2: Reply contract and nonstream delivery

**Files:** 新request-processing/reply-session.ts、reply-contract.ts，request-plan.ts，relay/reply-adapter.ts与response helpers，test/unit/reply-session.test.mjs、relay-plugins.test.mjs。

```ts
interface ReplyOutput { index: number; text: string; offset: number; final: boolean }
interface ReplyDecision { outputs: ReplyOutput[]; stopped: object|null; failed: object|null }
RequestPluginPlan.replySession(channel?): RequestReplySession;
RequestReplySession.push(outputs, stream): Promise<ReplyDecision>;
RequestReplySession.finish(): void; // 合并一次每实例去敏steps/record
```

- [x] 原始request-redact/request-filter非stream多choice输出测试先失败：完整文本应变***；命中reply策略为HTTP400 response_rejected，原usage仍settled；optional故障保持本实例前结果。
- [x] 严格验证pass/continue/stop与mask最多1024、hold0..8192、UTF16边界和声明输出index。重叠区间合并，跨hold边界的mask整体释放，surrogate pair向外取整。
- [x] 多实例按Go流水线读取上一个实例释放后的结果；pass跳过该实例后续调用；每实例持有每output窗口和已释放原输入offset。非stream每实例一次调用所有final outputs。
- [x] 物理JSON完整性与原usage先确认，随后才做reply交付。拒绝/故障取消交付，但不把已知收费变成退款或把***字符数当token。
- [x] 现有usage_logs.other JSON追加request_plugins和admin_info.request_plugins去敏计数/步骤，不存正文、值、头值或config。仅更新日志元数据，不改账务状态或余额。
- [x] 验证多choice、Unicode、源内容/usage不被原地修改及日志隐私。

## Task 3: Streaming hold, cancellation and billing boundaries

**Files:** 新relay/sse-reader.ts、relay/reply-adapter.ts，relay.service.ts，reply-session.ts，test/unit/relay-stream-plugins.test.mjs。

- [x] 先写跨TCP块/跨SSE帧敏感词与Unicode遮盖失败测试；不能通过客户端拼接得到敏感原文，且安全前缀在EOF之前实际流出。
- [x] 有界解析SSE：保持UTF8跨字节、单帧1MiB、总16MiB；对每choice content delta做持有/释放。按Go规则不检查reasoning/tool/refusal等其它字段，它们保持原序及原值。
- [x] 有文本持有时非文本业务事件按序排队；comment/ping立即透传。held释放文本进入同choice delta；finish/usage/DONE不可越过未释放文本，必要时写宿主标准delta。
- [x] 中途reply stop/必需hook失败立刻abort上游、结束为错误事件且不发[DONE]；无可信最终usage结pending，perf ignored。客户端断开同样不退费。
- [x] 完整DONE+EOF后先确认最新有效usage（晚内容仍使旧usage失效），再final flush；此时reply stop/失败必须按原始usage成功扣费，且阻止[DONE]/敏感尾部交付。
- [x] 补跨frame mask、hold/pass/optional回滚、多个实例与choice、surrogate、backpressure、stop前后物理完成、错误usage/尾数据/无DONE/取消及费用终态测试。
- [x] 独立业务提交与接口/行为文档。

## Task 4: Real application integration and regression

**Files:** test/integration/relay-plugins.test.mjs、request-processing/README.md、relay业务文档。

- [x] 真实PG随机schema写入实际加密实例/真实API Key/渠道/价格，HTTP fixture验证JSON/原生Gemini/SSE、策略拒绝/超额/取消、日志与余额同真实用量。
- [x] 使用授权独立verification容器与PG，先运行本批测试，再运行现有provider/relay/gateway/group/pricing等相关回归。不要把网络或tmpfs失败当成业务失败或成功。
- [x] 阅读diff核对SDK/Playground认证、原模型/分组、privacy binding、preflight/late usage与无自动重试未回退；request code中仅明确HTTP才auto-ban。
- [ ] Root/C独立review后确认交付，不自行push或部署，不夹带root015或TaskRuntime装配。

## Correctness batch verification

2026-11-30：独立`work/relay-plugin-dist`编译通过；13个相关unit文件共68/68通过，包括原Provider协议16项、生命周期4项、真实原始QuickJS源码、完整stage/JSON/SSE、UTF8/CRLF/取消EOF、入场名称快照与严格reasoning字段。真实PG测试使用自己的`nest-relay-plugins-verify`容器、verification-pg随机schema；冻结提交前最新11/11通过（16.8秒）。验证容器初次只读拷贝混入新Wallet关联导致启动元数据失败，恢复匹配HEAD的实体快照后重编译并完整重跑通过；未改生产实体或数据库。无收费厂商请求。

IPC优化不在此批：仅保留work中的红灯草案，未引入默认测试或生产实现。正确性批仍每hook新进程；下一批用每回复持久Node/WASM但每RPC全新QuickJS上下文，保持4槽、60秒总回复期限、5秒RPC、500ms CPU/32MiB堆与取消清理上限。
