# U4 身份删除宿主实施计划

唯一要求：`work/user-delete-u4/implementation-contract.md`；基线 `7ebbb38ef2c993bbba1e317de6339918313af24b`。Go来源审计、实际4个leaf黄金沿同目录既有记录，不把纯model/controller叶子冒充完整HTTP router。

1. 只读复核三个入口与身份读写宿主；先新增真实HTTP RED矩阵，不改产品。Core签名由A在`core-contract.md`稳定后方可wiring，不写并行生命周期、不触030/App/Entity/Billing/Usage/TaskJob。
2. Core仅依DB/Authorization/纯锁。Host先真实认证/静态PAT scope、source Scoped/Unscoped层级/Root保护，再消费精确proof。以execute(input,recheck)交最小冻结credential，Auth只收窄assertSecurityActor参数类型，运行不变。
3. Users manage delete为soft/重复允许，hard path按严格层级且Scoped软目标先败；只映射core业务错误为Go200 false，真实凭证/proof/DB失败保留。原U3四动作和quota分支保持。
4. Auth self复用core soft，成功再clearCookie/no-store；Root用已有SECURITY_ACTION_FORBIDDEN，不降级factor/proof。去除Key软删差异。legacy security事件提交后best-effort，Go审计沿现producer，成功/失败与撤PAT事实准确。
5. 宿主公开身份查询排purged，包括Users全列表总数/分页/search/status=-1、详情、U3 Unscoped预读；用户名/邮箱/邀请码占用仍含soft，但不含purged。GitHub username ONCONFLICT对齐030 partial predicate；claims/兼容列/activeUser拒purged，保持原provider认证与MFA交易。
6. 三入口新合成HTTP用例覆盖role/proof优先级、重复soft、Key完整不变、hard真shred+金融tombstone/不泄露、旧凭证/flow不可恢复、身份重用与新ID、错误回滚/proof已消费、提交后审计故障。采用实际PG锁屏障；网络仅本地fixture，不真实OAuth/SMTP/推理。
7. Core显式稳定依赖包+自有精确路径做fresh编译/build/相关Auth/PAT/MFA/Recovery/GitHub/Users/finance回归及smoke，Root自己的账务/Job/读取片另验。冻结host manifest/archive、host-report，独立审查后仍holdstage/commit/push。

所有PG只操作随机schema的合成账户并finally清理，不读写原Go或业务比较库。保留不可变财务引用、归档/备份；硬删内部身份及Key金融tombstone与Go物理删除有明确存储差异，不称备份秘密已彻底擦除。未实现provider/Passkey等不算已撤销，不造restore/退款/第二次初始奖励。

## 必要 owner writer 收尾

真实PG屏障先证明旧refresh/proof/reset晚写，以及revokeSession/revokeOthers与Core user→session删除形成40P01；只对这些已证入口按namespace（reset）→当前user/原credential→session/proof写同池事务修复。原因素单次性、静态PAT scopes/原grant、60秒proof、Origin/sid/refresh绝对期限/重放以及session404/计数全部保留。logout/listSessions没有该审计FK环，不改。完整来源审计和原例日志保留work/user-delete-u4/host-owner-writer-audit.md；其它已有用户锁宿主只证明，不造另一套生命周期。

Root已明确self成功无论browser/PAT都ClearRefreshCookie；PAT只有expired Cookie、绝不签发新browser身份。正常Root403发生于proof门，Core后备Root错误仅映射来源业务200且失败不清Cookie。
