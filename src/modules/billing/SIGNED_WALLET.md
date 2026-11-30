# 025 有符号钱包与人工调整

固定源：Go `model/user_quota_adjustment.go`、`controller/user_quota.go`、`model/token.go`、`middleware/auth.go`、`relay/request_billing.go` 及 `setting/quota_setting.go`。这是静态源码对照与合成PG验收，不代表完整Go审计或所有计费宿主已经实现。

`users.quota` 和 `wallet_transactions.balance_before/after` 允许 `[-9007199254740991,9007199254740991]`。费用、预留、Key余额、used、请求计数、affiliate余额与历史仍非负。新账户先插入0，022正奖励和024固定Root100M规则不放宽。只新增025，不改已应用001/021/022/024，不重导真实快照。

人工额度通过 `BillingService.adjustUserWallet`，没有聊天预留。顺序为内部operation advisory锁 → actor/target按稳定ID预锁 → 同Tx重验实际认证 → 角色层级和软删检查 → 精确BigInt计算 → 实际UPDATE RETURNING核对 → journal逐字段核对 → 提交。unchanged override成功且记journal。内部同operationId精确重试返回原收据；HTTP每次生成新operationId和独立服务器trace，不接受客户端幂等猜测。管理员启停等未迁移管理仍Root/proof或501。

人工journal与余额强原子；展示type1充值日志和操作者 `security_audit_events` 按Go在提交后分别best effort。日志失败不能把已经提交的钱报告成失败，也不自动重试发钱。recipient日志quota=0、request_id=NULL、manual_adjustment_id关联journal、source_request_id=服务端trace、ip空。other保存Go op/admin_info；操作者显示名/角色由真实认证admission冻结，当前锁内角色仍决定资金权限；资金时点target_username与日志写入时点source_username各自冻结。失败审计只保存固定reason，不推测from/to或泄露数据库异常。现有security_audit_events只是本地投影，未据此宣称完整Go audit查询/导出宿主。

预留后管理员可把钱包改为负数。之后结算、失败退额及可信任务对账应准确增加退款，结果仍负也正常；安全整数溢出、未知用量或超预算仍pending，原快照与reservation不变。兑换和affiliate转入允许部分偿还债务，实际RETURNING不守恒则整笔回滚。inviter奖励只增加非负affiliate资产，即使其wallet负数也允许，022原有三路径RETURNING保障保留。

新预留对admission严格验证四字段形状、Go/legacy来源及最终价格分类；不能只设置freeModel=true把正价格或默认预耗改成免费。缺失admission的旧内部快照严格检查钱包，不重新解释已持久账本终态。免费判定见Pricing README。普通Key认证覆盖所有模型与任务GET：limited<=0拒绝，expiry只在小于当前整秒时过期；正常认证CAS状态3/4，discovery无状态写，专用readonly允许过期/耗尽但不允许显式禁用/IP/owner异常。route-bound签名artifact另走能力授权。未注册专用只读HTTP路由不计为实现。

合成验收入口：`manual-quota.test.mjs`、`signed-wallet.test.mjs`、`signed-wallet-import.test.mjs`，以及受影响Users/Key/价格/任务/兑换/注册奖励回归。验证包括负数导入与全字段compare、ORM/serialize保留符号、双向边界、并发减额、相反actor锁顺序、等待中凭证撤销、HTTP与内部重试区别、触发器NULL/改写回滚、后提交投影失败仍成功、任务pending只结算一次、模型/任务/产物GET与独立签名下载。

根装配另需注册ManualQuotaAdjustmentEntity、UsageLogEntity.manual_adjustment_id关联与非chat trace投影，并接Settings免费开关。根装配已完成，并用实际AppModule做关联、opaque trace、空名冻结、隐藏IP/管理员信息与NDJSON回归；详细证据见docs/verification.md。
