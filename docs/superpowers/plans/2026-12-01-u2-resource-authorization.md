# U2 资源委派、PAT 与审计实施计划

> For agentic workers: 按 executing-plans/TDD 分域执行，以独立审查和根装配验收为发布门。用户已授权继续全量Go迁移，本计划承接总计划，不先发布局部放宽权限。Root协调共享接口/SQL序号和精确提交，禁止混入并行WIP。

**Goal:** Root可创建Admin/写矩阵，Admin可按源层级重置低级用户密码；真实渠道/插件绑定操作消费当前权限；PAT按Go契约发放/验证；审计有真实存储/读取与源历史，形成同一可验收垂直片。

**Baseline:** 公开244420690d3dbfa289625d4ebbc918c3fe567ef7，代码文档59a4ba0；268单测/16契约/522PGHTTP/5烟测全绿并已部署。固定Go f7561205e2b0da1ce72b885cd917b8baf07ffac0。U3角色/状态、U4删除、U5其它安全重置与其余厂商/支付仍独立后续。

## 所有权与合并门

| Owner | 独占范围 | 本轮必须形成的真实能力 |
|---|---|---|
| C | authorization/*、users/*、普通/Admin偏好pure helper、本域tests/README | 同池assertPermissions、当前矩阵/Root创建Admin/敏感更新及源proof消费时点；不改Auth/Billing/Root装配 |
| B | auth/*、security的PAT/proof范围、本域tests/README | 异步安全权限投影、PAT字典/当前可授予/stored grant区分、锁内授予复核、原proof/factor/session边界 |
| A | channels/*、plugins/request-processing绑定宿主、private raw helper、029与ChannelEntity、本域tests/README | 每条已实现route/action/条件字段的真实授权、Go原字符串比较、同Tx写入、锁外有界网络admission |
| C (Reader独立窗口) | audit-reader/*、专属unit/PGHTTP与本域计划 | 已经冻结的协议消费与权限受控查询；Root负责App装配 |
| Root | AuditStorage/Writer、028、其它Entity/index/App/filter、Go importer/受控hydrate、实际AppModule测试与发布 | 无循环依赖的真实审计、170条源审计保留/读取、私有渠道原字符串来源补齐、精确403出口与全域验收 |

Authorization Core、Auth/PAT Core与029/pure raw已经分别冻结、审查和提交，Reader也已独立17项PG/HTTP验证并提交；Root App装配另通过6项实际HTTP及5项启动/Worker烟测。Users、Auth与Channels/现有Root插件真实消费者已冻结、独立审查和定向验证；Root完整合批PG/HTTP及受控部署仍为发布门，当前公开2444206尚未开放本片矩阵写。每片列精确路径→RED/GREEN→冻结SHA→独立review→精准commit，不直接push/deploy。

## 固定合同

1. AuthorizationModule只依赖Database，无Auth循环。C提供`assertPermissions(client, actor:{id:number;role:number}, required:readonly Permission[]):Promise<PermissionMatrix>`；actor必须由同client的Auth.assertSecurityActor重验得到，helper不认证凭证。真实pg_locks证明先持shared或exclusive，不在深处临时补锁；强制READ COMMITTED，拒绝旧RR snapshot，不把线性化强化冒充Go原有锁。Root/member pure fastpath按源阈值，在合法client校验后不因无关坏规则查询破坏。
2. C专用AuthorizationPermissionDenied为源403 `{success:false,message:'Unauthorized, insufficient privileges'}`；Root filter只对此class保留精确信封，不按字符串识别，不破坏其它Auth codes或v1/pg的OpenAI出口。
3. B保留同步serializeUser基础白名单（无remark）；公开`projectSelfUser(row,client?)`异步投影所有self/AuthBundle出口。视图不在user锁之后补policy锁；资源写/PAT授予依完整事务锁内重验，UI矩阵不作写凭证。issueSession失败同Tx回滚，不留会话/Cookie。
4. PAT按Go两层：原grant精确包含静态route scope ∩ 当前user实际条件权限。PUT channel静态channel:write，不额外要求PAT持sensitive_write/task_plugin.bind动态scope；catalog/grant仍按当前可授予交集。AuthContext.scopes保留DB原向量，不能拿有效交集替代锁后凭证比对。未知route与session-only边界保留。
5. user create role10须Root+admin.user.create/{role:10}；role100 proof上下文可否签发先Go golden，业务不能创建第二Root。update新密码或任何非null矩阵（含{}）需admin.user.update/{user_id}，矩阵Root-only；Admin密码重置低级目标按源允许。层级/消费顺序、role1 create附矩阵、null/{}均实测，不猜proof未消费。Root/Admin新账号偏好分别用Go role10 golden，现role1 helper/Root setup/旧数据不变。
6. task_plugin.bind额外条件仅Go task_plugin_key/task_extend_plugin_keys；request_plugins改setting原字符串需write+sensitive_write，源无额外bind；GET请求实例列表仍bind。原Root插件编译/安装/源码/版本/marketplace不随bind开放。type60/61/task绑定等未接宿主仍501。
7. Root key reveal保留原额外Root/精确proof/PAT静态secret_view，不因matrix放开。常规channel PUT的status任何presence按源拒绝，状态走operate端点；unknown空值/null不可经parser删除后逃过条件分类。

## 锁与出站

确实需要设置时GO_OPTIONS→policy shared/exclusive→既有registry/plugin全局锁（按A逐宿主确认）→email/provider/affiliate所需锁→稳定user ID升序→当前session/PAT→业务实体。现有独立writer不得形成反向路径。矩阵撤权exclusive与资源writer/PAT grant shared持至commit；每次读取当前规则，禁止永久进程cache。

外部test/fetch等只在短Tx内核角色/静态scope/条件权限并冻结可信admission与配置指纹；锁外有界网络，结果按CAS更新原配置。无预算只用合成upstream，不持全局策略/user锁跨无限请求。不能入口Can后另开无actor交易，也不能结果回写覆盖撤销后的新配置。

## 028 Audit 与来源

Root分配028-audit-logs.sql，独立保留audit_logs，不接usage清理/TTL或级联删用户。Storage/Writer仅DB/Common；Reader依Auth+Authorization+Storage，由App单独装配，Auth不得反向拉Reader。

非Root查询始终过滤事件冻结actor_role为1/10，unknown0只Root；self强制owner并清username过滤，即使Root self也剥other.root_info/admin_info/audit_info。不能查当前users.role回填历史。动态字段int64/JSON数字不经float64舍入；正常筛选、分页、event_id排序与源controller/access_token.go及model/audit_log.go做Go golden。

Writer接口须明确区分事务内事件和提交后best-effort管理事件，不用可选client魔术。各域仅传服务端冻结actor/request/action白名单facts，不传raw body/URL/query/response、Bearer/Cookie/proof/密码/上游秘密；log.username与admin_info入场名按Go各自时点处理，不捏造相同保证。旧security_audit_events不自动冒充完整审计。

Root已只读核授权快照：170条audit、170个唯一ID/event，事件role100为167、role1为3，无超JS安全整数；casbin3条与当前seed逐tuple等效。只对已加密归档经provenance/ID映射验证后受控hydrate，不重新导入用户/余额/凭证或运行Go。第一次审计hydrate必须在新producer对外启用前、目标空表的同Tx写入并实际核验；重试靠不可变来源收据，不能覆盖Nest新事件。保留源完整字段，错误不伪造[]。

## 029 渠道原字符串

A分配029-channel-source-forms.sql，仅加channels.go_form_ciphertext TEXT NULL及私有Entity列。冻结helper合同见work/channels-u2-source-form-contract.md：七字段base_url/openai_organization/header_override/param_override/setting（nullable pointer）、other/settings（string）；元数据不含key，逐field canonical指纹仅用于漂移检测，绝不代替Go raw相等。

请求presence、解码raw、已知stored raw和实际post-write结果分开。Go Gorm nil pointer/空scalar skip须Go真实持久化golden；不能把请求null记成实际清空。新建/写回metadata同Tx、真RETURNING及终态readback；坏密文/identity/version固定失败，合法field漂移只变该field unknown。legacy unknown出现对应字段须sensitive_write，不猜空值。

Root独占importer/受控backfill：仅原5渠道无基线行，在id/type/created_time和archive转换的当前七字段匹配时从可信源赋知识；不覆盖已存在可信基线，不重导其它属性/财务，changed-after-snapshot反例必须skip/拒绝。open_ai_organization来源别名显式映射。普通GET/插件ctx/Provider/审计不decode回填raw，不因新密文扩大现有secret可见性；此边界不承诺历史GET raw字节保真。

## 实施与验收清单

- [x] C Core：真锁/同池/READ COMMITTED/冻结输入/撤权前后/fastpath，专用403类及源Go阈值对照（4a6cd73）。
- [x] B Core：login/self/refresh/MFA/password/GitHub完整异步视图；PAT字典/授予/原grant、旧grant撤权与无关scope不误401；精确proof和等待到期（0c0d1dc）。
- [x] A Core：029迁移/私有Entity/纯helper，真实GoCreate/Update nil与零值golden，坏密文/移植/漂移、JSON键安全、post-write readback（988ec65）。
- [x] Root Core：028/Writer/Reader/Source hydrate/精确403（946c041、47c3782、743b350、92d205a、1bbf68a）；Go actor-role/self/筛选/metadata数字golden、源170与归档逐字段/秘密不可见。
- [x] C Users：Root创建Admin（078919f）、普通Admin密码重置、矩阵partial/null/{}、proof消费时点，组/认证版本/资金/defaultprefs/旧Root保护不退化。
- [x] A真实资源：27现有宿主完整角色/静态PAT/条件动作/绑定/批量/Copy/priority/短网络admission；不以49路由声明替代未实现宿主。
- [x] B/C/A按Root Writer稳定接口接本片Auth、Users创建/更新、Channels及现有Root插件管理的真实producer；审计故障不伪报已提交资金/token失败，不重复mint或泄露敏感信息。
- [x] Root实际AppModule全域合批冻结，源golden/真实PG并发/完整旧能力/启动与Worker验证；不能先发布矩阵写再补消费。
- [x] 精确Git提交及对应源码、复制库备份、先hydrate再打开新producer/public路由、字段不变及Go/Worker/HTTPS验证；旧容器保留，回退前保护已发生的新权限/审计语义，不冒称已在线演练。

U2完成后仍不代表全量Go已迁移；总计划其余未勾选项继续。

### 2026-12-01 合并回归前进度

Auth/Security/GitHub真实producer已提交`217d577`，Users的proof/矩阵/Admin创建与低级密码重置已提交`078919f`；事务末尾核验修正已由独立触发器原例验证。其它39个已实现Admin入口统一先角色后PAT scope，两个models路径按原Go区分，提交`0cc23f3`。根装配加旧fixture隔离`65af015`，固定树24项实际App/Reader/Users PGHTTP及5项启动/Worker烟测通过。Channels v2的470unit/16contract及定向真实PG已关闭NULL数值与跨行批量终态问题，插件activation抑制写入假成功正在修复；不将这些定向结果视为全域发布验收。公开版本仍2444206，复制库未启用028/029。

渠道/插件最终43路径已关闭NULL数值、7类跨行终态与插件active/enabled/删除/源码/级联/option真落库问题；474unit/16contract、108本域与Relay/Jobs PGHTTP及独立5项原例均通过。根Writer严格路由key例外0dc56ea修复了Go公开插件标识被凭证键拒绝导致的审计漏记，Root6项unit与B独立22项相关验证通过。完整合批与发布仍待Root固定Git验收，不能用本域数据替代全域结果。

最终装配审查发现并关闭跨resource终态问题：旧逻辑可在第二resource的AFTER副作用后把已核deny改回allow且返回200。现规则mutator在首DML前冻结完整目标subject计划、全资源后统一核，Users在Billing/session等全部副作用后再次核同client原plan。固定9f正式6叶真RED→修正源码8项PG/HTTP全绿（7叶+父），包含双向改写、未提交unknown、创建资金/receipt、撤会话与implicit clear回滚、proof保持已消费及异client/伪plan拒绝；全域最终Git验收仍另跑。

U2最终5cf9056已完成固定Git清洁全量474unit/16contract/742真实PGHTTP/5smoke、独立整体审查，并受控公开发布。真实复制库先028/029+170历史核验/5原文基线，再API/Worker；全部原资金和账户配置保持，源码双包公网SHA一致，原Go健康，244旧三容器停留保留。公开后禁止降回不懂U2的旧授权版本；操作控制16项离线验证不冒称实际回退演练。发布详情见[记录](../../releases/2026-12-01-preview-5cf9056.md)。U2在本文件明确的现有宿主范围完成，U3–U5/其余宿主继续。
