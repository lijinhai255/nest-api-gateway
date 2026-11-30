# API Key Auto 分组与默认模型编辑后续计划

> 片A已由Root明确授权执行；B/C仍仅计划，不开启Auto。前置 IP / 导入模型 pin 为 `6e8aa2c`；根装配、设置、资金、任务重试和前端分别由 Root 协调。默认注册 Key 的023片由其他协作者独立推进，不混入本计划的实现提交。

## 已核对的来源合同与片A开始前缺口

| 主题 | 当前 Go 来源及规则 | 当前 Nest / 后续缺口 |
| --- | --- | --- |
| 模型锁定 | `middleware/distributor.go:53` 只在需要选渠道时精确比较 default_model；不是缺省补全 | `6e8aa2c` 已执行导入 pin；非空新增/改变仍501，保留值/清空兼容 |
| 模型选项 | `controller/model.go:234–267` 合并启用组模型，过滤 HasModelBillingConfig 和模型限制，排序去重 | `ApiKeysService.policyModels` 只取具体组启用渠道，不过滤价格；controller不接model_limit，auto_group仍501 |
| 有计费配置 | `relay/helper/price.go:281–292`：按Go匹配规则有ModelPrice，或GetModelRatio成功，或tiered_expr且表达式非空 | 必须与现有Pricing配置解析复用，不能用纯Nest legacy演示价假装Go配置。`GetModelRatio`在SelfUseModeEnabled时允许37.5回退，需单独保护这个来源分支；配置存在性与表达式执行有效性不要混为一个假成功条件 |
| 默认模型写入 | `controller/token.go:151–168,406–410,542–554` 验证默认模型属于允许列表；更新遗漏保留、空串清空；模型限制/组/Auto集合改变也重验旧pin | 需完整复现校验后再移除当前501；仅改默认字段却不重验权限缩小时会留下不可用或越权配置 |
| Auto候选接口 | `controller/token.go:240–249` 返回当前用户过滤的完整全局顺序和MaxTokenAutoGroups | 当前仍固定groups=['default']/max_count=1；应实时读取，不伪装支持 |
| Auto默认配置 | `setting/auto_group.go` 默认AutoGroups=['default']、MaxTokenAutoGroups=5、DefaultUseAutoGroup=false；max为正整数 | group-policy已有全局过滤，但缺MaxTokenAutoGroups/每Key快照；Root设置需协调新增/支持这些真实keys，无第二配置源 |
| 每Key Auto顺序 | `service/group.go:73–107` 当前权限过滤→去重→当前数量上限；自定义列表不因全局Auto列表变化而消失；过滤为空不得回退全局 | 当前auto组/非空auto_groups认证501，未实现路由 |
| 继承与遗漏 | `tokenAutoGroupsInput.UnmarshalJSON`；更新遗漏保留旧列表，null/[]清空为继承；非auto清列表并关cross_group_retry | 不能把遗漏、显式空继承、损坏存储都变成同一个空数组。来源SetupContextForToken：存储JSON损坏形成显式空上下文，必须拒绝路由；空串/合法[]继承全局 |
| 数量上限 | `service/group_auto_groups_test.go`：继承全局列表不受每Key上限裁剪；每Key先过滤再裁剪 | 不能把max_count直接slice全局列表，不能从被撤销的自定义列表自动退回全局 |
| 首次选组 | `service/channel_select.go:123–202` 按候选顺序找模型/渠道；某组无渠道或查找失败可找下一组 | 当前ChannelService.select只接受一个具体组；Models.assertGroup明确拒绝auto |
| 跨组重试 | 初始无渠道fallback并不受cross_group_retry限制；该标志参与已出站后组内重试计数/RetryTimes/优先级和下一组推进 | 当前Relay与任务保持单次出站；不得只删501或简单循环fetch就宣称Go重试兼容 |
| 最终计费组 | `service/tiered_settle.go:202–236` 在每次实际尝试前更新组倍率，并追加更高预算；免费转收费也须先预留 | 当前报价/账本/插件上下文均只持一个具体组。Auto必须固定实际组，再报价与预留；后续重试资金规则另片审查 |

