# Account security — 切片 A/B

当前切片提供Go前端使用的浏览器会话管理和自助密码/注销仪式；尚未声明Passkey、TOTP、注册/找回、OAuth已可用。

- GET `/api/user/sessions` 返回最多100个本人真实活跃会话，含sid/current/login_method/ip/user_agent与Unix秒created_at/last_active_at/expires_at，不返回access/refresh摘要。
- DELETE `/api/user/sessions/:sid` 严格owner，返回`{revoked_sid,current}`；未知/他人sid404。只有刷新Cookie实际匹配被撤会话才清Cookie，避免旧标签页退出另一新登录。
- POST `/api/user/sessions/revoke-others` 返回真实`{revoked_count}`，保留当前会话。
- PUT `/api/user/self` 非空password需要`account.password.change`、空context的单次proof和original_password；新口令8–128字符、Go参数Argon2id，禁止新旧相同。不接受角色/额度字段。锁用户和当前会话后重验，递增auth_version、撤全部旧会话、签发新当前AuthBundle和刷新Cookie，保留原绝对会话期限，不借轮换延长登录。
- DELETE `/api/user/self` 需`account.delete`空context proof。root禁止；普通用户锁内重验后软删账号/模型Key、撤会话，清Cookie，保留财务行和审计历史。

011加入auth_sessions.user_auth_version和auth_proofs.method；所有管理Bearer/刷新都与users.auth_version比对。旧数据版本在增量迁移时绑定当前用户版本，不导入Go活跃会话。A的审计表security_audit_events只存服务器选定事件及sid/计数等非凭证元数据，业务与审计同事务；SecurityAuditEventEntity可注册到根DataSource（root协调注册），当前安全事务直接参数化SQL写入。

通知投递未配置时，密码变化响应如有邮箱设置则notification_warning=true，不伪造已发送通知。setup/admin-create和本人新密码均已统一Go8–128字符+Argon2id写入；身份双格式读取不变。

验证使用test/integration/security-sessions.test.mjs随机schema。失败、过期、跨会话proof不得完成敏感变化；没有外部真实SMTP/OAuth/Passkey验证成功的声明。


B新增长期管理凭证（不代替sk-模型API Key）：

- GET `/api/user/access_tokens` 返回真实`{items,legacy}`；catalog/scopes返回Go资源/动作结构、上限20、默认30天提示。未导入Go旧非scope凭证，legacy=null且DELETE legacy返回404；不伪造历史凭证撤销。
- POST绑定`access_token.generate`上下文`{scopes,expires_at}`，返回一次性`{token,item}`。nap_+43位字母数字为CSPRNG随机数，数据库只存SHA-256、末四位和grant。0永久，否则至少一小时；包含过期项的本人记录最多20个。
- PATCH:id只改名无需proof；传scopes必须绑定`access_token.update {token_id,scopes}`。DELETE:id需`access_token.revoke {token_id}`。所有owner检查在消费proof前，他人/不存在均404。
- session/access-token管理仅浏览器会话；PAT依真实method/path逐次检查resource:action。未知受保护路由fail closed。个人只读PAT不会继承root全权；控制器继续独立执行root/owner权限。新Nest专属路由必须在policy显式声明。
- proof绑定用户、凭证类型/ID、用户认证版本、scope、规范context。跨浏览器/PAT proof不可用，错context不会消费。每次令牌写入（含改名）在事务内锁用户/session重验活跃状态和认证版本、按当前角色重验grant；PAT敏感事务同时重验当前scope快照，撤销/收窄权限不能借已消费proof竞态完成操作。PAT改密需要profile:write和account_security:write，撤销全部浏览器会话、递增auth_version，不签浏览器凭证或Cookie，原PAT保留。
- 受Nest尾斜杠匹配影响，`GET /api/models`和`/api/models/`统一保守要求model:read；个人可用`/api/user/models`。完整Casbin自定义角色/覆盖未迁移，目录目前按来源默认role1/10/100策略；普通管理员业务端仍保持现有root guard。

测试：access-tokens.test.mjs以真实HTTP/PG随机schema覆盖grant绑定、防重放、owner、期限、路由scope、PAT/浏览器actor隔离与改密；access-token-policy.test.mjs覆盖静态路径优先、未知路由拒绝、默认角色授权边界。未声称TOTP/Passkey、注册、SMTP、OAuth或历史Go session/PAT迁移已完成。
