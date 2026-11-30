# Go User Administration and Delegated Authorization Implementation Plan

> **For agentic workers:** 使用 executing-plans 按独立分片执行；本文件记录来源审计与实施边界。U0/U1/U2已完成各自合同、独立审查与根整合验证，并已公开至5cf9056；U3四动作已随7ebbb38发布，U4独立核心与宿主实施中、U5尚未实现。每片使用TDD与独立审核，精确提交各自路径，不并发修改共享装配。

**Goal:** 补齐Go用户管理与管理员资源授权，保持目标层级、proof、认证失效、权限撤销和写副作用在同一安全边界，绝不把025额度分支当作用户授权已完成。

**Architecture:** 新建独占`src/modules/authorization/`保存纯角色/资源策略、持久规则读取和事务内授权边界。用户管理仍使用现有Users模块，Auth提供真实actor/proof，Billing保持唯一财务写入；资源权限与PAT scope取交集。先交付不改变外部权限的纯合同，再按完整垂直动作接线，禁止只放宽控制器角色却不补事务内重验。

**Tech Stack:** Node24/Nest12/TypeScript ESM、既有TypeORM唯一DataSource、PostgreSQL参数化SQL、node:test；复用Auth/TOTP/proof/Secrets，不新增Casbin运行依赖，不建立第二权限配置源。

## Global Constraints

- 固定Go来源`f7561205e2b0da1ce72b885cd917b8baf07ffac0`，目录`/Users/qiaoran/Desktop/project/new-api`只读；证据为源码和前端，不读真实数据库/凭证，不启动业务服务。
- Nest审计起点为`f81b4e0`，但B026正在Auth/TwoFactor/proof/GitHub clear中工作，Root持有装配。以下是未来独占窗口的修改计划，不授权本轮改这些源文件。
- 新权限模块不import AuthModule，避免Auth能力投影→Authorization→Auth循环。只type-import AuthContext；host先认证，模块接受已验证actor/同池事务及重验callback。
- 不改已应用迁移；Root已为U0分配新迁移027，不占用025/026或后续并行编号。
- 资料写不修改quota、used_quota、request_count、aff_count、aff_quota、aff_history_quota、账本、Key余额或奖励收据。新用户仍调用既有Billing创建额度接口，不能在Users里重新发钱。
- 不发消息/真实邮件/真实厂商请求；验证只用独立编译目录与随机PG schema/合成凭证。
- 本计划不把route/catalog/permission字段存在当作业务完成；硬删除的财务留存边界未验收前保留明确501，不伪装软删为硬删。

## 1. 已核对来源与重要结论

### 用户入口与目标层级

来源`router/api-router.go:153–176`全部通过`AdminAuth`（有效用户role>=10），而非Root-only。`middleware/auth.go:52–94`另执行PAT路由scope、当前用户状态与管理写审计。用户CRUD没有Casbin `user.*`资源；PAT的`user:read/write`是另一层scope。

| 操作 | Go合同 | 当前Nest差距/接线边界 |
| --- | --- | --- |
| GET `/api/user/` | Admin可列所有用户，包括同级/Root/软删；不逐条套目标层级。查询`Unscoped`，只Omit password/access_token | 当前Root-only，Repository默认排除软删；必须补白名单序列化，不能照搬u.* |
| GET `/api/user/search` | 同上；keyword按username/email/display_name LIKE，数字还匹配id；group精确；role/status非法整数忽略该filter；status=-1只软删，其他status只非软删 | 当前Root-only、ILIKE且无数字ID/软删筛选；SQL排序白名单保留，但按源缺省回退而非随意扩展 |
| GET `/api/user/:id` | `GetUserById`仅非软删；`actorRole===100 || actorRole>targetRole`，Root可读自身/同级；附完整有效admin_permissions | 当前只Root。Admin可看列表中的Root但不能读详情，是来源的刻意区别 |
| POST `/api/user/` | 创建角色必须合法且严格小于actor；普通Admin可建普通用户，Root可建Admin，不能建Root；创建Admin需要proof | 当前Root-only且role10为501；需要与Root Billing创建奖励保持同事务，不能先放宽入口 |
| PUT `/api/user/` | Root例外或严格高于目标；role只能0（表示沿用）或与原role相同，变更role走manage；普通资料不需proof，密码或显式admin_permissions需要proof | 当前Root-only、group变更501；当前支持email与Go此接口不同，应保留恢复/邮箱绑定专属流程，不通过管理员资料写悄改登录绑定 |
| POST manage enable/disable/promote/demote | Root例外或严格高于目标；四动作均需精确proof。disable/demote任何Root都禁止；promote只有Root，目标必须<10且结果10；demote目标不能Root/已是1，结果1 | 当前除quota外Root-only；必须把权限、角色/状态更新、认证版本/会话副作用作为一个垂直片 |
| POST manage delete | 软删；Root例外层级先判断，但任何Root目标都禁止；单独delete proof，不是manage proof | 当前501；保留finance引用、API Key及历史，立即使其认证不可用；PAT按源删除 |
| DELETE `/api/user/:id` | **硬删**；严格actorRole>targetRole，没有Root同级例外，随后delete proof | 当前财务账户硬删501；不能偷换成manage软删来报告兼容 |
| DELETE `/api/user/self` | account.delete proof；任何Root禁止自删；非Root软删并清刷新Cookie | 已有Auth宿主，后续只复核新权限/清理接口兼容，不复制第二套自删流程 |
| add_quota | Admin>=10、Root或高于目标；无此类step-up；金融事务由025实现 | 本计划不重写；必须回归新User policy不能误把quota纳入manage proof或profile更新 |

