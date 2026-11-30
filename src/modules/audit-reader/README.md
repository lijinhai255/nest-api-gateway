# 独立 AuditReader

本模块只读取Root持有的`audit_logs`，没有Writer、私有归档导入、迁移或根App接线。当前只在独立测试Host加载；Root完成Storage/Writer/filter/App整体装配后才宣称生产入口可用。

`GET /api/audit`先真实Admin认证，再在同一默认READ COMMITTED事务按policy shared→用户/凭证锁重验→当前role→`assertPermissions(audit.read)`顺序读取。`GET /api/audit/self`需要UserAuth和静态PAT `usage:read`；同样先取policy锁，锁内当前id固定owner，忽略query.user_id/username。全站PAT仅静态`audit:read`，仍须当前用户真实资源权限；不会为其它动态动作新增PAT scope门槛。

角色/凭证/资源授权在参数解析前，不能用坏参数掩盖401/403或继续使用撤销后的grant。参数完全复用Root纯`parseAuditFilter`，其`AuditFilterError`转为Go200 `{success:false,message}`；角色不足沿Go Auth门槛返回`AUTH_INSUFFICIENT_PRIVILEGE`，audit.read矩阵拒绝才抛C专用无code类型。最终Root全局filter按类型只保留资源拒绝的无code信封，不能凭相同message删掉Auth错误码；Reader不复制另一套全局filter。SQL/元数据失败固定500 `Unable to read audit logs`，不返回部分页或假空列表。

SQL白名单只选Go19列，`other::text AS other_json`交Root lossless协议，绝不选择私有`source_fingerprint/source_ordinal`，不读取owner当前角色。nonRoot只见事件冻结`actor_role IN(1,10)`；Root全站也可见未知0。self metadata总剥离admin_info/audit_info/root_info，即使本人是Root；Root self不过滤冻结角色。

单条statement中的NOT MATERIALIZED CTE+count LEFT JOIN page保持同一快照，空页仍有真实total，不升级RR。排序严格`created_at DESC,event_id DESC`。总数与Go整数超过JS安全范围时仍输出JSON number原词法，不能先舍入或改为字符串。Root的`projectAuditRecord`负责19字段及metadata类型验证，Reader不另写简化版投影。

来源固定Go f756：router/api-router.go331–332、controller/access_token.go345–396、model/audit_log.go26–68与139–211；本站单statement快照/锁内当前凭证重验是迁移线性化强化，不冒称Go原有相同SQL与锁。

专属unit通过`AUDIT_READER_TEST_DIST`指向独立编译输出；PGHTTP仅用合成随机schema/本机临时HTTP，无真实归档、Go生产库或付费厂商。具体冻结/验证结果由本片完成后报告；Root audit协议/028实体是外部依赖，不将其文件夹进本域提交。

本片已在固定Auth Core `0c0d1dc`加自有8路径、B最终协议2代码文件（冻结包`7ff54ad2...`）与Root `899afce`冻结028 SQL的独立副本fresh编译通过。5项unit与实际HTTP/PG共17命名项全部通过，0skip；源协议/迁移不纳本域提交。另记录缺接口、空页viewer/owner保护与真实HTTP角色错误码的RED→GREEN。未因文档/纯helper交付宣称Root实际App已接线。

PG覆盖了正常/空页filter排序、角色冻结与self去元数据、PAT静态scope、等待策略锁期间撤权/降级/撤销session、单statement门闩中并发提交新事件仍同snapshot，以及真实JSON原词法/列int64到HTTP不舍入。SQL关系失效和known metadata坏类型都返回真实固定500。Root filter的实际App最终验收仍需独立确认：仅`AuthorizationPermissionDenied`无code，角色/PAT Auth异常保留其code，200参数错误不经过异常filter；Root主入口的普通ValidationPipe不应将Record查询过滤为伪空参数。
