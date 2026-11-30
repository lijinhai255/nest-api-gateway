# OpenAI tools and structured output implementation plan

> **For agentic workers:** Use executing-plans to implement this plan task-by-task. Parent has already authorized inline TDD and requires a frozen review package with no commit.

**Goal:** Forward bounded Chat Completions function tools and structured response formats through the existing OpenAI text host, for JSON and SSE, without executing tools.

**Architecture:** A pure OpenAI request helper validates text/tool messages, declarations, selections, and response formats. A separate reply helper validates and accumulates tool identities and argument fragments for terminal integrity while the original SSE remains unchanged. Relay retains its existing cancellation, usage, plugin, and financial orchestration.

**Tech Stack:** NestJS 12, TypeScript, Node.js 24, native HTTP synthetic fixtures, node:test.

## Global constraints

- No Auth/Users/Settings/App/index/SQL/Billing/Pricing-engine or OAuth edits. Parent explicitly authorized main.ts rawBody:true and schema-number controller check after source review.
- Only OpenAI type 1 (including omitted legacy type) gains these protocols. Gemini 24, Zhipu 26, and VolcEngine 45 reject them explicitly before reserve/network; their existing text paths remain intact.
- No user tool execution, multimodal input, Responses, custom/built-in paid tools, or fabricated vendor compatibility.
- All request text, tool declarations/schema/results and injected wire fields count toward the existing 64 KiB input boundary. Existing immutable early-ingress pricing facts remain unchanged.
- JSON schemas are data: preserve property order and values; never resolve refs or run schema code. Argument strings need not themselves parse as JSON (upstream may truncate/refuse).
- Keep raw tool fragments, finish reasons, refusal fields and usage. Do not synthesize calls, usage or a successful terminal.
- No real upstream requests. Tests use loopback fixtures and observable financial boundaries; final freeze holds commit.

## Fixed Go evidence

- `relaykit/dto/openai_request.go:15-25,29-60,415-445,497-510`: response formats, tools/tool_choice/parallel_tool_calls, functions/function_call, nullable assistant content, tool-call id and messages.
- `relaykit/dto/openai_request.go:258-285`: replayed call arguments and function declarations participate in prompt accounting.
- `relay/channel/openai/adaptor.go:253` and `relay/channel/openai/relay-openai.go:123-193`: OpenAI wire passthrough, real terminal/usage handling. `relay/channel/openai/helper.go:123-139` includes function names/arguments in output facts.
- This slice follows the existing host's stricter bounded text and trustworthy-usage policy; it does not claim every Go DTO dialect or Go usage fallback.

### Task 1: Request protocol and budget

**Files:** Create `src/modules/providers/adapters/openai/chat-protocol.ts`; modify `src/modules/relay/chat.input.ts`, `src/modules/relay/request-policy.ts`, `src/modules/providers/provider.service.ts`; create `test/unit/openai-chat-input.test.mjs`.

**Interfaces:** `validateChatMessages(value:unknown):Record<string,unknown>[]`; `validateChatExtensions(body:Record<string,unknown>):void`; `assertChatCapabilities(type:number|undefined,body:Record<string,unknown>):void`. Helpers validate without modifying caller JSON. Existing `parseChat` return shape is unchanged.

- [x] RED: parse SDK tool loop with assistant `content:null`, two call ids, tool results, named tool choice and strict schemas; expect preserved cloned body and budget greater than declaration/schema bytes. Legacy functions/function_call loop must also pass. Existing parser rejects these.
- [x] RED: local HTTP Provider receives exact function/schema fields and only host Authorization; other three types throw 501 without a call. Direct `completePrepared` cannot bypass the capability check.
- [x] Implement bounded structural validation, deep JSON schema limits and complete input accounting. Final wire validation reuses all client extensions, including those inserted by plugins/channel format overrides.
- [x] GREEN: run new cases plus existing chat/provider/prepared/parity tests. Add malformed/oversize/unknown-tool/unsupported-modality cases without printing user strings.

### Task 2: Reply integrity

**Files:** Create `src/modules/relay/completion-protocol.ts`; modify `src/modules/relay/relay.service.ts`; create `test/unit/openai-completion-protocol.test.mjs`.

**Interfaces:** `validateCompletionTools(body:Record<string,unknown>):void`; `ToolStreamState.observe(event:Record<string,unknown>):void`; `ToolStreamState.finalize():void`. These methods inspect bounded tool calls, never rewrite frames or evaluate arguments.