`controller/user.go:383`的`canManageTargetRole`只适用于明确调用它的分支；`DeleteUser:929`用严格比较。不能写一个“Root始终可删改任何人”的通用函数。

**没有用户恢复入口。** `model/user.go:403–505`的list/search包含软删；`GetUserById:507`是Scoped。Manage先Unscoped读取，但`UpdateWithTx:809`又Scoped读取current，enable不会清deleted_at；前端`features/users/components/data-table-row-actions.tsx:188`对DeletedAt行直接return null，也没有restore API。只实现来源存在的删除/只读展示，不新增“恢复”按钮/端点。如果以后设计恢复，必须另定义PAT/Key/外部身份/邮箱占用与认证版本合同，不能复活已撤销凭证。

**Root保护不是“仅保护最后一位”。** 当前Go不检查Root计数；它禁止对任何Root执行disable/demote/软删/自删，硬删的严格层级也阻止Root删Root；创建/提权也不能生成100。因此不应允许“两位Root时可删其中一位”。Root可例外做自身/同级资料编辑、enable、部分安全重置，但不能改变这些保护动作。若未来引入Root转让/角色100写入，必须另加同事务最后Root序列化，不在本片创造该能力。

### 字段与读协议

- `model/user.go:79–114`：来源username/display_name max20、email max50、remark max255；密码8–128；Nest现有username3–64 ASCII/remark1024与源不同。需通过源fixtures明确空白/Unicode长度，禁止把当前Nest输入限制误当Go合同。
- `CreateUser:997–1066`清洗后仅username/password/display_name/role进入User，其他客户端finance/email/group/remark等不借创建表单写入；初始quota由InsertWithTx/当前创建策略决定。Go校验接受role0，GORM字段`default:1`使新建0预期落为1：这是静态推断，实施创建片的首个隔离Go golden必须确认0→1，不据此宣称已验收。
- `EditWithTx:870–909`只写username/display_name/group/remark及可选password；不写email/status/role或财务列。Go被忽略的只读字段不能被Nest object spread重新赋值；role非零且不同于目标则业务失败。省略/空group在Go map更新中的含义与Nest当前“省略保留”不同，要独立golden后写DTO；前端更新明确带group。
- List/search的Go字段含`DeletedAt`（前端以非null识别删除），普通详情不包含软删账户；分页p/page_size与稳定id次级排序对照`NewUserSortOptions`。返回密码/hash/SMTP/会话/PAT/Key密文始终禁止。

### 资源委派admin_permissions

来源`service/authz/resources_channel.go/resources_task_plugin.go/resources_audit.go`共3资源7动作：

| 资源 | 动作 | Admin缺省 | Root |
| --- | --- | --- | --- |
| channel | read, operate, write | true | 全部true |
| channel | sensitive_write, secret_view | false | 全部true |
| task_plugin | bind | false | true |
| audit | read | false | true |

