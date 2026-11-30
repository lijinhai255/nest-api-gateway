# Admin User Security Pure Protocol Implementation Plan

> **For agentic workers:** 使用executing-plans逐步执行此独占片；Root统一授权整合/提交/发布，不能修改B宿主。

**Goal:** 让已实现TOTP与github/email宿主消费精确Go解析/层级/DTO/Unicode和float64纯协议，不新增任何认证或存储宿主。

**Architecture:** 只新增security/admin-user-security.protocol.ts；无Nest/Auth/DB DI、无任何网络或SQL；纯类型与错误供B宿主显式区分Go200、Context400和真实认证/存储错误。Go Unicode15固定表内嵌，不从test fixture运行时导入；IEEE754 bits精确有理数ties-even formatter仅给安全统计使用，不能接Billing。

**Tech Stack:** Node24/Nest12/TypeScript ESM、node:test、官方Go1.26.10禁网去敏golden。

## Global Constraints

- 固定产品base c31b6952a6d9ce6bf1017274d9dbcbb50a443a66；Go来源f7561205e2b0da1ce72b885cd917b8baf07ffac0；不改原Go。
- 唯一9owned：本plan、newprotocol、newunit、test/fixtures/go-admin-user-security-{golden.json,golden_test.go.txt,primitives.json,primitives_test.go.txt,stats-rounding.json,stats-rounding_test.go.txt}。
- B持Auth/Controller/TwoFactor/Github宿主/integrity/README；Root持装配/发布，A不碰任何既有产品、Core13、SQL、Billing、App或index。
- minAdmin及静态PAT scope由Auth宿主先行；纯target helper不得把权限失败映射为业务成功。
- 参数/target/proof顺序及未知/未实现provider边界按Root work/user-security-u5/root-implementation-contract.md与protocol-contract.md。
- 全部测试仅pure或临时合成schema；不发真实邮件/上游/OAuth，不stage/commit/push直到Root精准授权。

## Task 1：先归档来源与RED

- [x] Copy原Go35case、541float/21norm和16/1舍入JSON及三份harness到上述6fixture，原字节不改。
- [x] 新test/unit/admin-user-security.protocol.test.mjs先用dynamic import缺模块转assert，明确每个行为缺失；运行固定base+测试，保留真实RED，不以未编译整个工程当通过。
- [x] 精确11public functions和两个error/type接口按work合同写入唯一新protocol；不能在宿主平行实现。

## Task 2：纯协议实现/验证

- [x] 实现Atoi符号/安全整数与binding lexical→emptytype→zero顺序；scopecontext再做exact2fields/规范后UTF8<=32。
- [x] 内嵌官方Go Unicode15的1433simplelower/25space，保NEL/BOM、Sigma、İ与JSON surrogate替换；全部Unicode scalar对照固定Go数据。
- [x] 实现Root例外或严格高于target、Scoped missing专用错误/成功白名单；只BusinessError投影Go200，ContextError交Auth400。
- [x] 原bits解IEEE754→BigInt有理数乘10→ties-even→固定1位；Go541向量以及实际16/1响应全部通过，避免Intl/Math.round/toFixed。
- [x] 新unit全绿后通知B精确生产sha与稳定签名；B才能接真实host，不声称本纯文件代表U5路由已完成。

## Task 3：冻结/独审

- [x] 固定base+9owned fresh typecheck/build/newunit、相关pure回归与隔离smoke；不使用其它共享WIP当隐含依赖。
- [x] manifest逐SHA/live/archive比对；来源/计数/边界/失败记录写work报告，交Root/B独立review。
- [x] 独占纯层交Root整合宿主及完整Git验收，随ca8fbcd提交；未自行部署或增加其它provider功能。

## Go来源可重算与精确性

JSON/harness原样来自work/user-security-u5，官方golang:1.26.10-bookworm image sha256:93c9cc81d720d1ff82111b60a91820a263f3735a4dbb1efe189e63ec3a76e578，network none/env-i/GOPROXY off，原source archive SHA8ff6eb487f85d3bb94c496950f681be3b5c13a2fd00e99dbe5dac550f556472b。

35case controller源harness真实SQLite内存14leaf+父15/15；16/1另单leaf1/1；primitives另官方stdlib单leaf1/1，541 IEEE754 bits和21norm，不冒称后者执行完整proof服务。运行controller harness需固定source archive及模块cache：`mapfile -t files < <(go list -f '{{range .GoFiles}}controller/{{.}}{{"\n"}}{{end}}' ./controller)`后`go test -c -vet=off -p 1 -buildvcs=false "${files[@]}" controller/本归档harness.go`；输出目录/audit/output。primitives直接`go test -vet=off -count=1 -v primitives_test.go`，没有网关main/listen/数据库。

完整原JSON/harness SHA将与最终ownedmanifest一并公开给独立review；原Go目录和U4发布不变。产品runtime没有fixture文件读依赖。

## 已执行候选结果（hold，未提交）

固定c31源码归档+上述9路径、独立node_modules镜像，没有B宿主WIP依赖。先固定base fresh tsc0后新unit13项全部因实际无protocol模块失败（assert失败不是语法/fixture异常），随后实现11函数及表。新pure13/13、全Unicode scalar/Go541bits/21norm精确匹配；同基线精确9独立fresh npm typecheck/build0，含新pure13与稳定user-role/access-token/lifecycle10共23/23、0fail/skip；新随机schema隔离smoke5/5，OOMfalse。

本候选不接HTTP宿主，不把Go35controller记录或pure13单位测试当作实际U5 API已上线。B在自己的窗口接Auth/Controller/integrity并做真实PGHTTP；Root独立整合、审查、固定Git全量和发布。来源公式/GoUnicode数据只给安全管理协议，金融运算未改。

原TDD首个私有诊断曾显式指向未实现目录以观察import错误；该日志不作为最终RED。最终RED来自git archive c31+真实新tests/fixtures、原tsc exit0后的默认dist路径，13个真实assert失败；之后才创建产品protocol。所有证据和manifest保存在work/user-security-u5/protocol-*，无真实服务/账户/邮件/Go库修改。


Root最终35路径固定树`906bca522839648596eed8ec79ee424215650e3f`整轮501unit/16contract/880PGHTTP/5smoke全部通过，代码提交`ca8fbcd`。本批未部署；纯层不单独代表Passkey或其它未接宿主完成。