- [x] RED: tool SSE with usage+DONE but no per-choice terminal must retain uncertain billing and suppress DONE. Existing Relay accepts it. Reject conflicting call identity/type, duplicate indexes, malformed fields, and tool data after terminal with a generic error.
- [x] RED: malformed nonstream tool call cannot become a successful completion. Existing Relay only checks choices array.
- [x] Implement per-choice/per-tool fragment state, bounded id/name/arguments, legacy function_call tracking, and terminal validation only for tool-bearing choices. `length`/`content_filter` remain valid truncation terminals; arguments are not parsed or rewritten.
- [x] GREEN: valid fragmented/interleaved tools can be reconstructed by SDK-style concatenation exactly; original usage survives, earlier usage is invalidated by later argument tokens, physical EOF/DONE/cancellation keep current semantics.

### Task 3: Integrated synthetic HTTP and regression

**Files:** Create `test/unit/openai-tools-relay.test.mjs`; update `src/modules/providers/adapters/openai/README.md`, `src/modules/relay/README.md`; this plan records the final evidence.

- [x] RED/GREEN: actual Provider plus Relay uses a loopback HTTP server for normal JSON and fragmented UTF-8 SSE tool replies, second-round tool result requests, JSON object/schema formats, immutable early-ingress quote facts, and actual final-wire budget.
- [x] Verify original text, client cancellation, stream failure, request/reply plugin behavior and all four provider text adapters. Text-only reply hooks continue to inspect content only; tool arguments remain unmodified and explicitly outside their text policy coverage.
- [x] Run fresh typecheck/build and relevant unit suite with Node24. No PG change is involved; existing finance boundaries are observed, not replaced by simulated money calculations.
- [x] Freeze only owned paths and hashes, report exact base and evidence to Root, request independent review via Root coordination, and hold commit.

## Evidence and limits

- Baseline owned package: cc342781ec7090e43f37d8fd7d33c5bc95081504 + 15 explicit paths in work/openai-tools.files. Root/C WIP excluded from the independent verification tree.
- Initial request RED: 5/5 failed on tools/functions/response_format whitelist and missing non-OpenAI guard. Reply RED: 5/5 failed, including actual Relay falsely settling tool streams without finish and malformed synchronous arguments. SDK refusal replay also reproduced RED before narrow compatibility. Swagger absent helper reproduced RED.
- Initial isolated typecheck/build and complete unit suite: 250/250 passed; four-provider/Relay/plugin focused regression: 47/47 passed. Numeric guard and developer contract follow-up requires final fresh run below.
- Go parameters and json_schema are RawMessage. Reject unsafe integers/nonfinite schema values; ordinary JSON decimals/booleans/null preserve parsed semantics. Nest rawBody:true preserves the default parser/size limit. A narrow raw-number helper compares original numeric lexemes only inside tools/functions parameters and response schema, rejecting any decimal value changed by serialization; no broad raw-message pass-through is claimed. Tool arguments remain unparsed strings.
- Go supports developer; the extracted Playground editor exposes only user/assistant/system, so developer is available to SDK clients without a frontend change. Legacy functions/function_call are retained as bounded SDK compatibility; no user function is executed.

### Authorized raw-number follow-up

**Files:** `src/main.ts` (only rawBody:true); new `src/modules/providers/adapters/openai/schema-numbers.ts`; controller validation before Relay; new `test/unit/openai-schema-numbers.test.mjs`. Total explicit package: 18 paths.

- [x] Read installed Nest option and express adapter: rawBody only adds parser verify callback, keeping default limits and parsed req.body.
- [x] RED: real rawBody HTTP previously accepted 1.0000000000000001 before Relay; helper was absent.
- [x] GREEN: Node24 reviver context.source plus decimal normalization rejects changed values only in schema; 0.1/1.2300/1e0/-0 preserve numeric equivalence, huge exponents never expand into a power of ten. SDK/PG raw HTTP tests also cover unsafe odd integers and default 120KiB rejection before Relay.
- [x] Fresh isolated typecheck/build/full unit/contracts and dedicated synthetic PG smoke after main option change.

## Final verification

- Exact isolated base cc342781 + 18 owned paths: fresh `npm run typecheck`, `npm run build`, 254/254 unit and 16/16 compatibility contracts; no failures/skips. This excludes Root/C worktree changes.
- Dedicated container `nest-openai-tools-verification` on the existing synthetic verification network: fresh typecheck/build and 5/5 isolated startup smoke checks with a fresh random schema. No Go or business database operation; no real provider request.
- Focused new protocol/HTTP tests: 23 cases within the 254, including high precision raw HTTP rejection, both SDK/Playground entrypoints, legacy function schema, equivalent decimal spelling, default size limit, schema/property semantics, real tool JSON/SSE, usage freshness, plugin text-only behavior and cancellation.
- Hold commit. Frozen manifest and tar live under `work/openai-tools.*`; parent coordinates independent review and final integration. No Auth/Users/Settings/App/index/SQL/Billing/Pricing-engine file modified by this slice.