`secret_view`是目录预留能力；实际POST channel/:id/key仍RootAuth+CriticalRateLimit+SecureVerificationRequired（`router/channel-router.go:48`），不能因授给Admin就移除Root门槛。Admin有audit.read也只可看user/admin审计，Root记录排除；本项目完整Audit查询宿主仍需独立补齐，不能把security_audit_events本地投影当已完成。

- `resolver.go:Can`：系统role>=100映射superuser，先Root allow；普通角色无角色映射则deny；未知permission对非Root deny；同一用户显式deny胜allow，显式用户规则胜角色baseline；最后角色baseline union。
- `adapter.go:LoadPolicy`：仅ptype=p，subject/resource/action缺失或effect非法则加载失败；空effect按allow；v4为非空且非all或v5非空的旧scope**保留原行但内存按deny**，不可跳过后回落Admin baseline。不是own/other范围授权已经实现。
- `seed.go/enforcer.go`：master启动会重建未带旧scope的built-in role规则并播种缺省grant，带旧scope规则保留。权限导入需模拟这个确定过程，不能执行归档中的任意自定义role/assignment（当前resolveSubjectRoles只按系统角色映射root/admin）。角色目录的声明baseline与旧scope导致的实际deny须分开记录。
- `override.go:SetUserPermissionsInTx`按**提交的已知resource整体替换该resource overrides**，并仅保存与Admin baseline不同的已知action；未提交resource保留，提交resource中未列action回baseline；未知resource/action被忽略。`{}`不是“清空所有授权”。`null`/遗漏代表nil，不改（Root编辑普通用户时会清理其残留授权）。
- 只有Root可显式设置矩阵；非Root即使提交`{}`也不能绕过Root-only写矩阵。目标<10则Root清理其授权。Root自身显式deny仍不降低Root实际能力。
- 编辑矩阵要`admin.user.update` proof；新建Admin先`admin.user.create` proof并在同一事务保存用户+矩阵。demote原子清理全部已知用户overrides，promote不复制其他管理员权限；正常新升Admin从baseline开始（需覆盖来源残留规则golden）。
- `GET /api/authz/catalog`为AdminAuth，不是Root-only；返回resources/actions标签和root/admin baseline角色字典。前端`normalizeAdminPermissions`按目录补完整矩阵，未变化时会删除字段以免例行保存要求proof。

### Proof、PAT与认证失效

| 动作 | scope | 精确context | PAT还需 |
| --- | --- | --- | --- |
| 创建role>=10 | admin.user.create | `{role:10}`（来源合法且>=10，但目标必须<actor，实际Root不能创建100） | user:write |
| 改密码/显式矩阵 | admin.user.update | `{user_id}` | user:write |
| soft/hard delete | admin.user.delete | `{user_id}` | user:write |
| enable/disable/promote/demote | admin.user.manage | `{user_id,action}`，只四种动作 | user:write |
| 管理重置Passkey | admin.user.passkey.reset | `{user_id}` | user:write |
| 管理禁用2FA | admin.user.2fa.disable | `{user_id}` | user:write |
| 清内置绑定 | admin.user.binding.clear | `{user_id,binding_type}`，type trim/lower | user:write |
| 清自定义OAuth | admin.user.binding.clear | `{user_id,provider_id}`，id正整数，与binding_type互斥 | user:write |

来源`service/security_verification.go:201–228`严格要求字段数；`requireAdminUserProof`在目标层级判定后消费，不能先烧掉无权目标的proof。绑定的actor/浏览器session或PAT、auth_version、scope/context、到期、一次性使用都必须保留。所有admin.user scope要求actor>=10；有TOTP/Passkey时不降级password；无强因子才password，没密码则OAuth。PasswordLoginEnabled=false使相关password方法不可用；PAT不能用浏览器OAuth popup，不能伪造可用方法。本片复用B026最后稳定proof接口，不平行改其策略。

角色/status/group/密码实际变化在`UpdateWithTx/EditWithTx`推进auth_version，例行username/display_name/remark不推进；浏览器旧会话失效/撤销。矩阵本身改变不因源代码而自动推进auth_version，必须实时读权限，不可靠踢登录掩盖权限检查缺失。PAT在角色/组/密码更新后**不是一概删除**：后续请求读当前user角色/状态和当前权限；已签发proof里的旧auth_version不能继续写。软删/硬删则同事务删除PAT，推进版本、撤销浏览器；软删保留relay API Keys但用户deleted_at使其不可用，不能因新token缓存复活。硬删另外清sessions/auth flows/TOTP/backup/Passkey/relay tokens/OAuth身份与外部claim。

