# Authorization U0

本模块实现固定Go来源`f7561205e2b0da1ce72b885cd917b8baf07ffac0`的内部角色/资源合同与规则存储。模块自身没有HTTP controller、Auth依赖或全局guard；U0/Core不修改根装配，现有用户/渠道/Root/PAT权限不因此放宽。不要把catalog或纯策略allowed当作凭证/业务已经授权。

`decideUserAction`区分Admin列表与目标详情、Root自身/同级例外、严格hard-delete层级、任何Root的disable/demote/soft-delete保护，以及各admin.user proof scope/context。没有恢复动作，创建role0只保留Go输入校验，GORM默认落库行为留U1合成Go golden；函数不执行账号写入、proof或025资金。

目录只声明Go的3资源7动作：channel.read/operate/write缺省Admin允许，sensitive_write/secret_view缺省拒绝；task_plugin.bind与audit.read缺省拒绝。Root先allow；其它角色按用户显式规则→Admin role baseline。相同subject deny胜allow，旧effect空串按allow；不支持的旧v4/v5 scope原样保留、执行时按deny。未知ptype不执行，未知resource/action不扩大目录。catalog中的secret_view不移除原渠道reveal的额外Root/proof门槛。

027只新建`authorization_policy_rules`和三行Admin baseline，不修改任何用户、凭证、资金或Go私有casbin档案。所有SQL参数化，通过既有DatabaseService唯一DataSource。新Entity由Root后续注册；测试仅在自己的DataSource显式补Entity，不改共享index。

`AuthorizationService`不是凭证认证或Root业务宿主，不会消费proof、修改会话/PAT或自行开放HTTP。U2 Core只接受宿主由Auth锁内重验得到的最小actor事实；Auth/Users/Channels/Plugins/Audit完整垂直接线仍未由本片开放。调用规则：

1. 宿主先按全局顺序取必要GO_OPTIONS锁，再`lockPolicy(client,'shared'|'exclusive')`，之后才邮箱/稳定ID用户/会话或PAT/业务实体锁。
2. 资源写入与当前授权检查必须同一个活动事务持shared锁，撤权持exclusive。不能控制器Can后另开事务写入。
3. `replaceUserPermissions`与`clearUserPermissions`必须同池活动事务已持exclusive锁；不自动在用户锁后取策略锁，shared或其它DataSource均拒绝。
4. 替换只处理提交的已知resource；其未列action回baseline，没提交resource保留；`{}`不清全量；resource:null清该resource overrides。仅保存不同于当前Admin baseline的项，未知键忽略。整体null/省略由未来宿主按Go nil规则跳过，不调用写方法。
5. 实际INSERT RETURNING和最终规则集合都要吻合。抑制/改写INSERT/DELETE、SQL错误或宿主异常交给同一事务回滚；没有进程内缓存、提交前不会发布假能力。

## U2 Core：受保护事务检查

`assertPermissions(client, actor:{id:number;role:number}, required:readonly Permission[]):Promise<PermissionMatrix>`只检查资源授权。宿主必须先取得必要GO_OPTIONS锁，再`lockPolicy`，之后锁用户/凭证并调用`Auth.assertSecurityActor`，才把其当前id/role交给此方法；不可传body角色、旧UI能力或省略凭证重验。本方法不会认证、消费proof、取得新锁或启动另一事务。

它要求同一DataSource活动事务，并查询当前backend真实`pg_locks`中的策略`ShareLock`或`ExclusiveLock`；其它连接、错误advisory命名空间、未授予锁均不算。即使Root或required空数组也验证事务/真锁。`pg_locks`只能证明backend/命名空间/mode/granted，不能区分session级与xact级advisory锁，也不能反推过去的取得顺序。宿主必须调用只使用`pg_advisory_xact_lock[_shared]`的`lockPolicy`，才保证策略锁持有至事务commit/rollback；`assertPolicyLock`本身不证明xact来源或取得顺序。

同次检查还强制`transaction_isolation='read committed'`，沿用项目DatabaseService默认值；其它隔离级别抛内部配置错误，不伪装成用户权限403。真实PG回归先固定RR旧snapshot，再由另一事务提交撤权：旧实现仍允许，增加检查后拒绝。此限制与PG策略共享/独占锁均是本迁移为实时撤权采用的线性化强化，不宣称Go原有相同机制；不改变全局数据库或其它业务事务配置。

actor id/role与每个required resource/action在首次await前复制。Admin在当前事务读取一次最新规则，任一动作拒绝就抛导出的`AuthorizationPermissionDenied`；其403响应对象精确为`{success:false,message:'Unauthorized, insufficient privileges'}`，没有人为新增code。Root后续管理HTTP过滤器需按该专用类型保留信封；本片不修改全局filter，目前默认filter仍可能补`REQUEST_FAILED`，不声称端到端HTTP已对齐。v1/pg仍由其原OpenAI错误出口处理。

