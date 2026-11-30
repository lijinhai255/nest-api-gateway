# Account security — 切片 A/B/C

当前切片提供Go前端使用的浏览器会话管理和自助密码/注销仪式；TOTP/恢复码和登录挑战由C提供；Passkey、注册/找回、OAuth仍未声明可用。

- GET `/api/user/sessions` 返回最多100个本人真实活跃会话，含sid/current/login_method/ip/user_agent与Unix秒created_at/last_active_at/expires_at，不返回access/refresh摘要。
- DELETE `/api/user/sessions/:sid` 严格owner，返回`{revoked_sid,current}`；未知/他人sid404。只有刷新Cookie实际匹配被撤会话才清Cookie，避免旧标签页退出另一新登录。
- POST `/api/user/sessions/revoke-others` 返回真实`{revoked_count}`，保留当前会话。
- PUT `/api/user/self` 非空password需要`account.password.change`、空context的单次proof和original_password；新口令8–128字符、Go参数Argon2id，禁止新旧相同。不接受角色/额度字段。锁用户和当前会话后重验，递增auth_version、撤全部旧会话、签发新当前AuthBundle和刷新Cookie，保留原绝对会话期限，不借轮换延长登录。
- DELETE `/api/user/self` 需`account.delete`空context proof。Root在proof方法授权先返回SECURITY_ACTION_FORBIDDEN/403；普通用户统一生命周期软删，撤browser/PAT而完整保留模型Key，owner失效使Key不可调用。成功无论browser/PAT均只清过期refresh Cookie（不mint），失败不清，保留no-store、财务行和审计历史。

011加入auth_sessions.user_auth_version和auth_proofs.method；所有管理Bearer/刷新都与users.auth_version比对。旧数据版本在增量迁移时绑定当前用户版本，不导入Go活跃会话。A的审计表security_audit_events只存服务器选定事件及sid/计数等非凭证元数据，业务与审计同事务；SecurityAuditEventEntity可注册到根DataSource（root协调注册），当前安全事务直接参数化SQL写入。

通知投递未配置时，密码变化响应如有邮箱设置则notification_warning=true，不伪造已发送通知。setup/admin-create和本人新密码均已统一Go8–128字符+Argon2id写入；身份Argon2id/scrypt/历史bcrypt读取不变。

验证使用test/integration/security-sessions.test.mjs随机schema。失败、过期、跨会话proof不得完成敏感变化；没有外部真实SMTP/OAuth/Passkey验证成功的声明。


B新增长期管理凭证（不代替sk-模型API Key）：

- GET `/api/user/access_tokens` 返回真实`{items,legacy}`；catalog/scopes返回Go资源/动作结构、上限20、默认30天提示。未导入Go旧非scope凭证，legacy=null且DELETE legacy返回404；不伪造历史凭证撤销。
- POST绑定`access_token.generate`上下文`{scopes,expires_at}`，返回一次性`{token,item}`。nap_+43位字母数字为CSPRNG随机数，数据库只存SHA-256、末四位和grant。0永久，否则至少一小时；包含过期项的本人记录最多20个。
- PATCH:id只改名无需proof；传scopes必须绑定`access_token.update {token_id,scopes}`。DELETE:id需`access_token.revoke {token_id}`。所有owner检查在消费proof前，他人/不存在均404。
- session/access-token管理仅浏览器会话；PAT依真实method/path逐次检查resource:action。未知受保护路由fail closed。个人只读PAT不会继承root全权；控制器继续独立执行root/owner权限。新Nest专属路由必须在policy显式声明。
- proof绑定用户、凭证类型/ID、用户认证版本、scope、规范context。跨浏览器/PAT proof不可用，错context不会消费。每次令牌写入（含改名）在事务内锁用户/session重验活跃状态和认证版本、按当前角色重验grant；PAT敏感事务同时重验当前scope快照，撤销/收窄权限不能借已消费proof竞态完成操作。PAT改密需要profile:write和account_security:write，撤销全部浏览器会话、递增auth_version，不签浏览器凭证或Cookie，原PAT保留。
- 受Nest尾斜杠匹配影响，`GET /api/models`和`/api/models/`统一保守要求model:read；个人可用`/api/user/models`。U2 Core目录现按真实有效矩阵构造；各业务资源的委派权限宿主须与Root整体U2同时接入，本Core不单独对外发布。