## 2. 独占模块与接口合同

新增文件（均在后续实施片，不在本轮创建业务代码）：

```text
src/modules/authorization/authorization.types.ts       # 纯数据类型，无Auth DI
src/modules/authorization/user-role.policy.ts          # 逐操作层级/Root/自身合同
src/modules/authorization/permission.catalog.ts        # Go 3资源7动作及root/admin baseline
src/modules/authorization/permission.policy.ts         # deny/override/baseline/legacy-scope纯计算
src/modules/authorization/authorization.entities.ts    # 版本化原始policy与持久规则元数据
src/modules/authorization/authorization.service.ts     # 同池读/锁/替换，无凭证解析
src/modules/authorization/authorization.module.ts      # 仅DB依赖，无HTTP
src/modules/authorization/README.md                    # 已实现/未接线/不支持范围
test/unit/user-role-policy.test.mjs
test/unit/delegated-permission-policy.test.mjs
test/integration/authorization-storage.test.mjs         # U0独立真实PG
test/integration/user-admin-authorization.test.mjs
test/integration/delegated-permission-atomicity.test.mjs
```

Root已明确分配`database/migrations/027-authorization.sql`给U0。源码原始Casbin行可从未来已授权导入流程传入，**本轮不读实际go_source_rows**；当前导入器只归档未执行其规则，不能据此宣称权限已迁移。未知subject/旧scope保留审阅证据且fail closed，不把原始加密归档临时当HTTP权限数据库。

接口设计：

```ts
type UserAdminAction = 'list'|'search'|'detail'|'profile_update'|'create'|'enable'|'disable'|'promote'|'demote'|'soft_delete'|'hard_delete'|'factor_reset'|'binding_clear';
type Permission = {resource:'channel'|'task_plugin'|'audit'; action:string};
type PermissionMatrix = Record<string,Record<string,boolean>>;
type UserFacts = {id:number;role:number;status:number;deletedAt:string|null;authVersion:number};
type UserDecision = {allowed:boolean;reason:string;nextRole?:number;nextStatus?:1|2;proof?:{scope:string;context:Record<string,unknown>}};
type PolicyRow = {ptype:string;subject:string;resource:string;action:string;effect:string;legacyScope:string;legacyExtra:string;sourceOrdinal:number|null};

// 纯函数，无DB/HTTP/凭证副作用；create target含请求角色而不是已有用户。
function decideUserAction(actor:UserFacts,target:UserFacts|undefined,action:UserAdminAction,input?:{requestedRole?:number;passwordChanged?:boolean;matrixPresent?:boolean}):UserDecision;
// 纯计算，未知permission/损坏规则/非Admin全部fail closed；Root例外以源规则明确区分。
function effectivePermissions(userId:number,role:number,rows:readonly PolicyRow[]):PermissionMatrix;
// 单动作查询保留Go Can先Root short-circuit的行为；其余未知permission拒绝。
function canPermission(userId:number,role:number,permission:Permission,rows:readonly PolicyRow[]):boolean;
// 同一调用方事务；shared保护资源操作，exclusive保护权限变更，先于user行锁。
function lockAuthorizationPolicy(client:SqlTransaction,mode:'shared'|'exclusive'):Promise<void>;
// 事务内替换只提交resource的显式overrides，不改变进程缓存/用户财务/会话。
function replaceUserPermissions(client:SqlTransaction,targetId:number,matrix:PermissionMatrix):Promise<UserPermissionWritePlan>;
// 宿主所有规则/用户/session/Billing副作用后，在同client复核原不可变计划。
function assertUserPermissionsWritten(client:SqlTransaction,plan:UserPermissionWritePlan):Promise<void>;
// Auth仍是唯一凭证重验者；Authorization不注入Auth，不复制密码/TOTP/PAT验证。
type ActorRecheck = (client:SqlTransaction,identity:AuthContext)=>Promise<Record<string,unknown>>;
```

`PolicyRow`只执行当前userId和派生root/admin subject匹配的规则，不能把另一个用户的allow用于当前actor；未知行不得转换为全局allow。存储保留Go效果而非把完整有效矩阵当overrides，避免未来Admin baseline变化后错误固化。

