# 任务宿主计价合同

`PricingService.quoteTask` 接受服务端规范化的 `TaskQuoteInput`，从真实 `PRICING_PLUGIN_SOURCE` 查到完全匹配的 key / version / sourceHash / 模型与启用状态，再读取当前加密价格选项。客户端不能直接提交价格、Schema、计费事实上限或源码 pin。插件 `extractUsage` 只是候选事实，宿主需从已验证的规范请求确认它们；`facts` 不应混入 promptChars、width 等诊断属性而无意产生 legacy 倍率。

`TaskPriceSnapshot.kind` 强制为 `task`。其中保存固定源码、模型对应 Schema、白名单 `submissionFacts`、每个 `u()` 依赖的范围、是否必须完成用量、固定价标志与冻结费用。恢复、重启、插件升级之后，结算不重新读取当前插件或价格。

原版任务计价与文本不同：

- legacy ModelPrice 按 `price * 500000 * group` 浮点计算后先截断，再乘提交事实中所有正数倍率并再次截断。零倍率不使已有价格免费；显式 ModelPrice=0 才是真正免费。按次完成后不使用返回token重新计算费用。
- 插件专属表达式先按 `plugin::原名`、`plugin::映射名` 查找，再考虑原模型/映射模型的表达式模式；选中表达式后不能回退按次价。任务公式不能包含聊天token、image_count或fixed()，`u()` 是声明事实，结果单位为美元，`round(cost * 500000 * group)`，只缩放一次。
- u() 的数值字段需要宿主可证明 min/max，字符串/布尔值需要允许值集合；校验Schema、范围和已知提交事实。预算用区间覆盖内部最大值及不同分支，无法证明上界、除法可能为零或预算溢出时出站前拒绝。预算保守上取整，最终费用按Go原规则结算。
- ratio-only 兼容路径需要宿主声明最终token上限，不能套用文本按次价。完成时接受明确白名单原生 totalTokens / completionTokens / upstreamUnits；未返回实际计数时按原版保留提交估算价。

数字事实保留 Go 的非负小数（credit单位），count上限128、通用/时长上限3600、token/credit上限int32。字符串只接受Schema枚举，未知字段和凭证不会保存。完成事实与提交事实合并；超出预留边界、缺少必需完成钩子事实或用量损坏进入pending，不能自动退为零费用。常量和无完成钩子的公式可使用已验证提交事实。原Go进程环境中的 TaskPricePatches、没有Schema的任意扩展倍率和厂商自定义最终quota回调不作为已完成的通用宿主能力。

宿主需要同事务写入任务：

```ts
const quote = await pricing.quoteTask(serverInput);
await database.transaction(async (client) => {
  const reservation = await billing.reserveTask({
    requestId, userId, keyId, channelId, model,
    amount: quote.amount, priceSnapshot: quote.snapshot,
    groupName: quote.snapshot.group,
  }, client);
  // 在同一个client INSERT实际job；抛错时预留与job一起回滚。
});
```

`reserveTask` 用任务UUID事务锁串行化重试；身份、组、预算、完整快照不同返回409，完全相同不重复扣款。宿主应先读取已存在任务，避免管理员改价之后用同UUID重新报价。传入client必须属于活动QueryRunner，Billing不会创建第二个连接或嵌套事务。

终态在同一client调用 `finalizeTask(requestId, 'success'|'failure'|'uncertain', facts, elapsedMs, client)` 后更新job状态。明确未发送或真实厂商失败才可failure退款；已发送但结果不明必须uncertain保留预算。暂时轮询错误继续调度，不能错误终结资金状态。历史任务不调用reserveTask、不派发、不重扣。

已经进入pending且后来取得权威终态的任务，由宿主调用 `reconcileTask(requestId, outcome, facts, elapsedMs, evidence, client)`。这不是HTTP公开入口；evidence必须由同一Runtime验证固定job/source、已保存的upstream_task_id、完整2xx查询响应及原生解析器SUCCESS/FAILURE后创建。证据包括固定pin、厂商任务ID的SHA256、完整响应SHA256、终态、HTTP状态和服务端观测毫秒；类型不是密码学证明，Billing信任宿主并再次检查pin/状态，禁止直接透传客户端JSON。网络错误、404、5xx、非终态不得构造证据。

对账锁原ledger和既有pending日志，不修改原reservation/价格，更新同一条日志而不追加重复记录。相同已结终态幂等，冲突终态409；已退款永远不得再扣费。首个可信终态在余额溢出/用量异常时也保留，后续反向结果被拒绝；同向修复在资金条件满足后可重试。未知厂商任务ID不能自动查询/对账，需宿主可靠查证恢复映射，禁止重发POST。日志清理必须保留reserved/pending账本所需的日志证据。

文本 `reserve/finalize` 与任务 `reserveTask/finalizeTask` 拒绝交叉使用。任务日志用 `is_task`、`usage_facts` 表示真实非token计量；不会伪造文本token。新任务不需要额外迁移，价格和事实保存在014增加的JSON列。
