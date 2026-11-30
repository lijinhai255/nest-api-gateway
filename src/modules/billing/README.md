# Billing 模块

价格、额度预留、扣费流水、结算与退额；金额使用整数最小单位或精确十进制。

`reserve` 是模型出站前唯一钱包预留入口。新调用方提供 `PricingService.quote` 返回的 `priceSnapshot` 和 `amount`，组从快照冻结到 `group_name`；旧整数 `inputRate/outputRate` 调用继续兼容。显式免费价允许预算0，也执行用户、Key归属/有效期/禁用/软删除检查，并产生真实账本和日志。

`finalize` 在事务锁下幂等结算，只读取账本价格快照，不重新读取管理员当前配置。明确失败退款；缺失/损坏用量、超预算或在途余额累加溢出进入 `pending` 并保留预留，不能伪造零费用。完成用量保存到 ledger.usage 与日志other.usage，白名单包括缓存读写、TTL、图像/音频/推理和预测token计数；未知凭证字符串、任意厂商对象与小数cost被丢弃，已知计数负数/非整数仍拒绝。

钱包与Key共享PostgreSQL事务/行锁。重复结束、并发结束及明确失败退款均只写一条用量日志；免费请求也增加真实成功请求计数。此模块不提供从客户端任意提交价格或修改账本的HTTP接口。

异步宿主使用 `reserveTask/finalizeTask` 并传同一活动 `SqlTransaction`，资金与job行一起提交/回滚。固定UUID按完整快照和身份幂等，冲突409；任务与文本尺度不能混用。`reconcileTask` 仅接受宿主验证的权威终态证据修复pending；锁住并更正原日志、不重发任务、不让已退款任务重新收费。详见计价模块的 `TASK_PRICING.md`。

兑换码与推广转入使用 `redeemWalletCode/transferAffiliateQuota`，由 `wallet-accounting.ts` 在同一数据源事务中完成资金、凭证和审计更新。它们写真实 `wallet_transactions`，不伪造模型预留；兑换 type1 日志保留 Go 的 quota=0，实际加款在资金事件和 other.credit_quota。任何容量/审计错误整笔回滚，推广转入保持历史推广收入不变。接口与未覆盖支付分支见 `../wallet/README.md`。