## Independent review and custom-tool financial guard (v2)

- Reviewer reproduced synchronous finish_reason array false-success (Go DTO string rejects arrays); strict typeof + actualRelay/pure malformed-type RED/GREEN added. Input role/format/selector arrays similarly rejected explicitly.
- Reviewer reproduced RawMessage numeric-property reorder. A separate schema-key-order scanner checks only accepted schema paths in already parsed raw JSON; duplicates or JS-reordered object keys return400 before Relay. Normal property order and escaped/prototype-like keys remain data.
- Root required a fail-closed Go custom function tariff boundary: `ToolPricingPolicyService` reads actual encrypted options before quote/reserve/dispatch, with no optional production injection. Any positive custom override globally rejects OpenAI Chat501, including undeclared result names and other-model prefixes;0/builtin-seed/reserved rules pass. Invalid encrypted maps reject503; corrupt ciphertext/failed reads never become empty free config.
- Real synthetic PG RED: old pipeline accepted positive tariffs and malformed maps200. Real PG GREEN:5/5 including money+ledger unchanged on rejects, actual upstream token charge5 on permitted0/builtin same-name cases, and corruption no dispatch. Two older JS fixture constructors explicitly supply their known-empty external policy boundary; productionNest always resolves the actual service.
- Public Settings normalizeOption currently rejects ToolPrice as unknown501, so no supported runtime API may enable it after admission. A future write/fee host must introduce consistent pricing snapshots/reservation and concurrency policy; this guard is not represented as full Go tool-fee migration.
- Final v2 frozen package must supersede the original18-path3215 manifest without overwriting its review evidence.

## Final v2 evidence (supersedes v1 counts)

- Explicit package25 paths; basecc342781 only, no Root/C/Auth WIP. Fresh typecheck/build;260/260 unit (29 new protocol/policy cases),16/16 contracts, zero failures/skips.
- Dedicated synthetic container fresh typecheck/build;23/23 PG/HTTP across new encrypted tool-price policy and existing group/Relay plugin finance/privacy/usage/cancel paths. Builtin-name function response is actual upstream web_search with token charge5, not a config-only assertion.
- Following the25 source tree,5/5 random-schema bootstrap/Swagger/auth/Worker/invalid-port smoke passed. No real provider/Go/business DB traffic.
- Original18 manifest3215 remains review evidence; final25 hash is in work/openai-tools-v2.sha256 and freeze JSON. Independent review requested on v2; no stage/commit/push or production change.

## Go modern null compatibility (v3, same25 paths)

- Root approved the exact Go FunctionRequest.UnmarshalJSON rule: modern tools[].function.parameters:null becomes omitted in the outgoing clone only. Legacy functions RawMessage, nested null and strict:null stay unchanged. No other omitempty rule is generalized.
- Dedicated parse+actual Relay/localHTTP RED both showed null still on wire; GREEN proves it is omitted while early ingress/raw quote facts and original input remain null. An internal shared-object alias RED also proved modern deletion must isolate its function declaration to avoid deleting legacy parameters; GREEN preserves both contracts.

## Final v3 verification

- Same25 paths, basecc342781; fresh isolated typecheck/build263/263 unit (32 new cases) +16/16 contracts.
- Final v3 source independently copied to the dedicated synthetic container: fresh typecheck/build,23/23 PG/HTTP group+tool-policy+Relay-plugin tests,5/5 startup smoke, no failures/skips.
- Source stopped; original v1/v2 artifacts retained. Final manifest work/openai-tools-v3.sha256; no stage/commit/push. Reviewer will recheck modern-null delta after its v2 P1/P2 closure.


## Root production assembly verification

3f98e47已精确提交25路径，并经独立复核关闭终态类型、RawMessage重排与现代null差异。Root把`openai-tool-pricing.test.mjs`改用实际AppModule与rawBody捕获，保持真实加密设置/额度账本/loopback provider，不再只用RelayModule的合成Host。冻结树e4646dea7bdc3879af55476f0ba8da828050abf9仅基于3f98e47加此fixture，fresh typecheck/build、21项真实PG/HTTP（tool policy/GitHub根装配/Key usage/manual wallet）及5启动烟测全部通过，0失败/跳过。fixture blob2bc9d3e017774752e27362132f8d98cbd31931c8已核对冻结树。

工具按次收费、任意RawMessage词法保真、多模态及其它厂商工具协议仍未完成。正价custom工具费必须在预留/出站前拒绝，不能把本切片当全量工具计费或全Go转发完成。当前公开版本86ccbef仍不含本切片，待下次统一发布。