锁序设计：涉及新用户奖励时`GO_OPTIONS_LOCK shared` → `AUTHORIZATION_POLICY_LOCK`（需要时）→ 规范邮箱锁（确实写email时）→ actor/target按ID升序用户锁 → 当前session/PAT行重验 → 权限/业务实体行 → 写入。**不能**先持user锁再取全局permission锁；PAT新建/改scope的grantable重验也必须在同序shared policy锁内。资源写权限检查与实体写入同一事务持shared policy锁，撤权使用exclusive；只在控制器先Can、随后另开事务写渠道会有撤权窗口，不能作为完成实现。

不使用进程内永久权限缓存，先采用DB按请求/事务读取，提交即生效；这样不需要伪造Go多节点Casbin同步任务。若以后引入缓存，必须有版本/提交后通知及多实例撤权测试，失败不能回落为默认grant。

## 3. 最小实施分片

### U0：纯合同与规则存储（不改变外部权限）

**Files:** 新authorization类型、catalog、两纯policy、unit tests、README；存储service/entity/新编号迁移由Root排期，Root index不由执行者抢改。

**Interfaces:** 提供上节纯函数、policy锁与同池权限读取；不开放资料写/矩阵写，不把新catalog当可执行能力发布。

- [x] 先写源golden失败测试：Admin list允许，但Admin detail(peer/root)拒绝；Root detail/update(self/root)允许但hard_delete(root)拒绝；任何Root disable/demote/soft_delete拒绝。
- [x] 先写资源golden失败测试：Admin默认channel read/operate/write真，其余假；显式deny胜allow；用户override胜baseline；Root全真；普通用户即使有allow行仍无权限；legacy scope按deny且原行保留。
- [x] 失败测试包含替换语义：提交`channel:{read:false}`清该resource其它override但不动audit；提交`{}`不全清；未知action/resource忽略但非法effect拒绝。
- [x] 先记录缺模块/错误结果RED，再实现最小纯计算与参数化存储；独立冻结编译及7项纯合同测试通过。
- [x] 独立随机PG schema下10项模块/存储测试通过，测试自行注册Entity，覆盖rollback、真实锁、触发器与输入异步竞态。Root共享index尚未注册，不把未装配表说成已启用。
- [ ] 检查仅自身文件后commit `feat: add Go user and permission policy contracts`。此片可单独审核，不扩大任何HTTP权限。

测试形状：

```js
const root={id:1,role:100,status:1,deletedAt:null,authVersion:1};
const admin={id:2,role:10,status:1,deletedAt:null,authVersion:1};
assert.equal(decideUserAction(admin,root,'detail').allowed,false);
assert.equal(decideUserAction(root,root,'profile_update').allowed,true);
for(const action of ['disable','demote','soft_delete','hard_delete'])assert.equal(decideUserAction(root,root,action).allowed,false);
assert.equal(effectivePermissions(7,10,[{ptype:'p',subject:'user:7',resource:'channel',action:'write',effect:'deny',legacyScope:'',legacyExtra:'',sourceOrdinal:0}]).channel.write,false);
assert.equal(canPermission(1,100,{resource:'channel',action:'unknown'},[]),true);
assert.equal(canPermission(2,10,{resource:'channel',action:'unknown'},[]),false);
```

### U1：Admin读取/普通账户资料与创建垂直片

**Files:** Users controller/service/module与新authorization service；专属HTTP/PG测试；Auth/PAT投影窄接由B026冻结后的Auth所有者协作；Billing本身不改。

**Consumes:** U0角色decision、现有Auth.requireUser/assertSecurityActor、Billing.readAccountCreationPolicy/applyAccountCreationCredits。

- [x] 首RED：Admin可list/search软删/Root行，不能读同级/Root详情；Root可读自身；数值ID搜索、status=-1、非法role/status过滤回退、排序稳定；返回无凭证。
- [x] 首RED：Admin创建普通用户成功、不需proof；普通资料更新成功、不需proof；Admin不能操作同级/更高；Root创建Admin暂保持501直到U2同片支持proof+矩阵。
- [x] 用隔离Go源码合成DB golden确认create role0与省略role结果；确认group遗漏/空串的源结果。没有真实结果不将推断写入最终兼容说明。
- [x] 普通更新在同Tx锁定actor/target后重验层级；仅SQL白名单username/display_name/group/remark，Admin密码重置留U2，Root既有精确proof流程保留。对客户端金融字段深比较前后，按Go忽略而非写入；role变化拒绝，email绑定走专属业务。
- [x] group实际变化推进auth_version并撤销浏览器，普通显示资料不踢登录；PAT后续按当前role/group工作。与Billing创建奖励同Tx，不能先创建再异步发奖。
- [x] Run 独立`tsc --outDir work/user-admin-u1-dist`、新HTTP/PG+旧users/recovery/creation-credit测试。验证钱包/奖励/所有会话字段副作用后commit `feat: enable source-aligned admin user reads and routine edits`。

