# 验证记录：2026-11-30

## 后端

- Node.js24：类型检查、Nest构建通过；npm依赖审计0 vulnerabilities。
- 单元测试11/11：上游协议、主机白名单、模型映射、SSE、重定向、响应上限、取消/超时、文本预算和Relay生命周期。
- 真实PostgreSQL隔离集成47/47：认证、用户、API Key、渠道、账务和完整App调用链。随后新增的状态能力回归1/1通过。
- 冒烟5项通过：启动/健康、Swagger/OpenAPI、匿名模型调用拒绝、Worker关闭和非法端口。
- 完整链路：root初始化→普通用户→分配额度→渠道→Key→普通调用→Playground SSE→用量/仪表盘→费率配置→错误退额/未知用量保留→删除Key即时失效。
- 独立审查发现的路由冲突、预留期间取消、中途usage误结算、退额整数溢出、定价endpoint形状均补回归后关闭；复核无新增P1/P2。

自动测试的上游为本地HTTP协议样本，**没有调用真实付费模型**，因此没有真实厂商效果/费用验收结论。

## 前端

独立提取、冻结安装、类型检查、生产构建、迁移fixture83/83通过；新增导航兼容回归25/25通过。全量lint继承上游147 errors/66 warnings，涉及的87文件提取时字节一致；本次修改文件lint通过，完整说明保存在前端 `docs/VERIFICATION.md`。

真实浏览器已通过5173同源代理登录Nest3100并显示控制台；模型/费用/日志/渠道/Key的HTTP完整行为由后端契约测试验证。没有宣称所有原版前端菜单都已支持。

本次导航修改搜索并阅读 Modern Web Guidance `navbar`；只补既有能力映射，没有新增响应式布局或Popover模式。

## 部署

服务器43.135.178.253上真实构建Node24多阶段镜像，并以非root用户运行独立API容器；专用PostgreSQL保持独立数据卷。API只发布宿主回环3310，数据库只发布回环35439，Caddy通过Docker网络代理。

`https://api-docs.allstack.me/docs` 与 `/docs-json` HTTPS200；文档包含53路径/63操作。证书校验正常。现有Go网关 `https://ai.allstack.me/api/status` 在新增代理后仍200。新增域名之前保留Caddy配置备份，验证通过后重载。

文档之外的真实厂商、异步任务和商业生产能力仍需按 README 范围继续实现与验收。

## 2026-11-30 TypeORM 持久化升级（本地验证）

- Node.js 24.21.0、TypeORM 1.1.3、pg 8.23.1；官方 npm registry 安装，无 force/legacy-peer-deps，npm audit 0 vulnerabilities。
- 先在原 pg 实现运行新用例，确认 `DatabaseService must own the real TypeORM DataSource` 断言失败，再实现。
- `npm run typecheck`、`npm run build` 通过；独立 `work/typeorm-dist` 编译及新 ORM 套件首轮通过。
- 最终 `npm run test:unit` **11/11**、`npm run test:integration` **57/57**（原 47 + ORM 10）、`npm run smoke` **5/5**。
- ORM 新集成在随机 `typeorm_test_*` schema 先按旧 SQL 建表并登记原文，再写入用户/渠道/Key/账务/日志；切换 DataSource 后验证数据和表集合未变。包括真实关系、历史 ID 无新增 FK/cascade、URL search_path、BIGINT、安全结构化 RETURNING、事务 Repository/SQL 回滚、并发行锁、迁移校验失败清理/重试、销毁重启。
- 原四个历史 `.sql` 内容没有变化。生产源码不再创建独立 pg.Pool；TypeORM 是唯一连接池所有者。
- 本次未运行真实付费模型请求、未部署或重启现有服务、未修改 Go 数据库；该记录不表示新版本已经上线。Go/Nest/未来 Python 各自维护独立数据库。

## 2026-11-30 Go兼容首批整合验证

冻结代码树`6f70752661a5ec00df3dc2231f8ac179680787f8`在Linux Node24.21.0隔离容器完成锁定安装、构建及类型检查；后续仅补充注释、格式及本验证文档；TypeScript AST核对运行逻辑和类型结构不变。

