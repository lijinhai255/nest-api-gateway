# Billing 模块

价格、额度预留、扣费流水、结算与退额；金额使用整数最小单位或精确十进制。

`reserve` 是模型出站前唯一钱包预留入口。新调用方提供 `PricingService.quote` 返回的 `priceSnapshot` 和 `amount`，组从快照冻结到 `group_name`；旧整数 `inputRate/outputRate` 调用继续兼容。显式免费价允许预算0，也执行用户、Key归属/有效期/禁用/软删除检查，并产生真实账本和日志。

`finalize` 在事务锁下幂等结算，只读取账本价格快照，不重新读取管理员当前配置。明确失败退款；缺失/损坏用量、超预算或在途余额累加溢出进入 `pending` 并保留预留，不能伪造零费用。完成用量保存到 ledger.usage 与日志other.usage，白名单包括缓存读写、TTL、图像/音频/推理和预测token计数；未知凭证字符串、任意厂商对象与小数cost被丢弃，已知计数负数/非整数仍拒绝。

钱包与Key共享PostgreSQL事务/行锁。重复结束、并发结束及明确失败退款均只写一条用量日志；免费请求也增加真实成功请求计数。此模块不提供从客户端任意提交价格或修改账本的HTTP接口。

异步宿主使用 `reserveTask/finalizeTask` 并传同一活动 `SqlTransaction`，资金与job行一起提交/回滚。固定UUID按完整快照和身份幂等，冲突409；任务与文本尺度不能混用。`reconcileTask` 仅接受宿主验证的权威终态证据修复pending；锁住并更正原日志、不重发任务、不让已退款任务重新收费。详见计价模块的 `TASK_PRICING.md`。

兑换码与推广转入使用 `redeemWalletCode/transferAffiliateQuota`，由 `wallet-accounting.ts` 在同一数据源事务中完成资金、凭证和审计更新。它们写真实 `wallet_transactions`，不伪造模型预留；兑换 type1 日志保留 Go 的 quota=0，实际加款在资金事件和 other.credit_quota。任何容量/审计错误整笔回滚，推广转入保持历史推广收入不变。接口与未覆盖支付分支见 `../wallet/README.md`。

账户创建使用 `readAccountCreationPolicy(client,secrets)` 与 `applyAccountCreationCredits(input,client,secrets)`，必须复用创建账户的活动QueryRunner。前者在邮箱/身份行锁之前取得共享Go设置锁；后者只检查已持锁，不在actor之后再等待全局锁。新账户先插入quota0，基额、受邀者奖励、邀请人推广余额/历史/计数、资金收据及type4系统日志同事务提交。基额不受compliance gate限制；邀请两种奖励要求confirmed=true且v1，并按正数独立发放，只有邀请人奖励正数才增加aff_count。停用邀请人仍按Go允许，软删不允许；注册查邀请码时先删除已提交按无邀请，锁定后删除则等本次创建完成。

022收据按new_user_id唯一，资金事件按creation_id/kind唯一。完全相同的内部重试在取得资金锁前返回原收据，策略变化不重算；不同UUID/入口/actor/inviter冲突409。仅正金额产生钱包事件，匿名`system_policy`的actor_id必须NULL；管理员创建保留真实actor。邀请人奖励只增加affiliate资产、不增加其wallet，原兑换/推广转入约束保留。type4日志quota0、无聊天request_id，并关联真实wallet事件，金额及Go翻译消息保存在事件和日志说明。金额/计数用BigInt和MAX_SAFE保护；后续日志、验证码消费等故障也必须让宿主回滚所有奖励和新用户。

当前仅接入密码注册及既有root创建普通用户入口；Root setup额度策略未改变，OAuth/WeChat真实创建宿主、委派管理员与默认Key生成未据此宣称已实现。GENERATE_DEFAULT_TOKEN=true继续明确501。Root还需注册022实体、更新WalletTransaction元数据与解除设置非零guard后才可完成整批发布；历史导入不创建收据、不重发额度。
