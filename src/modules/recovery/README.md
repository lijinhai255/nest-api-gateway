# 注册与邮件找回密码

`RecoveryModule` 提供 GET `/api/verification`、POST `/api/user/register`、GET `/api/reset_password`、POST `/api/user/reset`，以及 POST `/api/oauth/email/bind/start|resend` 和 POST `/api/oauth/email/bind`。根应用须显式导入模块并注册 `AccountVerificationEntity`；未装配前不能在公开状态宣称已提供注册能力。020 只增加 `account_verifications`，不导入原Go内存验证码，不修改既有迁移。

配置统一来自 `readGoOptions`。注册/口令注册/口令登录缺省启用；邮箱验证缺省关闭。开启邮箱验证时，实际发信受理后前端取得6位hex验证码，10分钟有效；注册必须绑定同一规范邮箱。不开启验证时，Go会丢弃客户端邮箱。用户名按Go最多20字符，普通账号先以quota0插入，再由Billing在同事务按Go配置发放基础与邀请奖励，role/status/余额/设置不接受客户端赋权，不自动登录。已软删用户名和邮箱继续占用；历史重复邮箱不强制去重。邮箱域名/别名策略共享纯函数，目前验证常见ASCII邮箱；国际化及带引号本地部分没有声称完全兼容Go validator。

找回请求不枚举邮箱存在性、重复邮箱或邮件投递失败；重复邮箱不选择任意账号。每个purpose/email只保留最新一代验证记录，发送失败仅撤销自己那代，不能撤销并发的新邮件。密码重置POST只接收email/token，成功返回服务端生成的12字符密码，不采用客户端新口令。事务原子消费token并更新Argon2id口令、推进认证版本、撤销原浏览器会话；待二次验证的旧登录flow也失效，TOTP保持启用。reset token额外绑定签发时的原user/version/email，邮箱换主或认证版本变化不能让旧链接重置其它账号。短验证码保存加主密钥的域隔离HMAC，不保存可用明文。

邮件验证码EV桶为每IP2次/30秒，独立于Go CT配置；注册及reset采用原共享CT桶。发注册码邮件失败以Go HTTP200+success:false返回，内部传输仍真实失败，不假成功。可信IP由入口Express配置决定，不手动信任XFF。`QuotaForNewUser`及两项邀请奖励已接Billing原子收据；基础奖励独立，两项邀请奖励仅在当前v1声明已确认且邀请人有效时分别执行，只有正邀请人奖励增加aff_count。`GENERATE_DEFAULT_TOKEN=true`且DefaultUseAutoGroup为false时，密码注册同事务签发一把Go格式48位初始Key，链接原收据且软删后不补发，HTTP注册不返回凭证。DefaultUseAutoGroup=true而生成默认Key、或未装配Turnstile仍明确501；ENV关闭时auto偏好不阻止无Key注册。历史迁移不创建收据或补发奖励。

邮箱绑定使用 scope `account.binding.bind` 和规范 `{provider:'email',email}` 的一分钟单次proof；消费后创建专用10分钟 `auth_flows/email_binding`，保留目标、原邮箱、原actor/版本、授权方法与bcrypt数字码，payload整体加密。口令proof且原有邮箱时需旧/新两码，TOTP只需新码并通知旧邮箱。60秒后重发不延长期限或重置五次失败计数；部分投递失败废弃整个流程。每次事务在新邮箱锁之后重验actor、当前原邮箱和factor方法，锁定TOTP不能继续使用先前proof/flow；撤销actor不能在等锁后创建流程。旧新邮箱争抢、root用户创建/修改采用同一规范邮箱锁；固定顺序email→actor/目标用户，保留历史重复邮箱。成功变更按Go不推进版本或轮换会话；PAT也不产生浏览器凭证，流程不能跨浏览器/PAT或不同actor复用。已认证业务成功与失败均记录去敏审计；后置审计存储故障只记固定警告，不掩盖已提交业务。通知失败如实返回 `notification_warning`。

验证使用专属Node24容器与临时verification-pg随机schema，投递边界在HTTP测试中捕获服务端邮件，不访问外部SMTP/Resend。实际SMTP/TLS/PLAIN/LOGIN和Resend协议另由notifications单测验证。真实邮件送达、模板全部语言、NTLM、国际化/quoted邮箱、OAuth/Passkey与其绑定授权方法、历史流程迁移和后台清理仍不能据此宣称完整通过。

## 新普通账号偏好

密码注册只在新role1插入分支复用`ordinaryAccountPreferencesJSON()`，按固定Go `UserSetting`零值与`FinishInsert`最终状态保存`gotify_priority:0`及chat/console/personal三块sidebar JSON串，不包含admin。请求中的setting/role不能覆盖该默认值；菜单偏好不赋予HTTP权限或保证每项宿主能力都启用。最终偏好与账号、022额度收据、可选023默认Key和验证码消费在同一事务，RETURNING与真实回读不符时全部回滚。既有、Root、历史/导入账号不会回填或被重置；本片不改密码/邮件/凭证策略。Go原收尾位于创建之后，Nest将同样的最终值原子写入；来源golden由C固定helper及fixture维护。

U4 live身份释放仅发生在hard purge：用户名/规范邮箱/邀请码占用查询排purged，但soft继续占用；不回放旧receipt/默认Key。新同名同邮箱注册使用新ID/新Billing receipt，旧默认Key FK保留且其凭证已shred，绝不补发到旧金融空壳。匿名验证码按旧规范邮箱在purge同namespace内失效，外部账号/邮件并未被假称删除。

requestReset原普通owner预读不再授予晚写权限：规范email namespace→当前ID/email/auth_version user行锁→同事务持久token并回读；owner已删或变值只保留uniform成功、不写码/不发信，邮件在提交后、不持锁出站。失败清理仅仍属于本次hash/owner/version的码。原reset消费、验证码EV/CT、密码策略、默认Key和奖励事务不放宽；已持锁的绑定/注册宿主不重复新增第二生命周期。