测试：access-tokens.test.mjs以真实HTTP/PG随机schema覆盖grant绑定、防重放、owner、期限、路由scope、PAT/浏览器actor隔离与改密；access-token-policy.test.mjs覆盖静态路径优先、未知路由拒绝、默认角色授权边界。未声称Passkey、注册、SMTP、OAuth或历史Go session/PAT迁移已完成。


C提供真实TOTP/恢复码和登录第二因子：

- GET `/api/user/2fa/status` 返回`{enabled,locked,backup_codes_remaining?}`实际状态。POST setup需`2fa.setup {}` proof，返回20字节Base32 secret、标准otpauth QR URI、4个`XXXX-XXXX`恢复码和5分钟flow。秘密AES-GCM加密，恢复码bcrypt cost10，均不出现在列表/状态/日志。重开setup失效旧flow和旧pending凭证。
- POST `/api/user/2fa/enable {flow_token,code}` 绑定owner、浏览器/PAT actor、认证版本和pending factor ID，仅数字TOTP可激活；错码不消费flow，过期/actor变化409 `TWOFA_SETUP_INVALID`。成功在同一事务启用factor、推进auth_version、撤旧native session；仅浏览器actor得到新bundle/Cookie。
- TOTP遵循RFC6238 SHA1/6位/30秒、±1时间窗；5次失败锁300秒，锁过期后新失败计数从1开始。恢复码大小写/连字符按Go规范化，行锁下仅能用一次。POST disable需`2fa.disable {}` proof；POST backup_codes需`2fa.backup_codes.regenerate {}` proof，后者只接受数字认证器码、不允许用恢复码再生恢复码。替换时旧恢复码按来源保留软删元数据；禁用时硬删factor及全部恢复码。
- 有factor时step-up仅给`2fa`，锁定不会回退password；channel.key.read无factor时methods为空、password方法明确拒绝。proof有效期统一Go60秒，消费前重新检查当前method可用性，锁定因子不能沿用旧proof；方法不可用时proof保持未消费。
- 密码主认证后若启用factor，返回`{require_verification:true,flow_token,expires_at,methods}`，不签Bearer/Cookie。POST `/api/user/login/verify`和`/api/user/login/2fa`用真实TOTP/恢复码完成一次性flow，版本变化/过期/已消费都拒绝。管理员重置密码也递增目标auth_version，不能沿用旧密码已取得的登录flow。
- GET `/api/user/2fa/stats`返回真实统计；DELETE `/api/user/:id/2fa`需要root和`admin.user.2fa.disable {user_id}` proof，事务内重验root后清factor、推进目标版本、撤目标native session。Go允许root管理自身；普通管理员委派权限目前仍未迁移。
- 关键请求按Go默认20次/1200秒固定窗，支持`CRITICAL_RATE_LIMIT_ENABLE`、`CRITICAL_RATE_LIMIT`、`CRITICAL_RATE_LIMIT_DURATION`启动配置，429带Retry-After。login/login-verify用共享IP CT；verify同时用IP CT及用户`security-verification`，setup/enable仅共享该用户桶；access_tokens写入用IP CT及用户`access-token`，PUTself用IP CT。旧Nest5次/5分钟preview规则已移除；factor失败5次/300秒是独立锁定。IP由Express req.ip按入口可信代理配置解析，不自行信任XFF；main按Go TRUSTED_PROXIES默认/none/custom配置，嵌入式入口未配置Express信任规则时回退socket。

