# Request processing

与Go `/api/request_plugin/instances`、`/dry_run` 对齐。管理员可读实例绑定，config始终为null；root可保存完整有序列表并执行真实dryrun。配置沿用加密Go选项 `request_plugin_setting.instances`，单次保存全部校验成功后原子提交，版本并发变化409，错误不回显服务密钥。

默认值、enum/required/type/范围/数组/unknown-property和正则验证在有CPU/堆界限的QuickJS中运行，随后执行实际插件validateConfig。关键词原始文本只保存在加密设置中，stage得到Go的count/longest视图，utils.keywords在隔离词表匹配。关闭或删除插件的disabled实例可保留，enabled实例必须具备当前真实能力。

计划按Go全局→组→绑定渠道作用域稳定去重；models同时匹配原名称和连续尾部 `@key:value` 剥离后的base，真实名称中其它@保留。plugin_scope使用已确认与当前声明的交集，扩大声明不会自动扩大覆盖范围。一次请求固定实例/有效源码快照；disabled override使用registry.effective得到工厂回退。late ingress只运行早期没有覆盖的实例。

真实Relay顺序为早期ingress→选渠道/模型映射与系统提示注入一次→request→厂商协议转换→late ingress→outbound→渠道参数覆盖→只读egress→最终URL/字段/预算预检→按最终wire上界及early ingress计费参数报价与预留→一次出站。JSON Patch支持RFC6902六种操作，拒绝原型路径/非法索引/超深/超量；effects按实例原子应用。ingress禁止改model/stream，outbound禁止改Go价格字段及Nest已预留max-token预算；egress只读。header.patch不能改认证/身份/连接头。失败按meta.optional决定继续或停止，记录只保留路径、类型、长度、计数，不记录原文/头值/配置/throw。

目前实际支持原始request-filter、request-redact、auto-reasoning和同能力的自定义transform。媒体文档抽取、重新编码、utils.fetch审核、paramOverride DSL、report捕获尚未接入；相关未支持输入在预留/出站前拒绝。真实JSON和OpenAI SSE reply验证UTF-16 span并用Go的`***`遮盖，多实例读取上一个实例的释放结果；每choice首块立即检查，后续32个UTF16单位或final再检查，hold最多8192单位。安全前缀可在EOF前交付，业务metadata等待持有窗口，comment/ping立即透传。reasoning/tool/refusal等非content字段按Go保持原值，不宣称其经过文本审查。

## Relay接口

导入RequestProcessingModule，注入RequestProcessingService。

- `prepare(input)`：服务端传format/path/model/group/body/user，可传已验证modifierEffort；返回固定快照RequestPluginPlan。
- `plan.run(stage, body?, channel?, late=false)`：channel为{id,type,bound:string[]}；早期ingress无渠道，选中渠道后late ingress，再outbound、egress。每次必须检查rejected/failed；只有通过才可继续出站。
- `plan.result()`：累计Go形状步骤、body、业务headers、reasoning_effort与去敏record。
- `plan.replySession(channel?)`：固定实例后提供有界多choice流水线，`push`/`flush`/`finish`由JSON或SSE适配器调用；`plan.reply`是whole-text dryrun包装。
- `record(requestId,plan)`：仅向既有usage log合并去敏public/admin步骤，不保存原文、配置、头值或throw，不改变财务结果。

宿主模型修饰符/legacy suffix完整解析与协议推理字段转换仍由Relay适配器负责，并通过modifierEffort提供；此模块不擅自改写对外模型或绕过账务预留。

测试使用随机PG schema及无网络原始builtin执行，覆盖加密/越权、实际脱敏与过滤、关键词、作用域交集、late ingress、回复遮盖、optional失败、JSON原型/预算/头保护和原子回滚。

## 完整性与费用

JSON已完整读取，或SSE已收到最终`[DONE]`、真实EOF及最新有效原始usage时，费用按未被插件修改的usage结算。之后reply stop/必需hook失败仍收费并阻止交付；中途停止立即取消上游，未知费用保持pending，不能因策略拒绝退款。晚内容使早usage候选失效；取消不能伪装成EOF。SSE单帧最多1MiB UTF8、总16MiB，回复队列/持有各最多2MiB、最多64个choice。每次hook使用全新QuickJS runtime/context；同一回复惰性复用独立Node/WASM宿主，4槽共享容量、60秒回复总期限、5秒RPC及取消清理见`../plugins/runtime/README.md`。

渠道保存request_plugins时先取Go选项事务锁再取渠道行锁，检查当前实例ID存在及输入边界；原Go允许以后删除已绑定实例，因此运行时缺失/disabled插件按Go跳过，不新增永久引用约束。enabled但本节点没有实现的适用宿主能力明确失败。

非空finish_reason按Go立即把该choice交给final检查；若此时stop且尚未读取最终usage/DONE/EOF，则账务pending。无显式finish的输出仅在物理终态确认后final flush，此时策略stop仍按真实usage收费。

价格表达式param读取validated raw JSON经early ingress后的独立快照，保留缺省stream/max_tokens和group字段存在性；header读取入场首值/trim。request/late/outbound/模型映射/native转换不修改这些事实，最终wire仍负责全部预算与模态校验。初始parseChat支持范围先验不扩大。

U2绑定读取必须先当前Admin(10)和静态`task_plugin:bind` PAT scope，再在同池 `GO shared → policy shared → 当前actor/credential` 交易检查当前user的`task_plugin.bind`。默认Admin没有此权限，显式授予后才可读；非Root返回config:null，未知外层属性按Go typed Instance丢弃，不能借其泄漏私有配置。保存/调试仍Root，绑定权限不开放实例修改。Root保存的有界schema/QuickJS校验在锁外完成，提交时 `GO exclusive → policy shared → plugin → 当前Root actor/credential` 复核原凭证和真实源码hash，再写入加密选项并回读核对；失败整体回滚。管理写提交后使用共享AuditWriter generic fallback，保留真实false/status且不记录实例config。干运行不持这些交易锁跨QuickJS执行。