## 下一片 A：具体组可计费模型选择器与 default_model CRUD

目标：补齐可审核的默认模型编辑能力，不开启Auto网络路由、不改变资金。

建议文件：ApiKeys域新增项目策略helper；`api-keys.input.ts/service.ts/controller.ts/module.ts`；专属unit/HTTP测试和模块README。按需要引入现有PricingModule，先确认依赖图，无新根全局provider、无新迁移。

1. 先写红灯：policy-models排除禁用渠道、无权组和无计费配置模型；处理重复model_limit查询参数；SelfUseMode、模型别名/修饰符的Go语义分别有样本。
2. 从同一服务端配置快照解析具体组权限、启用模型、Go价格存在性和模型限制。选择器不可把客户端价格或缓存前端列表作为授权依据。模型限制选择器按Go `getProjectAllowedModels` 规则；推理的 `TokenModelLimitAllows` 另有exact/wildcard/routing归一规则，需保留来源区分，不把pin本身做宽松归一。
3. 新建/改变非空pin只接受该真实允许列表内模型。更新遗漏保留、空串清除；组/限制变更触发对保留pin重验；status_only不覆盖策略。Go管理API不合法选择为HTTP200/success:false，需与既有Nest错误信封分支明确对照，不能默默统一成200成功。
4. PG/HTTP：允许两模型但pin仅一模型；非法/禁用/无价/其他组选择失败；并发禁用/改策略的事务边界；他人Key与只读计数不可写；旧IP安全检查、导入pin与空默认值继续回归。
5. 保持Auto写入501。`/v1/project-policy`等新项目发现端点单列后续契约，不附带冒充已实现。

## 下一片 B：Auto纯策略、CRUD和首次顺序选组

目标：只完成首次选组和查无渠道时的候选fallback；已出站失败的跨组重试留C片并继续明确501。

建议文件：ApiKeys独立Auto解析helper/CRUD/候选接口；`infrastructure/settings/group-policy.ts`由Root协调；Channel选择及Relay/Task admission由对应所有者协调。Root设置统一加密options；无需变更原始迁移中已有auto_groups/cross_group_retry列。

1. 原Go合同golden：全局顺序、去重、特殊组增删/所属组、无倍率过滤、root无绕过；每Key自定义顺序先权限过滤再当前上限，撤权为空不回退；全局继承不受上限裁剪。合法[]/null与遗漏更新、损坏JSON分开测试。
2. HTTP候选接口返回完整过滤全局列表和真实max_count；policy-models合并请求Auto候选，排序去重并沿用A片价格/限制校验；auto本身不可成为实际候选，防递归。
3. 认证返回请求组auto及固定候选快照；具体组仍按当前策略。初次渠道选择按候选顺序、每组现有最高优先级/权重规则。实际选中组必须继续授权，查无匹配不能被当作无限制回落任意组。
4. 报价、账本、用量日志、性能、真实插件early/late上下文使用组的时序先对照Go attemptCall，并新增group-scope hooks回归。最终倍率必须来自实际选中组而不是字符串auto或用户组。
5. 真实HTTP/PG：首组无模型选第二组、首组有模型不可跳去更便宜组、无候选/全撤权拒绝且无账本/上游；零倍率→收费候选必须先预留，余额不足不可出站。Task只提交一次；相同UUID即使配置顺序改变也复用原任务，不二次预留/改已受理路由。
6. `cross_group_retry=true`继续501。DefaultUseAutoGroup=true默认注册令牌必须等本片真正支持后才解除023片guard；不能先签发不可用Auto Key然后报告注册完全可用。

## 后续 C：出站失败重试与完整错误契约

必须独立资金审查：组内优先级耗尽、RetryTimes、cross_group_retry推进、源错误是否可重试、客户端取消/未知受理不可重发、project default_model强制single attempt、旧任务租约迟到/幂等、跨组补预算/退款/终态只结算一次。不得用轮询或fetch循环代替durable账务合同。

