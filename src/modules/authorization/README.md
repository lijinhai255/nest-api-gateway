# Authorization U0

本模块只实现固定Go来源`f7561205e2b0da1ce72b885cd917b8baf07ffac0`的内部角色/资源合同与规则存储。没有HTTP controller、Auth DI、全局guard或App/index接线；现有用户/渠道/Root/PAT权限完全不因此放宽。不要把catalog或纯策略allowed当作凭证/业务已经授权。

`decideUserAction`区分Admin列表与目标详情、Root自身/同级例外、严格hard-delete层级、任何Root的disable/demote/soft-delete保护，以及各admin.user proof scope/context。没有恢复动作，创建role0只保留Go输入校验，GORM默认落库行为留U1合成Go golden；函数不执行账号写入、proof或025资金。

目录只声明Go的3资源7动作：channel.read/operate/write缺省Admin允许，sensitive_write/secret_view缺省拒绝；task_plugin.bind与audit.read缺省拒绝。Root先allow；其它角色按用户显式规则→Admin role baseline。相同subject deny胜allow，旧effect空串按allow；不支持的旧v4/v5 scope原样保留、执行时按deny。未知ptype不执行，未知resource/action不扩大目录。catalog中的secret_view不移除原渠道reveal的额外Root/proof门槛。

027只新建`authorization_policy_rules`和三行Admin baseline，不修改任何用户、凭证、资金或Go私有casbin档案。所有SQL参数化，通过既有DatabaseService唯一DataSource。新Entity由Root后续注册；测试仅在自己的DataSource显式补Entity，不改共享index。

`AuthorizationService`不是Root授权宿主：没有actor输入、不会消费proof或修改会话/PAT，必须由未来U2在完整垂直动作中使用。调用规则：

1. 宿主先按全局顺序取必要GO_OPTIONS锁，再`lockPolicy(client,'shared'|'exclusive')`，之后才邮箱/稳定ID用户/会话或PAT/业务实体锁。
2. 资源写入与当前授权检查必须同一个活动事务持shared锁，撤权持exclusive。不能控制器Can后另开事务写入。
3. `replaceUserPermissions`与`clearUserPermissions`必须同池活动事务已持exclusive锁；不自动在用户锁后取策略锁，shared或其它DataSource均拒绝。
4. 替换只处理提交的已知resource；其未列action回baseline，没提交resource保留；`{}`不清全量；resource:null清该resource overrides。仅保存不同于当前Admin baseline的项，未知键忽略。整体null/省略由未来宿主按Go nil规则跳过，不调用写方法。
5. 实际INSERT RETURNING和最终规则集合都要吻合。抑制/改写INSERT/DELETE、SQL错误或宿主异常交给同一事务回滚；没有进程内缓存、提交前不会发布假能力。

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

Root 后续需单独把 `AuthorizationPolicyEntity` 加入唯一 DataSource 元数据，并在需要的宿主导入 `AuthorizationModule`；U0 未执行这两步，也没有启用任何外部权限。
