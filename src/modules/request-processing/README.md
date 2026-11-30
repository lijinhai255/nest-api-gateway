# Request processing

与Go `/api/request_plugin/instances`、`/dry_run` 对齐。管理员可读实例绑定，config始终为null；root可保存完整有序列表并执行真实dryrun。配置沿用加密Go选项 `request_plugin_setting.instances`，单次保存全部校验成功后原子提交，版本并发变化409，错误不回显服务密钥。

默认值、enum/required/type/范围/数组/unknown-property和正则验证在有CPU/堆界限的QuickJS中运行，随后执行实际插件validateConfig。关键词原始文本只保存在加密设置中，stage得到Go的count/longest视图，utils.keywords在隔离词表匹配。关闭或删除插件的disabled实例可保留，enabled实例必须具备当前真实能力。

计划按Go全局→组→绑定渠道作用域稳定去重；models同时匹配原名称和连续尾部 `@key:value` 剥离后的base，真实名称中其它@保留。plugin_scope使用已确认与当前声明的交集，扩大声明不会自动扩大覆盖范围。一次请求固定实例/有效源码快照；disabled override使用registry.effective得到工厂回退。late ingress只运行早期没有覆盖的实例。

阶段顺序为ingress、request、late ingress、outbound、egress，可选whole reply检查。JSON Patch支持RFC6902六种操作，拒绝原型路径/非法索引/超深/超量；effects按实例原子应用。ingress禁止改model/stream，outbound禁止改Go价格字段及Nest已预留max-token预算；egress只读。header.patch不能改认证/身份/连接头。失败按meta.optional决定继续或停止，记录只保留路径、类型、长度、计数，不记录原文/头值/配置/throw。

目前实际支持原始request-filter、request-redact、auto-reasoning和同能力的自定义transform。媒体文档抽取、重新编码、utils.fetch审核、paramOverride DSL、report捕获和流式reply hold/协议帧适配尚未接入；不宣称为完整Go媒体/网络宿主。whole reply验证UTF-16 span并用Go的`***`遮盖，不能直接用于SSE。

## Relay接口

导入RequestProcessingModule，注入RequestProcessingService。

- `prepare(input)`：服务端传format/path/model/group/body/user，可传已验证modifierEffort；返回固定快照RequestPluginPlan。
- `plan.run(stage, body?, channel?, late=false)`：channel为{id,type,bound:string[]}；早期ingress无渠道，选中渠道后late ingress，再outbound、egress。每次必须检查rejected/failed；只有通过才可继续出站。
- `plan.result()`：累计Go形状步骤、body、业务headers、reasoning_effort与去敏record。
- `plan.reply(完整text,channel?)`：仅完整文本，不处理流式帧；rejected/failed时不得向客户端发布内容。

宿主模型修饰符/legacy suffix完整解析与协议推理字段转换仍由Relay适配器负责，并通过modifierEffort提供；此模块不擅自改写对外模型或绕过账务预留。

测试使用随机PG schema及无网络原始builtin执行，覆盖加密/越权、实际脱敏与过滤、关键词、作用域交集、late ingress、回复遮盖、optional失败、JSON原型/预算/头保护和原子回滚。
