# Account security — 切片 A

已对齐Go当前前端的浏览器会话管理和自助密码/注销仪式；尚未声明Passkey、TOTP、注册/找回、OAuth或长期个人access_tokens已可用。

- GET `/api/user/sessions` 返回最多100个本人真实活跃会话，含sid/current/login_method/ip/user_agent与Unix秒created_at/last_active_at/expires_at，不返回access/refresh摘要。
- DELETE `/api/user/sessions/:sid` 严格owner，返回`{revoked_sid,current}`；未知/他人sid404。只有刷新Cookie实际匹配被撤会话才清Cookie，避免旧标签页退出另一新登录。
- POST `/api/user/sessions/revoke-others` 返回真实`{revoked_count}`，保留当前会话。
- PUT `/api/user/self` 非空password需要`account.password.change`、空context的单次proof和original_password；新口令8–128字符、Go参数Argon2id，禁止新旧相同。不接受角色/额度字段。锁用户和当前会话后重验，递增auth_version、撤全部旧会话、签发新当前AuthBundle和刷新Cookie，保留原绝对会话期限，不借轮换延长登录。
- DELETE `/api/user/self` 需`account.delete`空context proof。root禁止；普通用户锁内重验后软删账号/模型Key、撤会话，清Cookie，保留财务行和审计历史。

011加入auth_sessions.user_auth_version和auth_proofs.method；所有管理Bearer/刷新都与users.auth_version比对。旧数据版本在增量迁移时绑定当前用户版本，不导入Go活跃会话。A的审计表security_audit_events只存服务器选定事件及sid/计数等非凭证元数据，业务与审计同事务；SecurityAuditEventEntity可注册到根DataSource（root协调注册），当前安全事务直接参数化SQL写入。

通知投递未配置时，密码变化响应如有邮箱设置则notification_warning=true，不伪造已发送通知。setup/admin-create仍保持旧15字符+scrypt写入，后续切片将按已批准Go政策统一；身份双格式读取不变。

验证使用test/integration/security-sessions.test.mjs随机schema。失败、过期、跨会话proof不得完成敏感变化；没有外部真实SMTP/OAuth/Passkey验证成功的声明。
