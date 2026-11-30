# 账号邮件传输

`AccountMailService.send({to,subject,html})` 使用现有数据库的加密Go选项，发送后只返回完成状态，不输出正文、验证码、邮箱地址、上游错误或凭证。当前是账号恢复业务的传输基础，根应用尚未装配恢复模块时不会因此开放注册/重置接口。

`EmailProvider` 省略或 `smtp` 使用SMTP；`resend` 只访问固定 `https://api.resend.com/emails`。不自动切换提供商，避免第一个请求实际受理后重复发信。SMTP默认587；`SMTPSSLEnabled` 或465且未显式STARTTLS使用直连TLS；`SMTPStartTLSEnabled` 要求STARTTLS；关闭时不做机会式升级。证书默认校验，只有 `SMTPInsecureSkipVerify=true` 明确关闭。SMTPFrom为空兼容SMTPAccount，显示名缺省SystemName或New API；只有Account和Token都非空时AUTH。

支持实际PLAIN/LOGIN协商，优先PLAIN再LOGIN；ForceAuthLogin、Outlook/onmicrosoft账号及Go服务器清单偏好LOGIN。PLAIN与Go一致只允许TLS或localhost。NTLM-only未装配，明确失败，不能宣称全部Go SMTP认证方式可执行。连接/问候/DNS上限10秒，完整SMTP/Resend发送上限20秒，不跟随Resend重定向，完整成功响应必须带非空受理ID。SMTP服务器最终DATA接受或Resend受理均不保证最终投递到收件箱。

读取选项包括 `EmailProvider/SMTPServer/SMTPPort/SMTPSSLEnabled/SMTPStartTLSEnabled/SMTPInsecureSkipVerify/SMTPForceAuthLogin/SMTPAccount/SMTPFrom/SMTPToken/ResendApiKey/ResendFrom/SystemName`。没有另一套环境变量配置源。

`test/unit/account-mail.test.mjs` 仅使用回环TCP/TLS服务器和内存Resend协议样本；测试环境需要 openssl CLI 生成临时自签名证书，运行后删除，没有发送真实邮件。SMTP运行时不需要 openssl CLI。测试覆盖MIME正文、拒收、未配置、显式TLS拒绝、PLAIN/LOGIN、证书校验及Resend受理ID。生产SMTP/Resend凭证与真实投递尚未验证。

`NotificationsModule`是账号邮件的唯一静态provider模块，仅依赖Database/Common，不依赖Auth/Recovery。Auth、Recovery和GitHub绑定/MFA后通知导入并重导出同一模块，避免不同仪式或测试替身命中不同发送实例。