### U2：矩阵/管理员创建/密码重置与资源授权原子接线

**Files:** Users更新/创建、Authorization持久规则、Channels/Plugins对应guard、Security PAT catalog/grant service、Auth能力投影；Audit完整宿主由其所有者先接，不能拿空数组冒充已授权。

**Consumes:** U0同池exclusive/shared锁，U1用户事务，B026最终稳定proof API；**Produces:** 真正的3资源7动作有效矩阵和可授予PAT交集。

- [ ] 首RED：Root创建role10需要`admin.user.create/{role:10}`；Admin创建role10业务失败；Root给目标Admin写矩阵/密码必须`admin.user.update/{user_id}`，字段省略不触发，显式`{}`触发。目标/动作/context不匹配或重放拒绝。
- [ ] 同事务完成用户/密码或矩阵写入；密码变化认证版本与浏览器撤销原子，矩阵变化实时生效但不无故删除PAT/踢所有浏览器。
- [ ] 矩阵写入与所有消费该权限的已支持host接线同一发布边界：channel读/operate/write/sensitive_write、task_plugin.bind的选项/渠道绑定、audit.read真实限定用户层级。channel key reveal保持额外Root+proof，不因secret_view矩阵放宽。
- [ ] PAT catalog由`effectivePermissions(actor.id,actor.role,currentRows)`计算，授予不能超过当前capabilities；每次请求还取当前角色/资源授权。测试旧PAT拥有channel.write、Root撤掉该用户grant后立即403，无需删除PAT；grant创建等待policy锁期间撤权也不能签发越权scope。
- [ ] 真实竞态：锁住业务实体让已入口认证写等待，撤掉write后再释放，必须拒绝且无写；反向顺序下写持shared锁先提交、撤权随后提交，结果有明确线性化，不死锁。
- [ ] Auth/serializeUser同步函数不直接发异步SQL；只在异步登录/refresh/requireUser外层补白名单capabilities，所有出口一致。AuthorizationModule无Auth依赖，Root审查无DI环。
- [ ] Run新委派HTTP/PG+既有channel/plugin/audit/PAT/proof suites；审查role、scope、resource三层都覆盖后commit `feat: enforce delegated permissions with atomic user grants`。未完成的host继续501/保守拒绝，并明确“不完整委派”，不能宣布U2完成。

### U3：enable/disable/promote/demote及认证失效垂直片

**Files:** Users manage窄接、Authorization角色策略、认证会话撤销接口（由Auth所有者协作）、专属测试；不改025 quota分支。

- [x] 首RED逐动作测试scope/context精确绑定；enable proof不能disable，普通Admin不能promote，不能作用同级，Root不能disable/demote任何Root。
- [x] 目标实际role/status变化同Tx推进版本；demote同Tx清全部已知用户overrides，提交后浏览器旧session失效；PAT不无条件删除，但当前role及权限继续限制。原相同enable状态不重复推进版本。
- [x] 调用顺序是前置目标层级→消费proof→Tx稳定actor/target锁→重验原凭证/当前层级→状态/角色/授权副作用。测试等待中actor降权、session/PAT撤销、target升Root或软删，不得沿用旧快照；proof已消费但事务失败时不可复用。
- [x] Run新manage边界和旧025 manual-quota（Admin额度仍不要求manage proof）、会话/PAT/TOTP回归后commit `feat: align admin user state transitions and revocation`。

### U4：软删除与财务留存；硬删除单独门控

**Files:** 新`authorization/user-lifecycle.ts`或Users域同职责文件、Users manage delete接线、Auth/PAT清理接口、专属PG测试。

