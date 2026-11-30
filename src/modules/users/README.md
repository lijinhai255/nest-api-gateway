# Go 用户管理 U1

U1 支持有效 Admin（role=10）和 Root（role=100）读取用户、创建普通用户及修改普通资料。身份和 PAT scope 继续由既有 AuthService 校验；每次事务内先锁策略、按用户 ID 升序取 actor/target 行锁，再调用 `assertSecurityActor` 并重验当前角色/目标。角色、proof、权限矩阵、删除和资金副作用没有拆成单独的“入口放宽”。

来源为 [QuantumNous/new-api](https://github.com/QuantumNous/new-api) 及贡献者的 `f7561205e2b0da1ce72b885cd917b8baf07ffac0`，主要是 `controller/user.go`、`model/user.go`、`router/api-router.go` 与 `service/authz`。这是这些合同的 Nest/TypeScript 改写，保留根 LICENSE（AGPLv3）和 NOTICE 的来源/署名。原 Go 仓库只读，不读取真实私有 Casbin、业务数据库、邮件或厂商凭证。

- GET `/api/user/`：Admin 可列出所有角色、同级/Root 和软删记录；没有逐条套详情层级。响应为 `success/message/data.{items,total,page,page_size}`，软删标志保留 Go 的 `DeletedAt`，创建/最后登录时间为 Unix 秒；created_at排序也按可见整数秒，同秒id desc。管理JSON严格按Go字段白名单，不带self的sidebar_modules，空remark按Go omitempty省略。
- GET `/api/user/search`：同样包含软删；keyword 对 username/email/display_name 使用 Go PostgreSQL 的 LIKE（保留来源通配符与大小写语义），合法数字还匹配 id。group 精确；合法未知 role/status 仍按该整数筛选；语法非法的 role/status 忽略；status=-1 只软删，其它 status 只非软删。
- GET `/api/user/:id`：普通 Admin 必须严格高于目标，不能读自己/同级/Root；Root 可读自身/同级。目标不存在、软删或层级不符是 Go HTTP200 `success:false`。详情附只读的有效 `admin_permissions`；它不代表 U2 的可编辑矩阵、Auth 投影、PAT 可授予能力或渠道等宿主已完成接线。
- POST `/api/user/`：用户名 TrimSpace、非空且最多20 Unicode码点；密码8–128码点。创建 role 省略/0 都显式落为1；Admin 创建同级拒绝，Root 创建 Admin 仍501。仅用户名、密码、显示名进入 Go cleanUser；group 任意输入均丢弃并为 default，客户端 id/status/财务/邮箱/绑定/备注/setting 不写入新账号。创建邀请码复用 B026 `allocateAccountAffiliateCode`、活动事务全局命名空间锁和026非空唯一索引，软删代码继续占用；不复制旧随机码分配。最终新账号偏好复用纯 `ordinaryAccountPreferencesJSON()`，按Go `FinishInsert(0)`实测保存gotify_priority=0和chat/console/personal侧栏，没有admin块；在同一INSERT内初始化并readback，调用方setting不覆盖，不改Root/历史/导入。
- PUT `/api/user/`：ID、非空用户名必填；允许 role 省略/0或原角色，不通过资料写改角色。只写 username/display_name/group/remark 与原 Root proof 流程允许的密码。**Go 的 map 更新会把省略/空/null 的 group、display_name、remark 清空**；要保留它们须提交当前值。只有实际组变化或密码变化推进一次 auth_version，并撤销全部浏览器会话；不删除 PAT 或 API Key，后续访问仍检查实时用户身份/权限。财务、status、邮箱、绑定、setting 等客户端字段忽略，不成为写指令。
- POST/PUT 成功严格为 `{"success":true,"message":""}`，没有旧 Nest 扩展 data。业务参数/层级错误为 HTTP200 false，Go ApiErrorT保留message_key；普通查无记录不伪造翻译键；匿名401、入口权限/PAT scope不足403、未实现敏感能力501、真实数据库错误去敏500。

普通用户名/显示名/邮箱/备注按来源结构校验码点及类型，即使字段随后丢弃也不接受错误类型。JSON 已不精确的整数拒绝，不能让客户端财务字段变成隐式算术。分页兼容 p、page_size/ps/size 和未知排序回 id desc；同值按 id desc 固定。资源安全边界保留每页最多100，负页/负size回安全缺省，不复制 Go/GORM 负 LIMIT 导致无界读取的旧行为。

创建锁序是 GO_OPTIONS shared → AUTHORIZATION_POLICY shared → 空邮箱（本入口不写邮箱，无实际邮箱锁）→ affiliate 分配命名空间 → actor 用户 → session/PAT → 新用户/账户创建收据。先零余额插入并核对真实 INSERT RETURNING，再由 Billing 唯一写入配置初始额度和系统日志，核对最终真实身份/余额；不接受客户端余额或邀请奖励。用户名占用包括软删。资料写使用真实 UPDATE RETURNING 和事务内最终行核对，触发器抑制/改写、回滚、旧 actor/目标快照均不能报告成功。不会修改现有账本、Key余额或推广资产。

敏感范围仍留后续垂直片：Root 创建 Admin、任何非null显式 admin_permissions（包括 `{}`）501；Admin 重置密码尚未开放；Root 既有 `admin.user.update/{user_id}` proof、密码派生和会话撤销保持。promote/demote、Admin enable/disable、软删、安全重置层级委派和金融安全硬删没有在本片开放，硬删仍501。025 manual quota 分支保持原样，由 Billing 的有符号安全钱包、actor层级、操作收据及锁维护，不需要上述资料 proof。Users表格/表单立即请求的 `GET /api/group/` 同Go AdminAuth放开给Admin，只读现有GroupRatio名称、PAT仍需group:read；不改变Settings或任何组写入。authz/catalog仍Root-only留U2，完整委派目录/其余管理读取待对应宿主片。

本人的 PUT `/api/user/self` 偏好、初始密码/密码轮换仍走原 Auth 宿主，Root 保存的 `account.password.set` Swagger文字保留；Users私有用户名校验复用Go20码点规则，短/Unicode来源账号可在本人表单回传同名，不改本人密码/proof/DTO。本片没有修改 Auth、Recovery、Billing、Root App/index、Settings 或 deployment，也没有重新发布这些能力。管理记录仍使用现有通知秘密过滤，Go 原始 setting 中的秘密不因 Admin 列表开放而泄漏。

U1 专属 `test/unit/user-admin-input.test.mjs` 和 `test/integration/user-admin-u1.test.mjs` 通过 `USER_ADMIN_TEST_DIST` 指向隔离编译输出，真实 HTTP/PG 只创建随机 `user_admin_u1_*` schema，结束删除自己的 schema。测试先在旧实现记录 Admin403/缺模块 RED，再验证普通创建/登录、role0/group零值、白名单财务/绑定、只读PAT scope、浏览器撤销而PAT保留、锁等待期间身份/目标变化、创建设置/affiliate锁及真实写入故障。旧 Users 和 account-creation-http 回归保留金额、actor、entrypoint、receipt/钱包强断言，以合成DB按用户名读取新ID适配无data成功合同；不依赖旧响应扩展猜测落库。

Go owning golden 使用固定归档副本的原 production controller/model，加本域 httptest、真实 AdminAuth+合成session、SQLite :memory:，无listen/main；官方 Go1.26.10 容器实际运行 `--network none`。24个叶子（含父总29个命名）测试通过，覆盖创建role0/省略角色、创建/更新group差别、列表/搜索/详情层级及财务输入丢弃。该结果没有冒充Go PG方言或其余用户业务已完成。


创建/更新成功还按 Go owning `recordManageAuditFor` 生产本地 `security_audit_events`：user_id归操作者，admin_info显示名/角色/凭证方式在首次认证后冻结；op保留create原role（0仍记0）/新username，update写前username/id，仅非self追加target_user_id。Root密码重置从已消费proof的SHA256元数据只读真实method，并记录password_reset/admin_permissions_updated事实；不持久化proof散列/原凭证、密码、邮箱Token或整body。生产器只在身份/资金事务commit后尝试一次，SQL/元数据故障仅通用告警，不把已提交用户或奖励报告成失败；被拒绝/回滚操作不写success事件。完整Go audit查询/失败兜底/权限host仍属计划8，不能把本地producer当已交付audit API。


默认偏好有固定Go运行golden fixture `test/fixtures/go-ordinary-user-setting.json`，role省略/0/1的原Go创建输出完全一致；Node逐字/语义和新创建后真实登录都对照此fixture。共享纯factory只实现ordinary role1，供后续独立注册片复用；本片没有把它接入Recovery的`setting='{}'`或GitHub OAuth的`setting='{}'`，这两入口同类副作用仍是后续明确缺口。


本片最终验证基线为固定514ae4f（含Auth凭证锁后实时过期检查与本人备注隐私修复）加自身12文件；其它并行WIP不进入冻结。Node24.21.0 fresh TypeScript编译、相关unit/真实HTTP/随机PG整轮64/64通过（含父测试），没有跳过/取消。包含本片、旧Users/创建收据、U0角色/规则存储及Auth本人隐私8项；不把它称为全仓全部测试或线上验收。所有新默认偏好、audit producer、字段/错误/锁边界均有独立RED日志。
