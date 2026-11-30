# API Key 只读用量与日志

来源是固定Go基线 `router/api-router.go:310–316,370–372`、`middleware/auth.go:459–535`、`controller/token.go:293–360`、`controller/log.go:185–203`、`model/log.go:141–173` 和 `model/log_other.go:229–280`。此模块不调用Go服务或真实厂商，不写财务数据，不使用管理会话作为Key权限。

Root最终显式导入 `KeyUsageModule`；本域无SQL、无App装配变更。仅本模块两条路径启用与Go相同的CORS和CT/IP关键限流：OPTIONS在限流/认证之前204，GET先计IP桶再认证。两个接口共享既有PG CT桶，429保留Retry-After。响应禁止缓存。

GET `/api/usage/token/` 返回特殊 `{code:true,message:'ok',data}`，data包含object=`token_usage`、name、total_granted、total_used、total_available、unlimited_quota、原CSV映射model_limits、model_limits_enabled、expires_at。expires_at是秒，-1映射0。remain和used各自安全，但相加合法Go int64可能超过JS安全范围；用Node24 JSON.rawJSON保留精确JSON number词法，不报假错误、不改成字符串。CSV空整体为{}，非空原项保留空白、空项和__proto__/constructor模型名。只有Key当前allow_user_quota_query=true才附user_quota `{total_available,total_used}`，wallet保留有符号值，不输出其它owner资料。

GET `/api/log/token` 只按已认证token_id查最新id DESC最多1000行，不接受外部Key/owner/paging/模型过滤。Go Log字段逐项投影，展示ID从1开始，channel_name恒空；其它日志字段/原始名字和trace快照保留，旧无快照live行才回退当前名称。即使Key owner是Root，other也强制普通投影，删除admin_info/root_info/audit_info/channel_id/channel_name/channel_type/reject_reason。保留公共JSON数字词法、合法null map与未变化原字符串；损坏JSON、数组或非map标量为{}。无数据库内部引用、密文、账本快照或完整identity spread。

ReadOnly允许已过期或耗尽Key，仍拒显式status2、软删Key/owner、停用owner和IP不符；不因读取改为状态3/4。普通模型/任务TokenAuth仍使用025严格余额/状态/期限门槛，签名artifact另走原能力授权，未改动。Go raw Key/sk-Key及精确Bearer/bearer前缀只在readonly接受。usage controller还二次要求恰好两段Bearer；因此raw log认证成功不代表usage可省略Bearer。旧Go48位Key后缀在log认证被剥离，但usage二次原Key查询按Go返回HTTP200业务失败；Node自身43位base64url Key包含的'-'不会被误截断。

ApiKeys创建/修改支持strict boolean allow_user_quota_query；创建遗漏false，更新遗漏保留，false真实关闭。owner/当前角色、组、模型pin、IP、会话版本等原事务锁与校验保持。只改Key元数据，不修改用户钱包或消费计数。

验证入口是 `test/unit/key-usage.test.mjs` 与 `test/integration/key-usage.test.mjs`：专门Swagger契约、原Go信封、unsafe奇数合计、metadata原始数值、模型原项/prototype键、flag CRUD、signed wallet隐私、只读权限/状态/期限/IP/软删、Root日志普通投影、latest1000与名字快照、原始认证形态与二次Bearer、CORS及共享CT先后时序。所有PG写入合成随机schema，HTTP仅在本地fixture。