- [x] manage delete使用delete scope，Root拒绝；同Tx软删+推进版本+删除PAT及浏览器撤销，旧relay Key仍存但认证拒绝。真实Go重复soft golden及Nest HTTP通过；list/search保留soft、详情404，enable不能恢复，soft继续占身份。
- [x] ledger/usage/wallet/journal/redemption/creation receipt保留；任务构造后以当前身份、原fence和末尾DB实时时钟准入，删除后不发新POST；已准入成功/拒绝/UNKNOWN按原账本结算，历史读取保留原授权。
- [x] Root审核金融/导入约束后实现硬清理：私有users/Key purged标记、live凭证真正NULL销毁、完整本地认证材料清除、释放用户名/外部身份并可新ID重建；保留不可认证金融父行和023 Key FK，明确与Go物理行删除的存储差异。仅live低级目标允许hard，soft目标仍先Scoped拒绝。030必须停旧身份writer后切换，零purged也不能回退旧writer。
- [x] 同一固定Git树204d43bd完成481unit/16contract/842PGHTTP/5smoke，提交aa31aaa并实际发布/验证030；删除、API Key/PAT/Session、wallet/task/history/import完整整合；独立审查发现的worker锁等待到期P2和两会话撤销40P01均有真实RED→GREEN。发布记录见docs/releases/2026-12-01-preview-aa31aaa.md；外部provider注销、归档/备份级擦除、Passkey等未实现宿主仍不冒称完成，U5仍未完成。

### U5：管理安全重置/绑定的目标层级统一接线

**Files:** B026稳定后Auth.adminDisableFactor、TwoFactor controller、独立GitHub clear controller；未来Passkey/其他OAuth宿主各自接Authorization角色decision，不复制proof实现。

- [ ] 首RED：Admin可对低级用户重置已实现factor/绑定，不能同级；Root按source例外可管理自身/同级。scope分别为passkey.reset、2fa.disable、binding.clear，内置type和自定义provider_id互斥。
- [ ] 在同Tx做actor重验、target当前role/状态重验、factor/绑定实际删除及其原宿主auth_version/session/PAT副作用；绑定清除不能靠通用SQL清空第三方列导致claim未释放。
- [ ] 保留B026已实现“最后可登录凭证”等安全合同，来源的普通binding clear不自动版本推进不代表可跳过OAuth专属claim/通知规则；差异需逐provider明确，不在本片全局降级。
- [ ] 未实现Passkey/自定义OAuth仍501，不返回fakeempty成功；真实已实现的GitHub/TOTP路径跑原完整回归后commit `feat: authorize admin security actions by current target hierarchy`。

## 4. 审核与验收清单

- [ ] 每片发布前对同一个固定Go来源记录role/target/action/proof字段goldens与HTTP信封；入口AdminAuth失败是401/403，业务层级/输入错误多为Go HTTP200/success:false，不混成成功。
- [ ] 同一个资料表单带quota/used/request/affiliate/role/status/密文字段不能写坏财务或提权；group/密码引起的认证副作用与普通资料分开。
- [ ] 候选矩阵覆盖缺省grant、用户allow/deny、未知/旧scope、Root例外、partial resource替换、目标降级清理；不能把`{}`误作reset-all。
- [ ] HTTP真实frontend表单验证不变矩阵省略proof，改变矩阵要求proof；Source GET详情矩阵与self/login/refresh能力一致，不回传底层Casbin行/秘密。
- [ ] 所有敏感写的策略授权与真实UPDATE RETURNING、角色/状态/会话/权限副作用在同一事务；提交后通知/审计失败不伪装回滚，动作失败不留半成品grant。
- [ ] 不以API列表/路由数量/菜单可见度报告完成率；分别报告用户CRUD、角色状态、资源授权、PAT交集、安全重置、软/硬删除、恢复不存在的来源事实。

U0已在Root授权的独占13文件中完成合同/参数化规则存储；17项Node测试及禁网Go authz的10个顶层测试独立通过。原Go源码clean，未读真实DB/凭证，未执行HTTP业务或修改Auth/Users/Billing/Root装配。冻结基线为f81b4e0加这13文件，不含并行OAuth/KeyUsage/Root WIP；提交暂候Root窗口。U1–U5仍须Root另行分配共享文件窗口，不能因U0纯策略allowed而放宽HTTP权限。


## U1候选验证记录（2026-12-01）

