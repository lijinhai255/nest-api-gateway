# Go 用户管理 U1 / U2

支持有效 Admin（role=10）和 Root（role=100）读取用户、创建普通用户及修改普通资料；U2追加Root创建Admin10、部分权限矩阵和Admin严格低级密码重置。身份和 PAT scope 继续由既有 AuthService 校验；每次事务内先锁策略、按用户 ID 升序取 actor/target 行锁，再调用 `assertSecurityActor` 并重验当前角色/目标。角色、proof、权限矩阵、删除和资金副作用没有拆成单独的“入口放宽”。

来源为 [QuantumNous/new-api](https://github.com/QuantumNous/new-api) 及贡献者的 `f7561205e2b0da1ce72b885cd917b8baf07ffac0`，主要是 `controller/user.go`、`model/user.go`、`router/api-router.go` 与 `service/authz`。这是这些合同的 Nest/TypeScript 改写，保留根 LICENSE（AGPLv3）和 NOTICE 的来源/署名。原 Go 仓库只读，不读取真实私有 Casbin、业务数据库、邮件或厂商凭证。

- GET `/api/user/`：Admin 可列出所有角色、同级/Root 和软删记录；没有逐条套详情层级。响应为 `success/message/data.{items,total,page,page_size}`，软删标志保留 Go 的 `DeletedAt`，创建/最后登录时间为 Unix 秒；created_at排序也按可见整数秒，同秒id desc。管理JSON严格按Go字段白名单，不带self的sidebar_modules，空remark按Go omitempty省略。
- GET `/api/user/search`：同样包含软删；keyword 对 username/email/display_name 使用 Go PostgreSQL 的 LIKE（保留来源通配符与大小写语义），合法数字还匹配 id。group 精确；合法未知 role/status 仍按该整数筛选；语法非法的 role/status 忽略；status=-1 只软删，其它 status 只非软删。
- GET `/api/user/:id`：普通 Admin 必须严格高于目标，不能读自己/同级/Root；Root 可读自身/同级。目标不存在、软删或层级不符是 Go HTTP200 `success:false`。详情附只读的有效 `admin_permissions`；它是实时有效矩阵；本域矩阵写已接线，但不代表渠道/插件等所有宿主已交付。
- POST `/api/user/`：用户名 TrimSpace、非空且最多20 Unicode码点；密码8–128码点。创建 role 省略/0 都显式落为1；Admin 创建同级拒绝，Root创建Admin10需精确`admin.user.create/{role:10}` proof，创建同级Root100仍拒绝。仅用户名、密码、显示名进入 Go cleanUser；group 任意输入均丢弃并为 default，客户端 id/status/财务/邮箱/绑定/备注/setting 不写入新账号。创建邀请码复用 B026 `allocateAccountAffiliateCode`、活动事务全局命名空间锁和026非空唯一索引，软删代码继续占用；不复制旧随机码分配。最终新账号偏好复用纯 `ordinaryAccountPreferencesJSON()`，按Go `FinishInsert(0)`实测保存gotify_priority=0和chat/console/personal侧栏，没有admin块；在同一INSERT内初始化并readback，调用方setting不覆盖，不改Root/历史/导入。
- PUT `/api/user/`：ID、非空用户名必填；允许 role 省略/0或原角色，不通过资料写改角色。只写 username/display_name/group/remark 与精确更新proof允许的密码；Admin仅能重置严格低级用户，Root保留来源同级例外。**Go 的 map 更新会把省略/空/null 的 group、display_name、remark 清空**；要保留它们须提交当前值。只有实际组变化或密码变化推进一次 auth_version，并撤销全部浏览器会话；不删除 PAT 或 API Key，后续访问仍检查实时用户身份/权限。财务、status、邮箱、绑定、setting 等客户端字段忽略，不成为写指令。
- POST/PUT 成功严格为 `{"success":true,"message":""}`，没有旧 Nest 扩展 data。业务参数/层级错误为 HTTP200 false，Go ApiErrorT保留message_key；普通查无记录不伪造翻译键；匿名401、入口权限/PAT scope不足403、未实现敏感能力501、真实数据库错误去敏500。

普通用户名/显示名/邮箱/备注按来源结构校验码点及类型，即使字段随后丢弃也不接受错误类型。JSON 已不精确的整数拒绝，不能让客户端财务字段变成隐式算术。分页兼容 p、page_size/ps/size 和未知排序回 id desc；同值按 id desc 固定。资源安全边界保留每页最多100，负页/负size回安全缺省，不复制 Go/GORM 负 LIMIT 导致无界读取的旧行为。

创建锁序是 GO_OPTIONS shared → AUTHORIZATION_POLICY exclusive → 空邮箱（本入口不写邮箱，无实际邮箱锁）→ affiliate 分配命名空间 → actor 用户 → session/PAT → 新用户/账户创建收据。先零余额插入并核对真实 INSERT RETURNING，再由 Billing 唯一写入配置初始额度和系统日志，核对最终真实身份/余额；不接受客户端余额或邀请奖励。用户名占用包括软删。资料写使用真实 UPDATE RETURNING，并在权限规则/撤销浏览器等全部事务内副作用结束后，再次SELECT目标用户核对真实最终行，触发器抑制/改写、回滚、旧 actor/目标快照均不能报告成功。不会修改现有账本、Key余额或推广资产。

U2权限写按Go更新顺序：目标/请求角色校验先于`admin.user.update/{user_id}`，非空密码或非null显式矩阵（含`{}`）都消费一次proof；短/过长更新密码在消费后返回HTTP200普通文案`Password must contain between 8 and 128 characters.`。Admin提交显式矩阵会在同一资料事务末尾被Root门拒绝，资料/资金/规则整笔回滚，但proof不恢复。Root非null矩阵只替换提交的已知resource，`resource:null`清该资源override，`{}`不全清；整体null/省略不消费proof，Root对普通目标隐式清known overrides，未知资源原行保留。权限变更本身不推进auth_version、不撤销PAT或浏览器；密码/实际改组仍撤销浏览器。

创建普通用户仅用`ordinaryAccountPreferencesJSON()`；Root新建Admin10只用无参`administratorAccountPreferencesJSON()`，按真实Go `FinishInsert(10)`逐字Admin fixture保存admin块在前、setting:false。两个factory没有Root100入口、不共享可变对象，不回填历史/导入或其它创建入口。`GET /api/authz/catalog`按原Go AdminAuth向有效Admin/Root开放，PAT另需静态user:read，不要求矩阵写proof，返回Go固定三个资源的七项动作及root/admin角色；它是能力目录，不代表每个宿主已实现。

U3保留enable/disable/promote/demote，U4现追加manage soft delete和严格低级hard identity purge；安全重置层级委派等未交付项仍不因删除放开。025 manual quota 分支保持原样，由Billing有符号安全钱包/actor层级/操作收据维护。`GET /api/group/`只读Go GroupRatio名称，PAT仍需group:read，不改变Settings或组写入。

本人的 PUT `/api/user/self` 偏好、初始密码/密码轮换仍走原 Auth 宿主，Root 保存的 `account.password.set` Swagger文字保留；Users私有用户名校验复用Go20码点规则，短/Unicode来源账号可在本人表单回传同名，不改本人密码/proof/DTO。self偏好保存改为shared策略先行→用户/当前凭证锁重验→真实写入→`await projectSelfUser(client)`，返回实时权限并拒绝等待中已撤销的浏览器。没有修改Auth、Recovery、Billing、Root App/index、Settings或deployment。管理记录仍使用现有通知秘密过滤，Go 原始 setting 中的秘密不因 Admin 列表开放而泄漏。

U1 专属 `test/unit/user-admin-input.test.mjs` 和 `test/integration/user-admin-u1.test.mjs` 通过 `USER_ADMIN_TEST_DIST` 指向隔离编译输出，真实 HTTP/PG 只创建随机 `user_admin_u1_*` schema，结束删除自己的 schema。测试先在旧实现记录 Admin403/缺模块 RED，再验证普通创建/登录、role0/group零值、白名单财务/绑定、只读PAT scope、浏览器撤销而PAT保留、锁等待期间身份/目标变化、创建设置/affiliate锁及真实写入故障。旧 Users 和 account-creation-http 回归保留金额、actor、entrypoint、receipt/钱包强断言，以合成DB按用户名读取新ID适配无data成功合同；不依赖旧响应扩展猜测落库。

Go owning golden 使用固定归档副本的原 production controller/model，加本域 httptest、真实 AdminAuth+合成session、SQLite :memory:，无listen/main；官方 Go1.26.10 容器实际运行 `--network none`。24个叶子（含父总29个命名）测试通过，覆盖创建role0/省略角色、创建/更新group差别、列表/搜索/详情层级及财务输入丢弃。该结果没有冒充Go PG方言或其余用户业务已完成。


创建/更新成功同时生产旧`security_audit_events`兼容记录与Root `AuditWriterService`的Go `audit_logs`。owner归操作者，入场显示名/角色/凭证方式与固定模板请求在首次认证后冻结；row.username留Root Writer按记录时lookup，op保留create原role（0仍记0）/新username，update写前username/id，仅非self追加target_user_id。真实已消费proof只读method并按实际事实输出password_reset/admin_permissions_updated；不记录proof散列、Bearer、密码、邮箱Token、完整body或完整矩阵。两个审计sink都只在业务提交后尝试，任一故障不得把已落用户/奖励报失败或诱使重发资金；拒绝/回滚操作没有success事件。完整审计reader、存储、来源导入和其它producer由其独立模块负责。

U1解析/真实HTTP回归沿用`USER_ADMIN_TEST_DIST`；U2专属`test/unit/user-admin-permissions.test.mjs`、`test/integration/user-admin-u2.test.mjs`通过`USER_U2_TEST_DIST`指定独立输出。Host与实际App一样先注册Auth静态self再Users动态ID，合成身份/金额只写随机`users_u2_*` schema并清理，不读私有来源或发付费请求。覆盖partial/nil/空对象、Go bool:null、proof消费/错误context/低级层级、初始额度与receipt、矩阵抑制写回滚、提交后审计故障、密码撤销浏览器而PAT保留、self当前matrix和行锁等待撤销。旧Users/U1/create-receipt断言仅按新来源合同更新，保留真实金额与receipt强验证。

Go证据为固定f756归档副本、官方Go1.26.10、network-none：U1实际controller/model合成httptest/SQLite（无listen/main），U2 typed `model.User`与`common.Unmarshal`实际叶子验证nil/空map/resource:null/bool:null；Admin10偏好另由真实`InsertWithTx→FinishInsert`运行golden固定。只声明这些目标合同，没有宣称原Go整仓测试或实际线上全部授权宿主完成。

本批冻结验证基线为正式6f4c53e（Root Writer743、Auth minRole优先）加自身精确11路径；其它并行Auth/Channels/Importer WIP不进入本域冻结。最终fresh编译/build/定向/启动证据另附manifest，不把定向结果冒充整仓或生产已部署。

独立review的规则AFTER INSERT触发器原可在第一次资料校验后改目标quota；现最终核对放在规则/会话等全部业务写之后，profile、auth_version、旧财务/绑定/setting任一漂移整Tx回滚，并从该最终行生成管理DTO。原单一反例与会话撤销AFTER触发器均实际返回500，用户/规则/会话全回滚，单次proof仍已消费。create最终回读原已在权限和Billing全部写后，位置保持。

## U3 四个状态/角色动作

POST `/api/user/manage` 的 `enable/disable/promote/demote` 按Go `controller/user.go:1094–1240`执行。入口Admin>=10和PAT静态`user:write`不变；先Unscoped读取目标/检查层级与动作保护，再消费`admin.user.manage/{user_id,action}`单次proof。Admin只可启停严格低级目标、不能promote；Root可enable自身，但不能disable/demote任何Root；promote只把低于Admin的目标改为10，demote非Root非普通用户改为1。业务拒绝HTTP200 false，来源ApiErrorT保留message_key；凭证/proof错误401/403，实际存储/终态不符500并整Tx回滚。

proof独立消费后，业务事务先exclusive policy锁，再按actor/target ID升序锁用户，锁内`assertSecurityActor`检查当前status/auth_version/原grant/真实过期与session/PAT；`assertPermissions(...,[])`沿稳定Core检查同池真锁及READ COMMITTED。重新检查当前层级和非软删目标后，才写role/status。真实变化递增一次auth_version并撤销全部浏览器；同状态enable不递增/不额外撤销；demote同Tx清所有已知resource的p用户override，保留未知resource/非p/legacy/source，不重置promote原有override。PAT与API Key不删除，后续仍按当前角色及权限检查。

目标完整行、会话和原始规则在目标DML前固定，UPDATE RETURNING必须确实一行；全部规则/session副作用后再次SELECT，核完整用户保护字段、预期版本、会话完整集合及原规则多重集合。demote复用Authorization稳定`UserPermissionWritePlan`，在最后再次assert，不能把中途合法候选当最终成功；触发器抑制/跨阶段回写都会回滚目标/规则/会话，proof不复活。已删除PAT会通过既有FK级联删proof，测试同时证明其消费前事实、删除后不可借替代PAT复用；没有改变该凭证策略。

成功data为真实Go `common.Marshal(model.User{Role,Status})`的29字段零结构，只role/status是真实目标状态，其余ID、用户名、钱包等均0/空串，DeletedAt:null，空remark/admin_permissions按omitempty省略。不是完整目标用户，也不是只两字段扩展。黄金由固定f756生产model叶子+官方Go1.26.10禁网运行，生成器及四向量保存在本域fixtures；Node运行时不需要Go。

成功提交后才记`user.manage`，冻结入场actor/request，params仅action/写前username/id/真实verification_method及非self的target_user_id，不带body、密码、proof散列、钱包、完整矩阵或绑定资料；兼容表/Go Writer均best-effort。`add_quota`分支原资金实现保持不变，不因四动作增加manage proof。

安全差异：目标ID必须正安全整数，不复制Go id0可能查询首行的行为。正数missing ID沿实测Go未命中仍保留Id/Role0的前置语义，proof消费后scoped更新失败；软删同样不能借enable恢复。Nest原有唯一Root数据库约束不放宽，不迁移旧账号或初始化Admin菜单。本片不修改Auth、Authorization Core、Billing、数据库迁移或Root装配。测试通过`USER_U3_TEST_DIST`/`USER_MANAGE_PROTOCOL_DIST`指向隔离输出，只用随机合成schema，旧U2/manual-quota/Auth/PAT/TOTP回归另列冻结报告。

Swagger在POST/PUT `/api/user/` 和POST `/api/user/manage`均声明可选 `X-Security-Proof` 请求头，Try it out可以填写已取得的单次proof。可选只描述条件分支：创建Admin10需create/{role:10}，非空密码或显式非null矩阵需update/{user_id}，四管理动作需manage/{user_id,action}；普通创建/普通资料及add_quota不因此新增proof要求。该补充仅OpenAPI元数据，没有修改运行校验或192项回归对应的业务逻辑。

manage响应 `X-Oneapi-Request-Id`、传入Billing的trace和成功GoAudit `request_id`共用`auditRequestFacts(req, '/api/user/manage')`的服务端WeakMap UUID，不再在Controller另生UUID。客户端同名请求头或X-Request-Id不被采信。新增真实HTTP检查响应与audit row一致；原manual-quota journal/usage trace断言继续覆盖同一路径。此为Swagger之外单独修复的关联标识接线，不改变Proof、quota资金实现或actor/target授权。

## U4 删除宿主

`POST /api/user/manage` action=delete按Admin>=10/静态user:write，Unscoped读取（排purged）、Root例外或严格层级、任何Root不可删，再消费admin.user.delete/{user_id}，不是manage proof。重复soft配新proof仍成功、原DeletedAt不变、版本再次递增，200无data；原U3四动作和025quota分支保持。`DELETE /api/user/:id`先Scoped目标，严格actor>target（Root无同级例外）再相同delete proof，软目标在proof前record-not-found；成功同样无data。Core业务错误显式Go200 false/message_key，凭证401/403和真实存储500不伪装成功。

Host仅冻结入场actor/request、proof前数据库目标名，调用独立Core.execute(input,recheck)；角色/当前凭证、namespace与所有认证/财务/rules终态由唯一内核同池处理，不复制生命周期实现。删除不清Casbin overrides、不退款/发钱、不造restore。成功之后才记user.manage(action=delete)或user.delete，保留真实verification_method/revoked_access_tokens/target_user_id；proof前目标名不被等待中rename、提交后scrub空名或客户端body替换。

soft保留身份占用、Key全部字段、factor/claim和财务历史；hard真正清除可执行身份/凭证，释放原username/email/aff/GitHub，内部保留无凭证User与Key金融tombstone及不可变receipt/FK，便于既有账务终结。purged不进入公有list/search/count/详情及U3 Unscoped预读，内部标志不出DTO；软删仍可在管理列表看见。新同名注册为新ID/新策略receipt，不继承旧余额/权限/会话。Go本身物理删User/Key；Nest该财务留存差异明确公开，未宣称移除备份/加密Go档案或撤销外部provider账号。
