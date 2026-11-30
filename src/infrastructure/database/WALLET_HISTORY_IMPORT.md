# Go 钱包历史导入

`GoSnapshotImporter.import/verify` 为 `redemptions`、`top_ups` 增加原生历史映射；仅接收受保护快照的服务端/CLI入口，不提供 HTTP 上传。不访问 Go 数据库，不触发支付回调或重新发放信用额。

| 来源 | 保留字段 | 目标附加状态 |
|---|---|---|
| redemptions | id、user_id、name、status、quota、created_time、redeemed_time、expired_time、used_user_id、deleted_at | key→SHA256 key_hash + AES-GCM key_ciphertext；use_generation=0 |
| top_ups | id、user_id、amount、money、trade_no、payment_method、payment_provider、create_time、complete_time、status | is_historical=true |

兑换码 `count` 是 Go 请求临时字段，不作为持久字段；来源原行仍完整进入加密 `go_source_rows`。0或已删除的历史发行人/使用人/订单 owner 不伪造成新账号。缺省 `payment_provider` 保留空字符串。旧快照没有这两个表时仍按空数组处理，不补造历史。

导入持有既有导入事务锁，并锁定钱包三表。任一目标钱包表非空均拒绝整体导入；非法整数、非有限/负数 money、重复订单号/代码或数据库约束失败整批回滚。两类原生ID序列推进到来源最大ID之后。PostgreSQL序列本身不保证失败事务回滚计数，但成功重试会按最终已导入最大ID重新定位，不覆盖历史ID。

`compare` 检查全部显式映射字段、实际ID/行数、解密后的key、独立hash、软删、generation和历史标记；错误只返回表/字段/ID。money保留来源Go float64的序列化数值，落PG NUMERIC；核对使用规范十进制文本，不能用 Number()吞掉低有效位变化。原有用户余额、used_quota、request_count、推广额度保持来源值；这些历史不会生成 wallet_transactions、billing_ledger、新充值日志或有效会话。

启用历史码之后由现有钱包接口处理真实新兑换；已用码不会在导入时重新使用。历史订单 success 仅是展示终态，不进入任务队列或支付完成逻辑。未知状态或超出当前迁移约束的来源数据明确失败，不能静默重写为成功或任意兜底状态。

`test/integration/go-snapshot-wallet.test.mjs` 使用合成非空Go样本和随机schema，覆盖四种订单状态、0/缺失owner、软删、密文、所有字段漂移、小数/指数金额和低于JS精度的NUMERIC漂移、末尾核对失败回滚、非空保护与ID序列；同时回归既有 `go-import.test.mjs`，确认旧快照和历史任务hydrate兼容。真实源当前两个表为0的结论由主任务掌握，本测试不会读取私有快照。
