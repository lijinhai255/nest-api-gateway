# Account creation financial slice

## Scope and fixed source

Go基线`f7561205e2b0da1ce72b885cd917b8baf07ffac0`，只读核对`controller/user.go:217–334/1000–1069`、`model/user.go:543–550/675–787`、`controller/oauth.go:479–576`、`controller/wechat.go:77–91`、`controller/setup.go:46–104`。

本批只实现022金融入口、同事务收据/事件、密码注册与现有root创建普通账户接线。默认Key继续501；Root setup不改；OAuth/WeChat无真实创建宿主、委派管理员proof/授权、默认Key/auto组均不计完成。Root发行候选先仅取HEAD，不纳本批WIP；待Root当前提交后才单独提交本批。

## Source contract and deliberate atomicity

- `QuotaForNewUser`在Go Insert/InsertWithTx直接赋给新用户，不受邀请gate影响；密码/admin/OAuth/WeChat新建都使用，已有账号登录/绑定不补发。
- 邀请码原始字符串精确匹配、排除软删、不排除停用；无效/空码不是注册失败。Root/admin创建不接受邀请字段。
- confirmed=true且terms=v1后，正QuotaForInvitee增加新用户钱包；正QuotaForInviter分别增加邀请人aff_quota/aff_history并aff_count+1。两分支独立；inviter奖励0绝不增加计数。零奖励修复独立commit5259292。
- Go奖励日志/入金在创建提交后且错误被忽略，默认Key更晚插入。本项目按授权改为创建/奖励/日志/验证消费单一事务，任何故障全回滚，避免源部分成功/幽灵日志。
- 金额单位500000/USD，全部非负安全整数；BigInt检查钱包合计、affiliate/history/count溢出，不截断/猜成0。
- Root setup源Go直接DB.Create固定100M，与上述路径无关；本批不改变Nest setup。

## Files and ownership

本批：022、billing/account-creation-accounting.ts/types.ts/entity.ts、BillingService两个新增委托、RecoveryService/Module/policy窄接、UsersService/Module窄接、独立两PG测试及旧account-recovery单条非零断言更新、Billing README和本计划。

Root下一批：App/index/Entity注册、WalletTransaction actor_kind/creation_id/history/count/nullable actor元数据、UsageLog walletref type1/4注释、Settings非零guard解除与安全验证、公开status/Swagger/全局能力说明。未完成这些不宣称整批发布就绪。

## Implementation checkpoints

- [x] 初始RED：真实独立Node24容器断言Billing创建入口缺失；HTTP注册非零501/admin实际余额0分别观察失败。
- [x] 022复用wallet_transactions，保留原redemption/affiliate_transfer完整字段配对与资产方向约束；新signup/invitee为wallet+，inviter为affiliate+且wallet不变。
- [x] account_creation_receipts用户唯一；冻结策略/来源/真实actor/inviter；每kind事件唯一。匿名system_policy actor=NULL，不伪造root。
- [x] 固定锁顺序GO shared→email/verification→既有actor/inviter→新用户；helper不新取全局锁，先读原收据精确返回，再稳定ID锁用户并复查。无独立奖励库、无假chat reservation。
- [x] Recovery默认allowBillingRewards=false纯策略guard保留，仅已装配入口传true；GENERATE_DEFAULT_TOKEN继续501。
- [x] 新用户先quota0、资金全经Billing同Tx、管理员返回最新真实余额。
- [x] 真实PG验证gate/独立正数分支、冻结重试/冲突、普通/MAX_SAFE、角色变化、并发、后段日志故障、验证码不误消费、等待锁后新设置、邀请人删除竞争、原约束不可绕过。
- [x] 回归原Users/EmailBinding/Wallet/Billing/TextPricing/TaskBilling及policy单测56/56。
- [x] 最终本域汇总account-recovery+creation+zero奖励回归43/43，远程独立typecheck和tsc exit0；额外并发UUID冲突先RED再GREEN，失败方409且资金无新增。
- [x] Root发行1cf9a1f已单独提交推送；已获授权精准提交本批15个自有文件，不纳根装配。

## Lock evidence and deletion policy

`readAccountCreationPolicy`先读shared设置锁；apply只查询pg_locks校验已持shared/exclusive，不重取它。已有收据无需设置/资金锁就返回固定结果；实际测试持有旧用户FOR UPDATE仍能重试返回，证明不会再次等待/发放。

首次发放按actor/inviter/new user的稳定ID锁行，不使用receipt全局advisory锁，避免actor后等待全局锁。Recovery先锁邀请人、新ID之后插入；admin入口inviter0、actor在新插入ID之前。helper在行锁后再次查收据，处理并发首次调用。

注册邀请码SELECT FOR UPDATE只查未删除；并发删除先提交，READ COMMITTED重验后按无邀请继续base。注册先锁定则删除等待其commit；helper若收到已失效的内部inviter事实拒绝并回滚，不给不存在/软删者奖励。停用不阻止源Go邀请资格。

## Tests and limits

验证全部使用远程专属`nest-creation-credits-review`容器与`nest-gateway-verification:current-deps-20261130`镜像、临时verification-pg随机schema。未访问Go库，不发送邮件/支付/厂商请求；HTTP验证码只替换外部投递边界，生成/HMAC/事务消费使用真实代码。

新增金融12子测试+HTTP7子测试，与旧recovery12和zero奖励8及父套件汇总43/43通过。另兼容性56/56通过。自有Entity仅fixture显式注册、验证Repository映射，不冒充Root index已接线。022只用于合成schema，真实业务库/历史导入不重发额度。


Root整合：b97feb99冻结完成实体/钱包关系、设置gate及公开能力声明；206单测、8契约、305真实PG/HTTP及5启动检查全绿。独立审查旧021历史升级后不补发，22/22通过，未发现阻塞项。默认Key/Root setup保持独立后续片，不包含在本次声明。