协议测试使用真实HTTP和独立随机PG schema，包含RFC固定向量、重开/过期、因子锁定后的旧proof、备用码并发、PAT轮换不签Cookie、管理员重置密码后的旧flow和配置限流边界。参考[RFC6238](https://www.rfc-editor.org/rfc/rfc6238)、[RFC4226](https://www.rfc-editor.org/rfc/rfc4226)，行为契约以本地Go controller/twofa.go、service/security_verification.go、middleware/rate-limit.go为准。

当前边界：Go历史MFA数据导入尚未接映射，importer仍明确拒绝来源two_fas/passkey非空，避免降级；原生会话access TTL仍600秒、refresh严格轮换SID，未移植Go并发refresh grace。Passkey/WebAuthn、OAuth/注册/邮件找回、RSA口令加密、legacy access_token迁移、完整Casbin委派和通知投递仍为后续切片；过期flow/会话/proof的后台清理未完成。未进行线上改动或声称真实外部凭据验证成功。

U2 Core更新PAT目录：完整`scopes`字典不随用户失权消失；`catalog`/generate/update的可授予集合由静态minRole资源与当前authz逐action矩阵组成，动态资源按Go注册顺序audit/channel/task_plugin追加。Admin经真实委派可授予audit.read/task_plugin.bind/敏感channel action；Root固定来源fast-allow。请求运行态仍为Go静态route PAT scope∩当前用户条件权限：例如PUTchannel的PAT只需要channel:write，是否需要sensitive_write或bind由宿主按当前user规则判断，不额外要求PAT包含这些动态scope；独立key.read的Root/proof限制不因此放宽。

`AuthContext.scopes`始终保存DB原grant向量，不能替换为当前有效交集；原向量用于锁内t.scopes精确重验。generate/update按policy shared→Auth当前user/credential/version/实时expiry→Authorization.assertPermissions空required验证同池真锁/READ COMMITTED并返回实时matrix→重新校验grant。Root撤权先提交则等待中的授予失败，授予先持shared则撤权等本交易提交。非READ COMMITTED属于内部部署合同错误、整笔失败；不静默修改隔离配置或借RR旧快照mint。proof此前已按来源消费，失败不假称proof未消费。

INSERT/UPDATE必须真实影响恰一行，RETURNING与所有写入（含当前producer）后的最终存储回读都需匹配服务器冻结的owner/name/hash/hint/scopes/expiry/created_at；BEFORE抑制/改写及AFTER篡改使交易回滚，不返回原始新token、不留成功审计或半更新。此片保留现security_audit_events producer，不把它重命名成完整GoAudit，历史迁移/Reader/Writer由Root另片负责。

U2 producer 后续片已把真正 GoAudit 接到 Auth/PAT 完成点，旧 private `security_audit_events` 原子安全记录继续保留。PAT generate/rename/update/revoke 成功提交且最终行回读一致后才 await 独立 Writer；类别按 Go `controller/access_token.go` 的 `recordUserSecurityAudit` 为 security。generate 参数为实际 token_id/name/scopes/expires_at/token_ref；update 另带锁内旧 previous_scopes；rename 只有 id/name；revoke 取真实 DELETE RETURNING 的 name/hash。token_ref 只是已验证SHA引用，不是原始nap_令牌，row.token_ref不自动赋值；原始凭证只交付原一次性HTTP响应。失败/回滚不产生生命周期成功事件，Writer失败不撤销已提交变更。factor/password/login/OAuth对应清单见 Auth README，未实现 provider/legacy 操作不伪造事件。

`requireUser(req,minRole=1)` 和 PAT helper 的服务端角色门按 Go middleware/auth.go 先当前角色、后静态route scope；双失败先403 AUTH_INSUFFICIENT_PRIVILEGE，拒绝前不更新 last_used。0/NaN/非正安全整数 minRole 是内部配置错误，不能关闭角色门。requireRoot 先100门后保留 exact100，锁后凭证/实时expiry/原grant与权限规则重验均保留。

U4所有身份删除经独立AccountLifecycle内核，Auth/Users作为proof和审计宿主，内核不反向依赖Auth。硬删在内部保留私有User/Key财务父行但真正删除live凭证、hash/cipher、factor/flow/claim；公开身份入口按不存在处理，模型Key不因金融父行保留而重新可用。这是有明确说明的存储差异，不是Go物理删除逐字相同，也不是恢复入口。现有MFA、PAT scope/原grant、proof上下文/单次性/TTL不因删除放宽。

## U5 管理TOTP

GET /api/user/2fa/stats接受Admin10和user:read PAT，统计保Go分母Scoped users、分子Scoped enabled factors（不JOIN owner），可高于100%，0用户为0.0%。一位小数按实际Go binary64精确ties-even，16用户1因素=6.2%，不使用toFixed或改Billing舍入。

DELETE /api/user/:id/2fa源顺序为Admin/静态user:write、ID、Scoped目标、Root例外或严格低级、admin.user.2fa.disable/{user_id}、enabled因素。未enabled也先消费proof再返回来源业务200。成功固定Two-factor authentication reset/message_key/data:null，同事务硬删因素/backup、版本安全+1、撤全部browser，保PAT/Key/其它flow/金额/规则；pending MFA依旧版本自然失败。无新Cookie/凭证，包括Root self。因素验证/本人setup/disable等原错误合同保持。
