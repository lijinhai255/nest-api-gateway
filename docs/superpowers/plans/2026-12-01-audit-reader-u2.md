# U2 AuditReader 实施计划

仅新增audit-reader域、专属unit/PGHTTP及说明，不改Root audit-storage/protocol/028/实体/index/filter/App/Auth。Root已批准接口和锁序，本文落实该设计，不提前开放Users矩阵写。

精确owned路径：`src/modules/audit-reader/{audit-reader.module.ts,audit-reader.controller.ts,audit-reader.service.ts,audit-reader.query.ts,README.md}`、`test/unit/audit-reader.test.mjs`、`test/integration/audit-reader.test.mjs`与本计划。

1. 写缺接口/查询合同RED，随后固定19列与单statement count/page查询、分页投影；不SELECT私有source字段，不关联owner当前角色。
2. 真实HTTP宿主先requireUser，再global min10/self min1，然后同Tx policy shared→Auth.assertSecurityActor→当前role重验→assertPermissions(global audit.read/self [])→parseAuditFilter。参数错误只返回Go200 false；Auth/权限不由参数错误掩盖。
3. 查询沿默认READ COMMITTED，仅一次带count LEFT JOIN page的CTE statement。ORDER BY created_at DESC,event_id DESC；空页保留total，SQL和metadata错误整页固定500、不伪[]。
4. Unit验证固定列/参数化/大整数/空页；真实随机schema PGHTTP验证冻结角色、Rootself去metadata、owner强制、filter/排序/PAT静态scope、权限/角色/凭证并发失效、单SQL snapshot与故障去敏。
5. 依Root028/协议稳定blob冻结当前基线+本8路径和显式外部依赖，排除其他WIP；fresh编译/定向验证并报manifest，holdreview、不stage/commit。

来源固定Go f756：router/api-router.go331–332；controller/access_token.go345–396；model/audit_log.go26–68,139–211。事件actor_role而非当前用户role决定nonRoot可见性；Root self不筛actor_role但一律self metadata。Root协议负责Go解析/19字段与losslessJSON，本域只查询及认证交易编排。真正Archive170导入、Writer/存储/根接线仍Root持有。