- 单元测试112/112、真实PostgreSQL集成175/175、启动/Swagger/鉴权/Worker/无效端口烟测5/5，全程0失败/跳过，容器exit0、OOM=false。
- 使用独立临时PG、internal Docker网络与合成厂商HTTP服务；不访问真实付费推理，不写Go、旧Nest或实际对照库。
- 独立审查发现的启停后旧MFA flow复活、旧预览价格被默认价覆盖、SSE较早usage被继续沿用、请求字符串落入价格快照、本地白名单错误保留预算均已红灯复现并修复回归。
- `/api/models`参考目录与`/api/models/`管理员元数据按原Go区分；原Go插件参考名覆盖规则保留，目录不代表当前执行宿主已经安装。
- 原Go快照全字段核对及13历史任务补录另已完成，历史记录没有重新执行/扣款；导入CLI异常不输出原始秘密。
- 线上仍是旧Nest预览版本；本记录是代码整合验收，不代表全量Go迁移、复制库切换或真实厂商/支付/OAuth验收完成。

本机SSH数据库隧道曾间歇超时，因此改用服务器临时隔离库；临时库最初128MiB tmpfs不足导致WAL写满，调整为512MiB容量/384MiB内存并从空库重新完成上述整轮验证。原业务库未受影响。


## 第二批根装配：系统设置与持久任务

- 冻结代码树 `4105f4319799555e37e8795b30b7834728c945df`，仅已提交业务与根装配文件，不混入其他并行WIP。
- Linux Node24 / 独立internal网络PG：build、48项设置/权限/定价/Seed3D真实任务/渠道/观测测试、5项启动烟测通过，exit0 / OOM=false。
- 设置验证覆盖root/PAT精确scope、session-only支付声明、秘密加密与不读回、CAS、降权、审计故障原子回滚、公开数组类型/弱缓存、导航访问与倍率匹配别名。
- Seed3D原有PG/HTTP套件改用正式RuntimePluginSourceModule，验证实际API/Worker装配的源码pin与Schema；不再以测试专用bridge代替。
- Compose显式API关闭消费者，worker profile无HTTP端口；静态config -q验证通过。实际显式Worker启动/关闭另有隔离测试。
- 邮件恢复、钱包兑换与历史导入的独立业务回归见对应模块README；此处不是全量迁移/线上数据切换/真实付费请求验收。


## 第二批完整候选验收（2026-11-30）

冻结树 `02bda2baf34036f44cb8c76995635ff77279eff0`，基于已提交 `523f4d4` 与45个明确根装配路径，排除后续022奖励WIP。

- Node24.21 / 独立Linux容器512MiB、1.5CPU / internal临时PG：typecheck、build、205单测、8静态路由契约、279真实PG/HTTP集成、5启动烟测全部通过；0失败、0跳过，exit0 / OOM=false。
- 整轮含真实注册/邮件绑定、作用域权限与撤销竞态、Go计费表达式来源、Gemini最新usage、请求/回复插件、IPC容量/生命周期、任务源码pin/幂等/租约/对账/产物、钱包/兑换与历史导入、NDJSON/认证期间断连/真实FETCH故障清理、独立显式Worker启动和SIGTERM关闭。
- 独立审查确认关闭：公开过期PAT匿名降级、Resend激活不完整、Gemini旧usage沿用、计费param取错转换后body、one-shot提前归还OS槽、导出认证等待断连与live日志名字漂移。相关RED→GREEN与边界说明在对应模块/计划。
- 当前源码与冻结树的41个TypeScript/JS语义AST一致；3个编辑器格式化文件相对原HEAD AST无变化，未覆盖或回滚用户格式。
- 前端 `4b59886` 两文件窄修通过真实Nginx协议/日志检查，release:build生成与Git逐字节对应源码包；未改变UI/认证/依赖。
- TLS邮件测试需要openssl CLI，仅测试环境补装；生产依赖仍使用Node原生TLS。Compose API固定关闭消费者，worker profile无公开HTTP端口；合成变量config -q通过。
- 真实Go、旧Nest和实际对照库没有参与本轮写测试；没有真实邮件、收费推理或支付调用。部署与实际复制库核对另行记录。

全量Go替换尚未完成；非零注册奖励/默认Key（022后续批）、OAuth/Passkey/委派权限、其他厂商和多模态、订阅/在线支付、审计/运维等仍有明确剩余范围。


## 022注册奖励根装配

2026-11-30，金融提交468eff7与根冻结树b97feb99（不含后续默认Key/IP WIP）在512MiB Node24独立容器、临时PG随机schema通过typecheck/build、206单测、8静态契约、305PG/HTTP集成、5启动烟测，0失败/跳过。新增根HTTP覆盖真实Settings更新、邀请声明gate、基础37+邀请5=42、邀请人推广7及count+1、三笔事件/日志、生产Repository关系、重复请求及默认Key501无部分用户。

独立审查冻结金融468eff7另跑22/22，包含真实001..021旧钱包/历史日志升级原022后余额/事件不变、无历史收据；根冻结b97feb99编译与9项设置单测通过，元数据关系/nullable actor/NO ACTION也核对。当前公开运行1cf9不含022，后续部署另记。


