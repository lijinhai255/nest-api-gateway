# U2 审计存储、Writer 与选择性来源激活

本轮代码在独立Nest库提供028审计表、Go协议纯层、权限受控Reader、提交后Writer和控制面历史激活。是否对外启用以总计划的部署验收为准；不能把独立Module测试通过写成所有业务producer或源库170条已经上线。

`AuditStorageModule`只依赖唯一DatabaseModule，导出`AuditWriterService`；没有Auth/Reader依赖。Auth/Users/Channels生产者可以单向导入它。`AuditReaderModule`单独依赖Auth及Authorization，由AppModule注册。`audit_logs`不关联users或usage清理，原数字metadata为JSON而非JSONB；HTTP只显式选择19列及`other::text`，从不整行spread来源指纹/ordinal。

各producer先从真实认证结果调用`auditActorFacts(identity)`，从请求及宿主固定路由调用`auditRequestFacts(req, '/api/…')`，保存独立入场标量；业务事务仍需自己重验当前权限，审计facts不能作鉴权凭证。提交成功后`await writer.recordAfterCommit({actor,request,category,action,status,success,content,username?,tokenRef?,other?})`。Writer不接受可选SqlTransaction；只尝试一次，错误用固定warning记录，不把已提交业务改成失败或引发客户端重新发放额度/Token。它在第一次I/O之前复制全部事实，禁止raw body、URL/query、响应体、Cookie/Bearer/密码/proof。动作参数必须由producer按源白名单重建；凭证键拒绝网不代替producer白名单，也不声称能扫描任意字符串内的秘密。

Go的`GetUsernameById(id,false)`默认soft-delete scope仅查未软删用户，所以省略`username`时，Writer在记录时查活跃行名称，删除后为空。login显式传验证后的名称；`admin_info.admin_username`使用入场冻结名，不能用这次lookup覆盖。事件角色只保留入场1/10/100，其余归0供Root查看。顶层UA截512 Unicode码点，login other.user_agent保留原文。常规operation/security的row.token_ref默认空；需要PAT关联的动作按Go将不可逆指纹放指定参数，独立access_token类别才明确填写row.token_ref，绝不从身份自动推断。

Go OAuth bind callback存在明确的审计归属例外：已验证服务器flow后，失败attempt的owner仍为flow.user_id，但事件角色来自本次可选认证context；匿名为0，另一个有效browser为该browser真实角色，不能拿flow原Root角色替代。专用audit-only builder可表达这些白名单事实，不能成为AuthContext或用于业务授权；认证解析已失败而未进入Go handler、伪造/不存在的state均不构造该attempt。

Go `option.update`参数`op.params.key`是设置标识而非凭证，只在外层action与op.action同时是`option.update`、精确此路径、值为字符串时例外允许。插件通用审计另只在四个已实现管理路由模板（activate/status/dryrun/versions删除）的固定method、内外generic action、op与audit_info路由/结果完全一致时，允许精确`audit_info.params.key`为30字符以内的小写公开插件标识。它不是`op.params.key`、嵌套key或任意配置的例外；密码/secret/proof等凭证键仍拒。已知metadata由Go协议codec验证，JSON数值不经float round-trip。

## 控制面来源与重试

私有完整来源文件必须600，目标数据库须明确匹配`gateway_go_compare…`。`scripts/migrate-go-snapshot.mjs`新增`hydrate-audit`、`verify-audit`和`hydrate-channel-forms`，没有HTTP上传/导入入口。禁止在已使用复制库执行完整`import`；只对首次独立空库使用完整import。

审计激活先核完整来源JSON的原import指纹、唯一go_imports收据及全部表行数，再按ordinal逐字比对原审计行与已认证密文解密内容。首次激活要求目标audit_logs为空，在同一事务写不可变收据及来源19字段/私有归属，校验后调整序列。新完整import在原导入事务插入go_imports收据之后执行同一激活，任一失败连用户/归档/资金来源一起回滚。后续重试只校验原收据/逐字段来源，保留新Nest事件与序列，不修补/覆盖漂移。事件actor_role不按当前users角色回填；历史不重新收费，不创建会话/任务或发邀请奖励。

Reader的Node24 lossless JSON支持与文件解码是两个边界。`parseGoSnapshotJSON`保留其它业务表既有number合同，但对audit_logs对象内每个数字用reviver的原词法核对JSON.stringify结果；高精小数、不安全整数、非有限值或会被改写的数字词法均在建收据前拒绝，不能先舍入再报告一致。CLI与渠道backfill克隆、部署oneshot统一使用该decoder。若原`other`导出为JSON文本string（SQL显式`other::text`），内部数值及重复字段不经普通JSON对象解码，可由审计codec完整保留。旧文件/收据已经舍入时不能恢复原值，也不修改旧收据强行接受另一个来源格式。当前受保护实际来源170条已只读检查无不安全整数，亦无小数/指数词法，原import指纹不变。

渠道只在完整snapshot指纹与原channels归档逐row认证后补私有原字符串。真实id/type/created_time及七字段canonical配置均须匹配；只有NULL基线才写，已存在的可信密文不覆盖，坏密文失败，快照后的配置变更跳过。Go数据库`open_ai_organization`显式映射成原文合同`openai_organization`；来源未提供字段保持unknown，不从canonical默认值猜原文。新完整import同Tx写基线并核RETURNING/真实终态；更新抑制或触发器改写会使整笔导入回滚。GET/Provider/插件上下文不decode该私有列。

## 验证边界

真实Go codec/pagination golden、Reader的PG/HTTP与并发撤权及单statement快照、Storage独立保留、Writer真实PG故障、原始来源认证/重复激活/篡改拒绝、完整import整体回滚和渠道快照后变更跳过均有定向fixture。实际AppModule另覆盖main的ValidationPipe/filter/Swagger路由、角色带码403与资源无code403、Root self隐私、原数字HTTP输出及坏metadata固定500。

这些验证不包含真实厂商计费、邮件、支付、所有管理动作fallback审计或原Go整套功能验收；剩余producer与全量能力仍跟随总迁移计划。

固定Root源码树`5ae58a2997e82eb6bcb86a4309aa9687151d7a6d`已fresh typecheck/build、42项定向unit/真实PG/HTTP及5项启动/Worker烟测通过。随后把真实受保护完整来源在随机临时schema执行新完整import/逐字段核验：170条audit（167条事件Root、3条普通用户）、5渠道35个原字段均保持；模拟早期复制库NULL基线后受控补5、重试已有5；审计重复激活保留新Nest事件及序列，用户资金/认证字段不变，来源comparison为零差异。临时schema已删除，私有来源临时文件已移除。这是临时独立验证，公开2444206及实际对照库尚未应用028/029或启用这批producer；真正发布仍要备份、受控hydrate及全域验收。