另记既有差异：当前ApiKeys.authenticate把禁用用户与其他凭证失败合在JOIN过滤后401；Go TokenAuth查到有效Key后对禁用用户返回403（middleware/auth.go:647–650）。这是6e8aa2c之前已存在的差异；后续错误契约片应补用户禁用/Key禁用/到期/软删/DB故障的真实HTTP对照，不能在本片悄改错误分类。现有任务读取的model_limits也应按具体Go路由另核对，不能把“跳过default_model pin”误解为跳过全部模型权限；Go legacy video读取存在按已存任务恢复OriginModelName的分支。

## 023默认注册令牌的并行边界（仅来源记录）

Go `common/init.go`的GENERATE_DEFAULT_TOKEN默认false；`controller/user.go:302–328`在密码注册后签发48位alnum裸key，name按用户名本地化，created/accessed为当前秒，expired=-1、remain=500000且unlimited=true、模型限制false、allow_user_quota_query=true，组默认空继承；DefaultUseAutoGroup=true时才写auto。该Key预算字段不是用户钱包充值。023协作者已在独立样本验证其48位Key可用、owner掩码/reveal，并已只读复验6e8aa2c空IP/pin兼容；其正式提交/根注册与Auto放开仍由Root独立验收，不计入本片已完成声明。

## 片A本地完成记录（等待Root统一推送/发布）

实现只涉及ApiKeys域、Pricing配置存在性纯导出，以及Root明确允许的RelayController `GET /v1/models`过滤接线。没有新增迁移/根provider/依赖，没有修改出站/报价/结算/插件或Root装配。

- `policy-models`具体组实时授权；省略/空组继承当前用户组；无权具体组返回空数组；支持重复`model_limit`/CSV和显式空限制，Go字节排序。启用渠道模型必须有Go计费配置：显式0价格/倍率有效，SelfUseMode的缺省倍率有效，有限价格别名和非空tiered表达式按存在性处理。不会在选择器执行表达式，也不把不支持协议变成已实现厂商。
- 非空default_model创建/显式更新，以及组/模型限制变更后的保留pin均重验上述交集。遗漏pin保留、空串清空；不合法选择HTTP200/success:false，Swagger明确声明业务失败。管理写事务采用设置锁→当前actor/用户→本人Key→渠道共享锁，避免过时身份、组或渠道状态校验。
- 推理模型限制保留Go exact/FormatMatching/Routing顺序；项目/SDK列表只有exact/Routing。pin仍strict exact，原始任务decoder模型、IP/代理边界不变。内部身份仅白名单保存四项非秘密模型设置。
- 默认黑名单/真实effort ID与Claude/Gemini开关受支持；自定义thinking blacklist `re:`尚缺有界Go RE2执行器。需要fallback时明确501，exact命中可用；不使用Node无界正则冒充Go。Auto、跨组重试、用户额度查询、新项目发现端点仍未实现。`auto-groups`固定响应仍是已知后续差距，不代表Auto路由能力。

TDD证据：原实现的具体组/计费pin HTTP10/10红灯；新实现HTTP10/10绿灯。SDK别名列表另测旧exact过滤红灯后修复。最终新增会话撤销竞态后，片A HTTP/PG11/11；纯策略/IP8/8；六个相关HTTP/PG文件共62/62（片A11、IP8、原Key13、身份6、持久任务13、Relay插件11）。独立TypeScript编译成功，构建目录`work/key-project-policy/dist`，没有写共享dist。真实PG全部随机schema位于自有隔离容器，无付费请求。日志在`work/key-project-policy/{http-red,alias-http-red,unit-final,pg-green-final,typecheck-final}.log`。

旧测试调整是来源契约收紧：原Key选择器fixture补显式Go定价；导入身份fixture分别断言“显式pin字段触发重验失败”和“遗漏pin仅改名保留”。Root自己的创建前后钱包快照断言已保留。原禁用用户401/Go403差异仍未更改。