## 023能力声明与Key安全策略整合

根固定树7e4130f5（基于79f6d08，排除024/下一selector WIP）通过typecheck/编译、64项实际设置/生产根HTTP/默认Key/创建/PG元数据/IP策略/TypeORM及5启动烟测，0失败/跳过。RED先观察DefaultUseAutoGroup/Demo未知501；GREEN验证ENV true+auto false真实签Key且生产Receipt.defaultKey可查询、ENV true+auto true不留用户、ENV false不受auto影响及Demo真实显示语义。Root独立核对023密码注册同事务/唯一链接/原Go生成字段及6e8 IP/地址族和decoder后模型pin。当前公开4971已验证，023/IP及本根声明未混入该镜像。


## 024生产根装配与022实际入账核验整轮

2026-11-30：a2ce704的Root独立bootstrap、f180dd5注册资金RETURNING核验、023默认Key、6e8 IP/pin及根实体注册统一冻结493b072f。Node24/512MiB独立容器typecheck/build、210单测、8静态契约、351真实PG/HTTP、5启动检查全绿，0失败/跳过。仅一次旧ApiKeys测试硬编码Root余额0出现RED；改成真实创建前后钱包相等（不放宽Key不动资金合同），固定后完整重跑通过。实际production Root fixture先复现缺两实体RED，再验证Repository关联/100M/两模式/无signup与Key副作用/重启不补钱。

独立窄审72f33151的两实体/NO ACTION与f180逐字段资产守恒通过；本域29项启动/旧Auth及22项创建资金、62项关联HTTP另有记录。数据库触发器抑制/改写被合成故障用例发现并修正，未在真实库观察此类故障；不是线上事故。固定源码不含尚在开发的selector或signed025，不以已写WIP为完成。当前公开部署仍4971，下一发布另记。


## ef99198选择器与默认模型CRUD

固定提交ef991981全源码typecheck/编译、Root独立84项定向unit/HTTP/PG回归全部通过（59.65秒，0失败/跳过）；包含C片原62项及Root初始化/默认Key生产关系、纯模型/IP合同。B逐段核对Go来源、完整metadata冻结编译与5纯策略测试，无确认P1/P2。随后单独构建部署ef99198，仍用同一复制库；金额字段不变、历史Root未发钱、marker保持1、Worker和原Go健康。025/026 WIP均不含此源码包；后续完整回归另记录。


## 025有符号钱包生产根装配

资金提交85d1bfb、动态注册盘点f81b4e0与9个根路径冻结树`6f9a8f634668d3c5105b4a15097839895ad96a98`：生产注册ManualQuotaAdjustment实体/日志关联；人工操作非chat追踪号保留，空用户名冻结，接收方IP及管理员信息按角色隐藏；NDJSON与列表共用投影。Settings实际接入免费模型预耗开关，新快照冻结准入策略，旧快照不随设置重解释。

- 根装配先有6项真实生产App RED，修复后54项定向测试全绿。独立审查核对元数据、投影、Go来源，无确认P1/P2。
- 冻结402703d4全量typecheck/build、216单测、16静态契约通过；394项真实PG/HTTP中393通过，唯一失败为旧gateway测试仍假设没有人工type1日志。先前另一硬编码计数及有限Key余额省略为0的fixture也已按真实Go契约修正，未放宽运行时。
- 最终6f9a8f63只修第二处计数4→5；gateway、identity及生产manual根装配15/15、5启动烟测全部通过，重新typecheck/build通过。这是完整运行加失败项关联回归的证据，不冒称一次完整394/394。
- 本域另有216单测、188项关联PG及触发器抑制/改写故障注入；负数导入/退款/抵债、人工journal原子性与提交后展示日志失败均覆盖。
- Node24隔离容器及随机PG schema，无实际Go写入、真实厂商/邮件/支付调用。此源码不含026或Key只读宿主WIP；部署结果另记。

动态Go注册另由f81b4e0固定：5个未知点已分类，隔离Go运行时11项及Node静态16项通过；109候选绑定/108内层路由仅为注册证据，不是业务完成率。


5c1267b随后已部署：同一复制库升级025，实际用户财务字段前后逐字相等、历史bootstrap0/marker1。对应源码SHA、HTTPS文档/前端/401/404、Worker与原Go健康已验证；无真实账务测试写入。旧ef991容器及备份保留，signed历史兼容回退前置检查已上传，未在线演练。


## Key专用只读用量/日志根装配

