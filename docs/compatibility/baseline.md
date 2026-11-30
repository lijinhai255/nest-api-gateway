# 固定迁移基线

- 线上Go镜像：`personal/new-api:0028385058a1-amd64`；镜像revision标签：`0028385058a1960afa7ce394482e570e3b983752`。
- 本地参考源码：`f7561205e2b0da1ce72b885cd917b8baf07ffac0`。实际运行源码与线上revision比较只有`AGENTS.md`不同；不包含业务变更。
- 前端模板基线：`frontend-routes.json`，303项；原始调用方/字段/副作用审计见`api-coverage-baseline.md`。
- `node scripts/audit-routes.mjs <docs-json文件或URL>`只统计路由形状，不把catch-all或路由数量当成业务完成。
- Go relay/router中前端未直接调用的入口另外登记；Go原本明确未实现的分支需要保留对应错误契约，不能伪造可用。

## 对照数据

2026-11-30已只读取得38表快照并保留完整Go备份；另备份了原Nest库。新对照库与Go、旧Nest库独立，不修改源库。快照/连接串/密钥不在仓库或公开源码包内。

实际映射：users2、channels5、api_keys13、usage_logs356、models6、vendors2、go_quota_data39、go_perf_metrics31、task_history13、预填组0。所有38张源表另逐行AES-GCM加密存档；旧会话只作为存档，不能用来登录Nest。13条历史任务已映射为只读历史，不生成jobs/预留/扣费；尚未映射业务的源表仍仅存档，不将存档行数冒充模块完成。

对照器比较各映射表的全部显式字段、ID和计数；秘密解密后只在内存比较，报告只输出表/字段定位；还检查选项和每一条加密原始存档。历史日志没有伪造的Nest reservation，因此导入不会重复扣款。

## 当前状态

**仓库代码已到 `ca8fbcd`，本批未部署。** U5 已实现宿主完成同一固定树的 501 unit / 16 contract / 880 PGHTTP / 5 smoke，0失败或跳过。当前公开预览仍为下述 `aa31aaa`；代码验收不能代替线上发布或真实厂商联调。

2026-12-01独立预览已切换至后端`aa31aaa1e92069693c3d385a8abbcd1cc7b37315`、前端`4b59886b99f1beb0c7971c8253de887ed7cf14ff`，地址https://api-docs.allstack.me，Swagger为`/docs`。API与显式独立Worker使用复制库`gateway_go_compare_20261130`；原Go仍为https://ai.allstack.me，旧Nest库gateway保留。旧Nest账号不自动迁入比较库，预览使用Go快照中的用户名及原密码哈希；实际账号登录仍待用户验证。

切换前逐字段核对真实复制库，结果`ok:true,differences:[]`。Go源快照未保存ServerAddress（使用进程默认值），Nest独立库额外保存加密的`ServerAddress=https://api-docs.allstack.me`作为已记录的数据库选项适配。除明确的环境适配外，快照值未变。快照不是实时同步，新操作只改变独立库。

对应冻结树02bda2ba通过205单测、8静态契约、279真实PG/HTTP集成、5启动烟测，0失败/跳过；512MiB容器无OOM，生产依赖审计0漏洞。源码包SHA256、真实HTTPS文档/前端/401/404、原Go状态、Worker启动均复核通过；13历史任务未生成job，切换前pendingJobs为0。随后022根整合4971bf6通过206单测/8契约/305PG及HTTP/5烟测并已部署。升级前后真实用户余额/used/请求计数及推广字段逐字未变，历史credit为0；随后19030e4完成并部署023默认Key、IP/pin、024Root初始化与实际入账核验：210单测/8契约/351PG及HTTP/5烟测全绿。当前Go复制Root仅补一条system_setup运行marker，root_bootstrap_receipts为0，财务字段逐字未变；此Nest运行元数据不重写Go存档或映射业务字段。随后ef99198的具体组可计费选择器、默认模型CRUD及Go模型匹配经Root独立编译/84项定向回归和二次窄审后部署。随后5c1267b发布025有符号钱包、人工journal和免费准入生产根装配，金额字段仍不变；随后2a400cb发布专用Key只读usage/log与生产共享日志map修正，线上两条路由实际401/CORS204/文档及源码验证通过；随后86ccbef发布026/027生产装配、邀请码三入口和锁后凭证真实到期重验，财务字段仍不变；GitHub维持关闭、027无HTTP放宽。页脚附加对应前后端源码链接为部署env内容，不改原Go Footer。随后2444206发布有界工具/structured、U1 Admin普通用户管理、本人备注隐私和三入口新账号Go偏好；268unit/16contract/522PG与HTTP/5smoke全绿，现有财务和setting/remark/group/role/status/auth_version不变，实际工具价只读预检通过。随后5cf9056发布U2完整现有宿主委派权限/PAT/Users/Channels/插件管理与真实审计，474unit/16contract/742PGHTTP/5smoke全绿；028/029实际核170历史审计与5私有渠道基线，财务和原账户配置逐字保持，三个新容器运行无OOM，原Go正常。随后7ebbb38发布U3用户启停/提权/降级，478unit/16contract/776PGHTTP/5smoke全绿；原财务/账户配置不变，历史审计/私有基线只验证不重复导入。随后aa31aaa发布U4管理/本人删除、身份与Key live凭证硬清理及任务准入/在途财务保留，481unit/16contract/842PGHTTP/5smoke全绿；实际026–030及索引/约束/023 FK、公网源码摘要/文档已核验，原财务/账户配置和Go保持。旧API/Worker停稳后迁移，030禁止回退旧writer，即使零purged；不恢复旧财务快照。部署与回退细节见[当前发布记录](../releases/2026-12-01-preview-aa31aaa.md)。

全量Go迁移仍未完成。独立协议测试使用合成厂商/邮件服务；真实付费推理、外部邮件投递、支付、OAuth等不以样本代替验收。静态Go路由408声明及原5动态未知已固定注册分类/隔离运行时清单（11项），有源码和权限链证据，不能据此计算业务完成比例。
