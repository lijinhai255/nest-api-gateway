# U4 账户删除与财务留存预览发布

后端 `aa31aaa1e92069693c3d385a8abbcd1cc7b37315` 已于2026-12-01发布至[独立控制台](https://api-docs.allstack.me) / [Swagger](https://api-docs.allstack.me/docs)。前端继续 `4b59886b99f1beb0c7971c8253de887ed7cf14ff`，原Go继续运行。

- 管理软删除使用精确 `admin.user.delete/{user_id}` proof；重复删除保留首次时间并再推进认证版本。软删除保留身份、Key、因素及金融记录，撤销浏览器并删除PAT，不能通过enable恢复，原用户名/邮箱继续占用。
- 硬清理仅允许严格低级的未删除目标；Scoped缺失/层级先于proof。当前Nest身份、口令、绑定和认证材料清除，Key摘要与密文真正NULL；私有用户/Key金融父行与原收据、流水、历史保留。私有purged标记不进入公开DTO，硬删身份可用新ID重建；不会恢复旧凭证、权限或收据。此存储方式与Go物理删行有明确差异。
- 本人删除保留Go Root proof拒绝顺序；仅成功提交后清refresh Cookie，PAT也只收到失效Cookie，不签发浏览器身份。提交后审计故障不把已完成注销误报可重试失败。
- 请求构造后，Worker以原租约、当前用户/Key和最后一步DB实时时钟确认POST准入；删除后不发新任务。已准入请求继续使用原账本结算，明确失败退款、未知结果保留待对账；不因身份删除重发POST或假造退款。
- 刷新、proof、找回密码和两种会话撤销的所有者写入与删除按相同锁序执行。独立审查发现的锁等待后过期仍提交、两条session/user-FK死锁均有真实PG原例RED和修复后GREEN。日志/导出不显示金融Key空壳名，任务补名按Go scoped用户查询，历史快照及统计金额保留。

固定Git树 `204d43bd0307c18f9013236417e7db44f43d806e` fresh typecheck/build、**481 unit / 16 contract / 842真实PG与HTTP / 5 smoke**全部通过，0失败/跳过/无OOM；提交源码树逐字相同。Go删除controller/model样本禁网执行，三个源码域和运维稿分别独审通过。旧provider读流测试曾因50ms在响应头之前超时，已改为真实响应头后触发受控超时信号；保留原生握手超时和客户端取消，私有去掉signal接线的变异例确实失败，产品转发代码未改。

实际独立库 `gateway_go_compare_20261130` 迁移至030。以下UTC时间为2026-11-30：旧API/Worker分别于`22:21:45.163` / `22:21:45.595`停稳，030于`22:21:47.473`应用，新API/Worker于`22:21:48.129` / `22:21:59.680`启动；顺序已独立核验。启动前财务与原setting/remark/group/role/status/auth_version逐字比较不变，170来源审计只verify、5渠道基线existing不覆盖，root credit receipts0、setup marker1、内部策略基线与当前规则均3。实际purged用户/Key均0；**没有对真实账号执行删除或付费验收**。

026–030原迁移SHA、私有列、partial username唯一索引、已验证约束及023默认Key金融FK均在实际库核验。API/独立Worker镜像同为 `sha256:6ffe9681d208e0e26e9c897b7a54c18bfe43b86e0b59c5980889ab2248a94735`，前端镜像保持原版本；三个容器运行且无OOM，旧7eb容器停止保留。私有目录700、api.env600，临时来源输入已移除，schema/public意图标记保留。

[对应后端源码](https://api-docs.allstack.me/source/nest-api-gateway-aa31aaa.tar.gz) SHA256：`78f9d8d229d9409660f1b3fae237eec448555a45ec70de5bd286e1a94685f390`。公网删除路径、manage delete枚举/proof声明、前后端源码下载摘要与页脚均独立核验；后端包含030/生命周期源码及LICENSE/NOTICE，不含work、实际.env/api.env或私有快照。前端包SHA仍为 `e3c9e6a03841e7c689fde0fadff9eac233cf277bb11fa24c89b8a255df2545ac`，原Go状态200。

030的partial username索引和可NULL凭证与旧身份writer不兼容，**即使尚无硬删行也不能回退7eb或更早应用**。自动回退和显式回退均核schema/能力及持久意图；保留数据库与新流水，选择同能力版本向前修复，不能恢复旧财务备份覆盖。27项运维故障模拟和源码审查已通过，未声称执行公开站点真实回退演练。

管理员TOTP/GitHub/邮箱安全重置U5、Passkey/其余OAuth、归档或备份级擦除、其它厂商/协议/支付及总计划未勾项目继续。U4发布不代表已完成全部Go业务迁移。