55371b2切片通过typecheck/build、218单测及89项关联PG/HTTP；Root核对固定Go readonly/auth/controller/log-other来源，显式AppModule注册KeyUsage。生产根fixture用真实元数据/路由验证Swagger、过期耗尽读取、signed owner额度仅flag允许、Root-owned Key始终普通投影、匿名CORS且会话不是API Key。

根冻结223d8810通过35项Key/CRUD/manual生产PG与5烟测；随后发现共享普通日志的合法null-map错误变成{}、根数字17错误当rawJSON对象，两项均先真实production RED。最终树`be7daece0d87a4c0e0c8ae313dc2defc06d6f931`修正null/标量合同，保留空属性名超安全大整数词法，通过fresh typecheck/build、18项生产根/历史/实际cursor导出/取消与5烟测，0失败/跳过。API Key普通推理准入未放宽，不向管理会话开放readonly。独立窄审App与null/数字来源无新增P1/P2；没有真实凭证或厂商调用。


2a400cb已随后发布，复制库财务字段逐字未变，root bootstrap0/marker1，新Worker与原Go健康。实际HTTPS新增两条路由已文档化、未认证401、匿名OPTIONS204；对应源码SHA和旧代理401/404通过。未使用真实Key或修改Go数据，发布细节见releases记录。


## 026 GitHub、027内部权限与生产根装配

026业务cc342781含35个精确冻结路径；Root注册OAuth两实体、027权限实体与display_name TEXT，装配真实OAuthModule、设置/公开client_id与注册发现及首设密码文档。实际App先复现metadata缺失/状态缺字段/state501，再完成真实设置、Root既有GitHub登录、per-state Cookie、单次回调、负钱包不发奖、Repository关联与关闭provider出站前拒绝。

最终根冻结`f1ae4c066fcbacbecd5f4c7bd208426d795ab393`：Linux Node24/512MiB隔离容器typecheck与编译、232单测、16静态契约、468真实PG/HTTP、5启动烟测全部通过，0失败/跳过。完整PG267.2秒；合成厂商/邮件、随机schema，不写Go或实际复制库。Compose附加公开页脚变量另用合成配置config -q通过，不部署实际商户。

已真实RED→GREEN关闭：合法129/1024显示名存储错误、邀请码碰撞归属歧义（非空全行唯一/软删占用、三入口统一分配、抑制/改写实际读回）、nonce Path导致pending限制不生效、原前端oauth_register_enabled误关入口。真实Cookie jar、锁事件和源前端条件分别验证，不只检查对象字段。两个旧fixture因VARCHAR/TEXT复用同一参数导致42P08，改成相同值的独立参数，断言未放宽；OAuth套件自身保存/关闭/恢复CT，生产限流未降低。

B综合165、锁事件9与A独立53项通过，原同一P2样本现已GREEN。027 U0由C独立7unit/10PG/原Go authz10顶层测试通过，Root核对owning Go policy/role/adapter/override并重跑7unit；没有HTTP controller/权限放宽或私有策略加载。完整用户管理、其余OAuth/Passkey与外部真实服务验收继续按计划。

随后U1的进一步并发验证发现既有assertSecurityActor使用事务开始时间判断过期；修复与等待锁后的真实时间重验另行记录，未因前一完整候选通过而跳过新确认P2。


### a16f9d6锁等待后的真实到期重验

C用真实U1 HTTP复现GO设置锁等待：旧helper以BEGIN时间判access expiry，返回200并创建用户；修复后相同样本401/0行独立GREEN。B新helper先固定user/credential，保留当前status/deleted/version/scopes和行锁，再用第二条SQL对已锁同一凭证采样DB clock_timestamp，浏览器access/absolute均须有效，PAT0仍永续。只把首次WHERE改clock_timestamp不足：不变user/session/PAT tuple等待的对照版3样本全部真实RED，第二条锁后检查修复。

提交a16f9d6精确3路径；final c991清单逐blob一致、fresh编译及8项PG全绿。关联原Auth/PAT/MFA/会话/创建/人工额度/设置/GitHub125项通过；3个Root fixture因手工tsc未复制既有builtin资产而启动失败，补齐Nest资产后这3套24项全部通过，无业务断言失败，覆盖合计149项。修正早期行锁fixture的QueryRunner返回形状后才记录真实RED，不将fixture异常冒作安全证据。未使用真实用户、厂商或邮件。


86ccbef随后已部署，实际复制库金额字段逐字未变、Root旧款receipt0/marker1；026/027 SQL指纹、TEXT/邀请码索引/3条内部seed/0 claims已核验。HTTPS新路由文档、错误state403、原setup形状及两份源码SHA通过；浏览器确认源码两个链接可见并保留原署名。GitHub仍关闭，Worker和原Go正常，详见86发布记录；后续Tools/U1/Auth备注隐私候选不在此镜像。


