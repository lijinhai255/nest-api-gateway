# Bounded reply plugin IPC implementation plan

> **For agentic workers:** 使用executing-plans逐项实施；Root已明确授权本独立优化批，不与已冻结15ae527正确性批混交。

**Goal:** 同一回复复用Node/WASM加载成本，每RPC仍新建并销毁QuickJS runtime/context。

**Architecture:** 保留一次性执行入口；共享纯解释器函数供NDJSON会话runner调用。父进程按单RPC串行协议、4槽共享容量、5秒RPC与60秒总生命周期管理子进程，取消立即kill并等待close释放；ReplySession惰性创建并在finally关闭。

**Tech Stack:** Node24 child_process、现有quickjs-emscripten0.32.0；无新依赖、迁移、Node桥或网络权限。

## Global constraints

- 32MiB QuickJS heap、256KiB stack、500ms CPU、源码8MiB、RPC输入12MiB、输出4MiB；环境仅LANG。
- 同一回复所有实例/choice共享一个串行子进程，每次调用完整隔离；不保留插件全局或可信凭证。
- 仅改plugins/runtime、RequestPlan/ReplySession的transport生命周期与Relay finally；不改收费/路由/根装配。
- 任意退出、超时、非法协议、取消都不能使待调用永久悬挂或泄漏4槽；本批复跑前批JSON/SSE真实账务。

## Task 1: Shared executor and bounded transport

- [x] 先写真实IPC6项失败测试，确认openSession不存在及runner未实现；红灯草案置work避免冻结批默认glob失败。
- [x] 抽出isolated-execution.ts纯解释器、保留原stdin单次runner，新增isolated-session-runner.ts按行有限协议。
- [x] 新IsolatedPluginSession按序号验证单个结果，错误分类不回显JS异常；PluginEngineService.openSession(signal?)共享4槽。
- [x] 真进程测试复用PID、隔离全局、CPU/heap/output、模块/eval/async限制、OS退出、5秒watchdog、60秒总期限、取消容量与非法协议。

## Task 2: Reply lifecycle and regression

- [x] Plan.replySession(channel?,signal?)惰性打开transport；dryrun wrapper和真实Relay所有结束路径等待close。
- [x] 在真实SSE长回复中断言复用而非每32UTF16重新spawn；取消/策略停止/完整EOF策略拒绝费用保持原语义。
- [x] 独立编译、unit、真实PG随机schema，隔离容器512MiB记录峰值与OOM结果；不宣称多租户安全审计。
- [x] 独立审查和精准提交，不夹带Root其它WIP、不push。

依据：[QuickJS官方文档](https://github.com/justjake/quickjs-emscripten)说明getQuickJS缓存WASM模块、每context独立global/runtime管理堆；实际已安装包dist确认singletonPromise，复用只发生在可信Node宿主加载层。

## Verification

独立work/relay-ipc-dist最终fresh编译后本地相关87/87通过（包含c8211a3 Gemini4项、c99ecf6 Go计费来源4项、共享槽P2两项）；新IPC7项与实际Relay2项包括相同PID200次执行、每次全新全局、真实OS退出、总期限/RPCwatchdog、4槽和取消、真实错误序号协议关闭。旧Provider16、Relay取消4、SSE及请求合同全部回归。

授权独立验证容器中26/26通过：真实PG Relay11、旧实例/配置/dryrun6、IPC7与Relay transport2；无收费请求，随机schema完成清理。独立512MiB/0.8CPU容器四会话4MiB临时字符串样本4/4成功，峰值163831808B（约156MiB）；20MiB样本全部有界拒绝，峰值234717184B（约224MiB）；8MiB+busy样本1成功3有界拒绝。所有样本OOMKilled=false/restart0，关闭全部会话后共享槽为0；own memory容器已停止。不将样本当作生产吞吐或恶意插件安全承诺，无业务凭证/原始输出写入记录。

独立审查C确认的唯一IPC P2已关闭：原一次性execute的Promise早拒不得在OS close之前归还容量。真实4子进程watchdog复现先红running0/unclosed4，修复后running4/unclosed4、额外会话503且无第5spawn，实际close后可再admit；同步spawn throw立即归还。C独立fresh编译与16/16复验通过，无其它已确认P1/P2。

最终独立容器36/36通过（真实PG Relay11、旧dryrun6、IPC/session/transport/容量及两项财务来源回归19），39.7秒；随机schema完成清理，没有真实付费模型调用。最终本地fresh tsc与87/87通过，10.49秒。Root已明确放行本批15文件精准提交，后续等待根整体冻结，不继续写新特性。