最终隔离输入为514ae4f加12独占路径，普通新账号prefs取禁网Go实际CreateUser/FinishInsert golden；role省略/0均存1、create group清洗为default、update group省略清空均有实际Go结果，不再沿用静态推断。Go24叶子/29命名与Node相关64项通过；最终精确包fresh typecheck/build及5启动烟测通过。管理投影独立固定来源字段，空remark省略；本人DTO的管理员备注排除由514ae4f负责。

Root冻结33bf6f407b1f22a752382e9365f7336cc5cdf16c使用实际AppModule，Admin新建/默认prefs/一次Billing收据、普通资料更新/金额与绑定不变、管理remark与self隐私、group变化旧session失效经真实HTTP验证。联同Auth privacy和tool policy共18项全绿。完整268单测/16契约已通过。首轮513项PG/HTTP为506通过/7失败（含2父失败与5叶失败），均定位4个旧fixture：create成功data.id、profile更新省略username/读data、管理员email写入旧假设；未发现对应运行代码故障。Root按Go成功无data/username必填/email忽略调整4个fixture，保留原绑定唯一赢家、钱包与凭证/MFA断言，冻结57240cb4的相关33项全部通过，0失败/跳过，尚不把此拼写成单轮513全绿。

管理动作仅提供去敏、提交后best-effort的本地security_audit_events投影，审计宿主完整查询/导入/清理仍未完成。U2权限写/Root创建Admin/普通Admin重置密码、U3角色与状态、U4删除、U5安全绑定重置继续按未勾选分片推进；U1不能代替这些验收。负分页有界回退及管理setting过滤是明确的实现边界，见Users README。


A独立核精确包12/12并fresh编译，7项输入/层级/Go prefs对抗通过，无确认P1/P2。8a5cfe7按12路径精确提交，parent bd9913d；Root新增user-admin-root.test.mjs与4旧fixture改动独立管理。后续密码/OAuth新建prefs由另外6路径接线，不把C helper单独存在冒称三入口都已接入。

2026-12-01当前进度：U0/U1/U2已随5cf9056受控发布，完整474unit/16contract/742PGHTTP/5smoke；U2详细范围与实际来源激活见独立计划/发布记录。上方早期候选和冻结说明保留为历史证据，不代表当前仍未装配。U3已形成独立候选但尚未提交/发布，U4金融安全删除与U5其它安全重置继续。

U3最终7ebbb38已完成独立审查及Root478unit/16contract/776PGHTTP/5smoke并公开，真库原金融/账户值不变。旧候选记录为历史证据；U4管理删除与self源语义/金融留存开始，030仅工作区开发，U5未完成。


## U5 已实现宿主验收与提交（未部署）

本轮实现已存在TOTP、GitHub、email宿主，不含Passkey/其它OAuth。Admin10先于参数和PATscope之后目标/proof；Root有来源self/peer例外。binding lexical ID→空type→ID0→Scoped目标/层级→缺proof→context长度校验→消费proof→真实provider/unknown分支，不能把32byte校验前移。作用域为`admin.user.2fa.disable`、`admin.user.binding.clear`，不是独立的简写scope。

绑定普通clear源语义不自动版本推进、撤会话、发信或强加最后登录方法限制；真实GitHub claim在原namespace锁下释放，email在原规范化邮箱锁下清除，原恢复/绑定流程继续当前邮箱检查。TOTP删除factor/backup、版本+1/浏览器撤销；Rootself按预期失效末核，不续发凭证。事务在GO→policy→namespace→sorted users→原credential顺序下重验，首DML前冻结完整expected并全部写后统一readback，财务/Keys/PAT/规则等原集合保持。

两域独立spec/quality审查、随机PGHTTP/抑制及跨表触发器、实际软/硬删除锁等待和proof单次消费回归均执行；锁后Scoped缺失与长type无proof顺序发现的真实差异保留RED并修正。Root固定树906bca522839648596eed8ec79ee424215650e3f完整501unit/16contract/880PGHTTP/5smoke验收已通过，提交ca8fbcd；公开部署未执行。上方U2早期未勾任务已随5cf发布，其状态以当前发布记录为准；U5其余宿主仍未完成。


当前 U5 已实现范围完成于 `ca8fbcd`：仅TOTP/GitHub/email宿主，独审与整树验证通过，Git提交对应测试树一致。上方Passkey/其它provider未完成项仍保留，不把支持子集记为全部安全域完成。本次只提交推送，线上仍aa31aaa，后续任务等重新安排。