### 2444206：Tools / U1 / self隐私 / 三入口新账户偏好

固定提交244420690d3dbfa289625d4ebbc918c3fe567ef7，从Git archive建立清洁验证容器（删除旧源码、dist和work，仅保留锁版本node_modules，创建空合成.env），fresh typecheck/build0，268/268单测、16/16静态契约、522/522真实PG/HTTP、5/5启动烟测通过，0失败/跳过，OOM=false。真实PG整轮372.0秒。合成身份/SMTP/GitHub/供应商HTTP，随机schema，不连接Go/真实复制库、不发真实邮件或付费推理。源码包SHA9e31630d2011caf186450c7c28e2cc1fa82281ac442417fc95aa81d936c2bf93。

原33bf候选完整513项出现5叶/2父旧测试失败，分别依赖旧Nest create/update成功data、更新省略username、管理员email写入；4个fixture按Go实际合同调整，邮箱并发唯一赢家、余额/绑定及MFA旧flow失效断言保留。57240cb4相关33全部绿；最终244整轮522覆盖修正和B新账户prefs，不能将首轮写为513全绿。

新账号prefs最后completePrimaryLogin写last_login_at之后再次实际回读，故障触发器样本200 RED→500 GREEN；无user/claim/奖励收据/钱包/defaultKey/session或refresh Cookie残留。旧/Root/个性化配置保持，普通Admin创建由C同一Go golden验证。

已实际部署，公开文档/匿名401/源码SHA/当前页脚、原Go200、独立Worker及现有账户financial+setting/remark/group/role/status/auth_version逐字不变。工具价实际复制库只读预检通过；026/027迁移内容、索引及内部3seed/0claims/0历史Root receipt/1marker再核通过。GitHub保持关闭。细节见[244发布记录](releases/2026-12-01-preview-2444206.md)；真实现有账号登录与外部服务正向验收仍未完成。


## 2026-12-01 U5 已实现管理员安全操作验收

代码提交 `ca8fbcd036b44622ca66fcff3c4990a47a0d903a`，parent `c31b6952a6d9ce6bf1017274d9dbcbb50a443a66`。提交源码树 `906bca522839648596eed8ec79ee424215650e3f` 与实际验证的固定 Git 树逐字一致，35 个路径按清单逐 SHA 核验。只包含现有 TOTP、GitHub 和 email 管理宿主、纯 Go 兼容协议及错误投影，不新增 SQL、Billing、Worker 或模块装配变化。

同一树从 Git archive 在全新源码/输出目录执行 Node24 类型检查、Nest 构建、**501 unit / 16 contract / 880 真实 PG与HTTP / 5 smoke**，全部通过，0失败、取消或跳过，容器无 OOM。完整 PG/HTTP 耗时 `565.2` 秒。PostgreSQL 使用随机隔离 schema；上游、邮件及身份均为合成样本，不调用真实付费模型或修改业务复制库。

范围包括 Admin 角色/PAT scope 优先级、Scoped 目标与 Root 例外、精确 proof 上下文及重放、真实 TOTP/恢复码清除和会话失效、GitHub claim 与 email 清除的原副作用、锁后当前身份/目标复核及完整终态读回。Go 16用户/1启用统计为6.2%，Unicode15/float64固定向量与来源控制器样本归档。

首个29路径候选的501unit/16contract通过，但880PG为863通过、17失败：10个旧角色错误 expected 缺来源 message_key、1个依赖前一失败导致未执行授权写的审计用例及6个父失败。只在6个旧HTTP测试中追加10处来源字段，保留资源无code/key、权限、锁和财务等断言；独立审查与定向39项通过，随后本次最终35路径整轮880全部通过。中间一轮曾按用户暂停要求中断，不计为完成；上述结果为恢复后的完整执行。

纯协议、宿主、错误出口和6个旧fixture改动分别有独立审查；锁后已删除目标 Date 错误、长type缺proof优先级及合法refresh尾斜杠差异均保留真实反例并已关闭。Claude Code入口（当前配置GLM-5.3）额外完成错误出口两文件只读审查；其关于模型路径资源错误形状的条件建议经调用点和OpenAI协议合同核对，不构成当前缺陷。该模型报告不作为已执行测试的证据。

**按本批交付范围只提交、推送代码，不执行部署。** 当前公开预览仍为 `aa31aaa`、业务库仍为030；未启用新版本API/Worker、未重导入数据、未对真实账户重置或解绑。全量Go业务、真实厂商/邮件/OAuth/支付验收仍未完成；后续功能等重新安排。
