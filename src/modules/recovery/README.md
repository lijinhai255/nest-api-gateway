# 注册与邮件找回密码

`RecoveryModule` 提供 GET `/api/verification`、POST `/api/user/register`、GET `/api/reset_password`、POST `/api/user/reset`。根应用须显式导入模块并注册 `AccountVerificationEntity`；未装配前不能在公开状态宣称已提供注册能力。020 只增加 `account_verifications`，不导入原Go内存验证码，不修改既有迁移。

配置统一来自 `readGoOptions`。注册/口令注册/口令登录缺省启用；邮箱验证缺省关闭。开启邮箱验证时，实际发信受理后前端取得6位hex验证码，10分钟有效；注册必须绑定同一规范邮箱。不开启验证时，Go会丢弃客户端邮箱。用户名按Go最多20字符，普通账号初始quota为0，role/status/余额/设置不接受客户端赋权，不自动登录。已软删用户名和邮箱继续占用；历史重复邮箱不强制去重。邮箱域名/别名策略共享纯函数，目前验证常见ASCII邮箱；国际化及带引号本地部分没有声称完全兼容Go validator。

找回请求不枚举邮箱存在性、重复邮箱或邮件投递失败；重复邮箱不选择任意账号。每个purpose/email只保留最新一代验证记录，发送失败仅撤销自己那代，不能撤销并发的新邮件。密码重置POST只接收email/token，成功返回服务端生成的12字符密码，不采用客户端新口令。事务原子消费token并更新Argon2id口令、推进认证版本、撤销原浏览器会话；待二次验证的旧登录flow也失效，TOTP保持启用。reset token额外绑定签发时的原user/version/email，邮箱换主或认证版本变化不能让旧链接重置其它账号。短验证码保存加主密钥的域隔离HMAC，不保存可用明文。

邮件验证码EV桶为每IP2次/30秒，独立于Go CT配置；注册及reset采用原共享CT桶。可信IP由入口Express配置决定，不手动信任XFF。非零 `QuotaForNewUser/QuotaForInviter/QuotaForInvitee`、`GENERATE_DEFAULT_TOKEN=true` 和未装配Turnstile的开启状态明确501，不能静默丢失奖励、默认令牌或验证码策略。管理员用户邮箱写入与绑定流程的共享所有权锁接入在后续绑定批次验证。

验证使用专属Node24容器与临时verification-pg随机schema，投递边界在HTTP测试中捕获服务端邮件，不访问外部SMTP/Resend。实际SMTP/TLS/PLAIN/LOGIN和Resend协议另由notifications单测验证。真实邮件送达、模板全部语言、NTLM、邮箱绑定变更、OAuth/Passkey仍不能据此宣称完整通过。
