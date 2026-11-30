# Go first-root bootstrap implementation plan

> **For agentic workers:** 使用executing-plans逐项实施。Root已批准最小设计与本片自治实现；024归本片，023归默认Key片，初期暂不提交；Root已确认023根70bae63祖先后放行精确13文件。

**Goal:** 首次空users库以Billing原子授予Root固定100000000，持久化Go模式与初始化marker，旧/导入Root仅修复marker。

**Architecture:** system_setup是独立单例初始化marker，root_bootstrap_receipts是独立单例金融收据。Auth按GO_OPTIONS exclusive→setup锁→新Root quota0→Billing固定bootstrap→加密两模式→marker执行同一事务。Auth生命周期对应Go CheckSetup，在数据库迁移完成后只修复已有Root marker。

**Tech Stack:** Nest12/Node24 ESM、唯一TypeORM QueryRunner、原有加密Go设置、专用随机schema PG。

## Source and boundaries

- Go controller/setup.go GetSetup/PostSetup、model/main.go CheckSetup、model/user.go RootUserExists，基线f7561205。
- Root固定role100/status1/display_name Root User/quota100000000；不经过注册奖励、邀请、默认Key，不造signup/system日志或虚假actor。
- Go初始化完成GET为status=true/root_init=false/database_type=''；未完成GET才查询未软删Root，返回root_init与postgres。disabled Root仍算存在。
- onModuleInit先显式await DatabaseService.onModuleInit（其并发启动合并幂等），再修复已有Root缺marker；重复启动不改余额/模式、不生成金融收据。
- 保留Nest仅空users可新建Root的边界（Go可在已有普通用户库建Root）；拒绝空白/控制字符/首尾空白用户名（Go setup仅限UTF8字节<=12，允许空名），非空名字保留Go12字节上限。不放松现有口令/Origin策略。
- 保留Nest已初始化/非空返回409安全语义，POST成功Go data:null；已有Root在运行中出现缺marker时只补marker并409，不接受匿名mode改写。
- 模式写go.option.SelfUseModeEnabled/DemoSiteEnabled，均加密，不再仅写legacy usage_mode。Demo owning source只有声明/保存/公开flag，前端仅footer读取，当前基线没有演示写保护；不新增或宣称只读安全模式。Root持有Settings最终flag接线。
- 不改Root实体index/WalletEntity/Settings或部署，不碰A023/Recovery/CreationReceipt、C ApiKeys/Relay；独立实体导出供Root装配。

## Task 1: Failed contract tests

- [x] 新专属PG/HTTP测试先观察旧setup quota0、display=username、无marker/收据、legacy mode与完成状态不符。
- [x] 合成既有/导入Root与普通用户库，验证marker修复无补钱、root_init时序、marker独立于当前Root存在性。
- [x] 模拟模式写入/marker迟失败、并发setup、重复启动与Billing重试，所有失败资金/用户/收据/模式全回滚。

## Task 2: Independent schema and Billing

- [x] 024创建system_setup(id1/version/initialized_at)与root_bootstrap_receipts(id1/user_id唯一FK/amount固定100M/before0/after100M/created_at)；不改历史迁移、不重发历史资产。
- [x] 独立EntitySchema匹配SQL；Bootstrap helper要求同一活动事务及已持两exclusive锁，已有同用户收据返回原结果，不重新授额；不同用户冲突409。
- [x] 首次锁定刚插入Root并核对role/status/zero counters，固定资金100M，创建唯一收据，全部由宿主事务提交。

## Task 3: Auth lifecycle and exact setup shape

- [x] AuthModule imports BillingModule；AuthService新增Bootstrap依赖及CheckSetup生命周期，显式保证Database init完成后查新表。
- [x] setup/status按marker与真实Root分开，POST新Root0→Billing→encrypted modes→marker；无默认Key/会话。
- [x] 完成状态/非空快速拒绝，密码hash在事务外；锁内重新核对，已有Root缺marker只修复后安全冲突。
- [x] 更新Auth Swagger与原auth setup断言；不改其它认证行为。

## Task 4: Verification and handoff

- [x] 独立编译work/root-bootstrap-dist，不覆盖root dist；专属PG/HTTP/现有auth回归及元数据映射。
- [x] 源码/锁顺序/SQL边界复核，给Root精确WIP清单、实体/表合同与结果；按Root最终放行提交本片13文件，不push。

## Verification and review

旧HEAD4971bf6专属真实PG9项RED，观察quota0、Root显示/状态错误、legacy模式未生效。基础实现9/9GREEN，追加内部空库守卫先RED再修复；最终13个bootstrap场景覆盖固定金额/真实Repository关系、并发/重启、既有与导入Root、仅marker、非空库、缺锁/旧零Root、迟receipt/mode/marker故障、Unicode字节边界与bool。

Root独立审查P2：UPDATE静默0行仍会产生假收据，真实BEFORE触发器先RED（200应500），修复要求恰好一行RETURNING实际100M与真实receipt落盘；同类mode/marker静默丢弃也先RED，现两项模式仅解密回读核对、marker校验实际存在。所有故障整Tx回滚。Root窄复核确认P2关闭。

冻结HEAD70bae63+本片13文件在独立容器fresh全源码tsc0，专属bootstrap+原Auth生命周期+登录策略29/29GREEN（33.86秒），随机schema均清理，无Go/业务库写入或付费调用。原auth仅把成功data:null/完成状态/Root显示与固定100M断言对齐，登录bundle原预期quota0真实失败后改为100M；其它认证断言保留。

Root最终放行13路径精准提交，Root自己注册SystemSetupEntity与RootBootstrapReceiptEntity、接Settings Demo flag并运行生产根fixture及全量回归；本片不夹入这些根文件，不push/部署。