返回值是固定目录的完整布尔矩阵，required空数组不代表获得额外权限。Go `assignment.go`/`resolver.go`决定Root阈值为role≥100、普通角色<10拒绝；它们的`can`/`capabilities`无需访问规则存储或解析坏规则，有可选client时仍验证同池活动事务。Admin继续对坏规则/查询失败抛内部错误，不能恢复默认allow。此角色快速路径与渠道reveal proof额外exact100门槛不同，不能混用。

PAT由宿主按Go静态route声明检查原始grant scope，动态sensitive_write/task_plugin.bind只检查当前用户规则，不把每个条件权限再附加一个动态PATscope。Core没有PAT解析器，不修改AuthContext.scopes，也不将静态catalog当作HTTP宿主完成。

独立新测试为`test/unit/authorization-core.test.mjs`与`test/integration/authorization-core.test.mjs`。先在固定59a4ba0源码记录缺接口、member坏规则及service提前读故障存储RED，再运行新旧授权测试。PG使用随机schema/合成规则，覆盖同池活动事务、两个真实锁模式、其它backend/双整数namespace、无锁不自动补锁、精确403、异步输入冻结、当前规则读回、实际advisory等待的撤权线性化；不会访问用户凭证、资金、Go业务库或厂商。

独立测试为`test/unit/user-role-policy.test.mjs`、`test/unit/delegated-permission-policy.test.mjs`及`test/integration/authorization-storage.test.mjs`，通过`AUTHORIZATION_TEST_DIST`指定专属编译目录。PG只用随机schema和合成规则。后续Auth/Users/Channels/Plugins/Audit/PAT接线、真实来源policy导入、hard-delete财务身份purge均未实现，详见用户授权实施计划。

## 来源与验证

合同来自 [QuantumNous/new-api](https://github.com/QuantumNous/new-api) 及贡献者的上述固定提交：`controller/user.go`、`router/api-router.go`、`service/authz/{resources_*,role,resolver,adapter,override,seed}.go`。本模块是这些合同的 Nest/TypeScript 改写，保留仓库根 `LICENSE`（AGPLv3）和 `NOTICE` 的来源与署名；没有复制或读取真实私有 Casbin 数据。

独立基线为 Nest `f81b4e07be22e0b24deb56d6310a4bd1c94ac678` 加本片 13 文件，排除并行 OAuth、KeyUsage、Root 装配改动。Node `24.21.0` 下在冻结副本执行 `npx tsc -p tsconfig.json --outDir ../dist --incremental false`。测试命令：

```sh
AUTHORIZATION_TEST_DIST=/absolute/path/to/authorization-u0/dist node --test --test-concurrency=1 \
  test/unit/user-role-policy.test.mjs \
  test/unit/delegated-permission-policy.test.mjs \
  test/integration/authorization-storage.test.mjs
```

PG 测试需要专用合成 `DATABASE_URL`、`PUBLIC_ORIGIN` 和合成 `ENCRYPTION_KEY`；不能指向业务数据库。该轮 7 项纯合同与 10 项 PG/模块边界测试全部通过。PG 覆盖同池活动事务、shared/exclusive 真锁、rollback、INSERT RETURNING/触发器抑制改写、DELETE 残留，以及请求权限/矩阵在首次 await 前冻结，均未访问业务 schema。先记录缺模块与输入可变竞态 RED，再完成实现和 GREEN。

Go 原有 `service/authz` 的 10 个顶层测试在源归档副本、官方 `golang:1.26.10-bookworm`、`--network none`、独立 GOPATH/GOCACHE 下通过；该包测试只使用内存 SQLite，没有 main/listen、业务数据库或厂商访问。此结果验证 owning source 的资源规则，不代表已跑 Go 用户控制器或未来 HTTP 委派宿主。

`AuthorizationPolicyEntity`已由Root后续独立注册于唯一DataSource。各宿主仍须在Root安排的窗口导入`AuthorizationModule`并完成当前凭证/交易检查；U0/Core本片不修改根接线，也没有启用任何外部权限。

规则replace/clear现在返回仅原client可复核的`UserPermissionWritePlan`：第一条DML前冻结完整目标subject原始多重集合，包含未提交/未知资源、非p行、legacy scope与来源序号；全部resource结束后统一核验。宿主必须保留原plan，在Billing、session等其它副作用全部结束后调用`assertUserPermissionsWritten(client,plan)`。伪造clone、跨事务重用、丢失exclusive锁或任一规则漂移均拒绝并回滚。它是临时事务事实，不是权限凭证或永久授权cache，不进入HTTP DTO。Users创建/更新已接末尾复核；后续角色降级须沿用该合同。
