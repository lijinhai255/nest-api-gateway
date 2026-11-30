# Live Log Identity Snapshot Plan

**Goal:** 用户/Key重命名不能改变已经接纳请求的日志名称或筛选，覆盖文本、Playground和异步任务。

**Source timing:** Go middleware/auth.go:361/716在认证接纳时写username/token_name到请求context；model/log.go:304/366读取该context/TokenName参数记录错误/消费日志，不在结算时重查当前名称。

**Architecture:** ReservationInput.logIdentity可由内部编排传入认证admission时名字（ApiKeys.authenticate返回非秘密keyName）；在任何await之前克隆，不能来自HTTP body。旧直接调用才在reserve原用户/Key额度锁内读取实际名称。以ledger.usage.log_identity持久保存预留期名字；首次finalize同事务转存usage_logs.source_username/source_token_name，ledger.usage仍保留既有最终用量格式。没有预留占位日志、新迁移、价格快照改动或第二数据源。pending/reconcile不更新source列。Root负责Usage查询：hist OR source_username非空时两名字均取source，否则旧live行fallback当前join；新Playground/空Key名保持空字符串。

- [x] 合成PG测试先RED，覆盖结算前/后重命名、原名/新名筛选与导出、Playground/空Key名。
- [x] Billing最小实现冻结及首次转存，任务UUID幂等重试不重读覆盖。
- [x] pending→reconcile/重复终态、事务失败回滚、旧live fallback与历史行回归。
- [x] 独立容器编译、真实PG新旧finance回归，资金数值不变，仅自有文件提交。

## Verification evidence

2026-11-30：旧ApiKeys返回缺keyName先观察undefined红灯；新合成PG快照套件在source_username空/ledger缺快照处RED，修正fixture现有非空Key约束及历史必填列后重现纯功能RED。实现后新套件8/8、原billing-pricing/task-billing/api-keys共30/30通过；独立容器tsc与本地typecheck exit0。真实SQL验证Root预接CASE的原名筛选/导出、Playground及显式空token名、pending/退款/任务权威对账、旧live fallback与原hist快照。文本实际4quota、任务175000quota，余额/used/计数与原规则一致；无新迁移或预留占位日志，未触Go/业务库。
