# Go 系统设置

`SettingsModule` 提供 root `GET/PUT /api/option/` 与仅浏览器 root 的 `POST /api/option/payment_compliance`。所有设置复用独立库 `gateway_settings` 的 AES-GCM 包装；不另建配置库，也不改 Go。GET 返回 Go 的 `{key,value}[]`，隐藏密码、Token/Secret/Key 字段；Resend 只返回是否配置。价格映射、内置表达式和 CompletionRatioMeta 复用实际计费引擎，包含原版匹配别名和锁定倍率。

更新使用 GO_OPTIONS_LOCK → 当前 actor/session 或 PAT 行锁，设置变更与只含键名的安全审计在同一事务提交。root 被降权/停用、凭证失效或审计插入失败时无部分写入。`GET` 的 ETag 可作为可选 `if_version`，陈旧版本返回409；旧前端不传版本仍可使用。PAT 需要精确 option:read/write，不能执行支付声明；通用 PUT 也不能直接改写声明字段、request plugin instances 或 Passkey 域配置。

当前白名单支持公开站点内容/协议、登录与注册邮件策略、SMTP/Resend、可用组及倍率、价格、展示币种、console API/公告/FAQ、导航、日志范围、支付金额展示与渠道自动禁用策略。未知选项明确501；注册/邀请奖励已接同事务Billing；正邀请金额仅在当前v1声明已确认时允许启用。可变账务单位及实际监控源尚未实现。GitHub的login/bind/verify宿主已接入，配置齐备且启用时status才公开github_oauth和非秘密client_id；oauth_register_enabled另受RegisterEnabled控制，不挂密码默认Key门槛。其余OAuth、支付商、Passkey、监控仍未启用，不把存储配置当作实现。

`/api/status` 实时读取公开白名单，console 数据为原 Go 数组而不是 JSON 字符串，公告按发布时间降序。Notice/About/HomePageContent/legal 两项提供 Go 弱 ETag、no-cache、Vary 与304。部署署名追加在 Footer 后，不返回 SMTP/Resend 凭证。

价格广场与公开性能查询读取 HeaderNavModules 的原 Go 默认公开策略、字符串/数字兼容值和禁用规则；匿名只能查询公共可用组。已识别的 Nest 会话失效保持401，不降为匿名。渠道自动禁用原版默认关闭；开启后按 HTTP 状态范围和 auto_ban=1 执行，网络未知/本地策略拒绝不触发。

隔离真实 PostgreSQL/HTTP 测试覆盖加密与去敏、CAS、权限、PAT范围、session-only操作、审计故障整笔回滚、弱缓存、公开数据类型与导航语义。未进行真实邮件投递或支付。

公开status的log_export_enabled现由真实导出开关决定；active Resend切换/修改密钥与From验证合并配置，草稿不触发发信；ResendKeyConfigured按去空白后的非空状态返回。公开价格/性能保留已知过期PAT的ACCESS_TOKEN_EXPIRED，未知或无有效grant的PAT才按Go匿名。


默认Key发现复用真实发行函数的纯能力判断：ENV=true且具体继承组可注册；未实现auto不伪装可用。DefaultUseAutoGroup布尔设置与Go default_use_auto_group公开字段一致，ENV关闭时不影响注册。DemoSiteEnabled在当前Go基线只是页脚/署名显示flag（源码无写保护宿主），持久化及status均按真实值返回，不代表安全只读模式。


GitHub默认false、空Client ID/Secret；启用要求两项凭证均已保存（原Go仅检查ID，本宿主采用完整可执行组合）。Secret沿通用加密/不读回/CAS/审计规则。PUBLIC_FOOTER_HTML是部署环境的可选公开源码链接，追加原Footer不改复制库内容；原项目署名由前端自身保留。
