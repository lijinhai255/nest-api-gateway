# 前端 HTTP 接口覆盖审计

审计时间：2026-11-30；后端基线 d8f2b18；前端 /Users/qiaoran/Documents/Codex/2026-11-30/new-chat/outputs/ai-gateway-console；后端 /Users/qiaoran/.codex/worktrees/nest-frontend-compat/nest-api-gateway。只读扫描全部生产 TS/TSX/JS，排除测试；未调用写接口、未改服务器。

## 方法与口径

以 TypeScript AST 提取调用点、导入常量、条件路径、模板参数、请求/响应类型和调用函数；路径去掉 query 与末尾斜杠后按 HTTP 方法及动态段形状对照 live `https://api-docs.allstack.me/docs-json`。OpenAPI 的 501 catch-all 不算实现。路由覆盖不等于字段/功能完整，下面另列已有接口的能力限制。动态任意 URL 与无法静态确定的请求单独列出，不能算已覆盖。

扫描源文件 1268；确定的内部调用点（动态分支展开后）337；按动态段形状去重的 method/path 模板 303；与 OpenAPI 精确形状匹配 58；缺口 245。live OpenAPI 63 个 method-route、53 条路径。

## 当前导航实际开关

`SidebarModulesAdmin`：`{"chat":{"enabled":true,"playground":true,"chat":false},"console":{"enabled":true,"detail":true,"token":true,"log":true,"audit":false,"midjourney":false,"task":false},"personal":{"enabled":false,"topup":false,"personal":false,"security":false},"admin":{"enabled":true,"channel":true,"user":true,"models":false,"redemption":false,"setting":false,"subscription":false}}`。

`HeaderNavModules`：`{"home":true,"console":true,"pricing":{"enabled":true,"requireAuth":true},"rankings":false,"docs":false,"about":false}`。导航开关不能阻断全局 hook、副作用、缓存刷新或直达 URL；未显示菜单的调用仍纳入全量审计。

## 当前已启用页面优先缺口与后台自动请求

当前明确可见：Playground、Dashboard Overview/Models、API Keys、Usage Common、Channels、Users；公开 Pricing 需登录。隐藏菜单不等于后端授权或调用被禁用：例如 system-settings 路由仅检查 root，隐藏后 root 仍可直达；全局 hook 也不会随菜单隐藏而停止。

| 优先级 | 缺失接口 | 实际触发链 / 字段契约 |
| --- | --- | --- |
| P0 | `GET /api/data/perf-metrics/summary` | Dashboard Overview `performance-health-panel.tsx:42`、Models `performance-overview.tsx:43` → `getDashboardPerfMetricsSummary(hours=24)`；`{success,message?,data:{summary?,window_start?,window_end?,models:PerfModelSummary[],recent_success_series?}}`。指标须来源于实际调用；现在已有 use_time 不等于已采集 TTFT，不能编造 TTFT/TPS。 |
| P0 | `GET /api/option/model_pricing/issues` | `hooks/use-sidebar-view.ts:53` 在所有登录页调用 badge → `pricing-issues.ts:65`，依赖 root 的 pricing 编辑能力，不依赖菜单是否显示。返回 `{success,data:ModelPricingIssue[]}`，item 为 `{model_name,plugin_key,plugin_name,reason:'unconfigured'|'incompatible'|'stale'}`。 |
| P0 | `GET /api/system-info/sync` | **Channels 当前页面** `channels-primary-buttons.tsx:113` → `NodeSyncIndicator` → `use-node-sync.ts:42`。root 每 30 秒轮询，未同步时 3 秒；不是只在隐藏的 System Info 页面触发。需真实 `{topics:[{topic,revision,updated_at,updated_by}],nodes:[{node_name,online,topics:{[topic]:{synced,applied_at,error,errors}}}]}`。 |
| P0 | `GET /api/channel/ops` | Channels 页 `features/channels/index.tsx:46` 挂载时查询。返回 `{success,data:{retry_times,request_policy?:{automatic_disable,source}}}`；必须说明当前真实不重试和 401/403 自动禁用策略，不可假称实现完整规则引擎。 |
| P0 | `GET /api/task_plugin_options` | 渠道抽屉 `channel-mutate-drawer.tsx:825` 在 open 且有 bind 权限时取目录；另外插件登录回调与请求处理页使用。返回 `TaskPluginOption[]`，来源应是真实注册/已安装插件能力；没有插件可据实返回空目录，但不能用它替代插件安装/执行实现。 |
| P1 | `PUT /api/user/self` | 全局 `components/language-switcher.tsx:47` 会提交 `{language}`，即使 Profile 菜单隐藏。相同 URL 还承载个人资料/口令/侧栏偏好；新增时应区分字段权限，不能让 language 路径顺便开放未校验的角色/额度/凭据字段。 |
| P1 | `POST /api/channel/fetch_models` | **新建但未保存的渠道** → `use-channel-model-discovery.ts:67`；请求 `{base_url,type,key?,channel_id?,task_plugin_key?,advanced_custom?,header_override?,proxy?}`。已有 `GET fetch_models/:id` 只能覆盖已保存渠道，不能替代此接口；必须沿用 host allowlist 与凭证边界。 |
| P1 | `GET /api/channel/priority/order` + `POST /api/channel/priority/reorder` | Channels 拖动/键盘调整开始时取 snapshot，preview/commit/undo 调用 reorder（`use-channel-priority-order.ts:100`）。`PriorityOrder={revision,items:[{id,priority}],changes:[{id,previous,priority}]}`；写入带 revision，需并发冲突保护，preview 不写库。 |
| P1 | `GET /api/log/export` + `GET /api/log/self/export` | 已启用 Usage Common 的导出按钮；不是普通分页 JSON。契约为逐行 NDJSON UsageLog，最后一行 `{success:true,data:{count}}`，缺最终成功标记前端判失败。self 强制归属，root 全站导出不可越过权限。 |
| P2 | `GET /api/perf-metrics/summary`、`GET /api/perf-metrics` | 已启用 Pricing 的模型性能面板，query 为 hours/recent_model 或 model/hours；详见 PerformanceMetricsData/PerfSummaryAllData 字典。与 Dashboard 权限和窗口可能不同，不应将 root 全站指标泄露给普通用户。 |
| P2 | `GET /api/uptime/status` | Dashboard 保留 uptime 查询函数，实际展示还受配置影响；需真实监测数据或明确的未配置状态，不能把进程 live 当厂商 uptime。 |
| P2 | Channels 批量启停/删除/标签/复制/全部测试/一致性修复等 | 页面控件和相关 HTTP 函数仍在，菜单隐藏策略没有移除这些局部控件。36 个渠道目录缺口全部列于矩阵，不能只补页面初始请求。 |

用户已有 nginx 501 日志中的四条均得到静态调用链验证，但它们仅是以上和全量 245 个缺失模板的一部分。

## 已有路由仍不等于完整 New API 能力

| 路由族 | 当前已实现边界 / 仍需补齐的语义 |
| --- | --- |
| `/api/channel` POST/PUT | 当前仅 type=1、default 组、single 单密钥；batch/multi-key、其他厂商、非空 header/param/status 覆盖、代理、TLS bypass、插件与协议转换仍显式拒绝。接口路径已存在，不代表上述字段已实现。 |
| `/api/user`、`/api/user/manage`、`/api/authz/catalog` | 当前 root 管理基本资料和额度；创建委派管理员、角色变更、非空管理员权限矩阵、财务用户硬删除等仍未实现/明确限制。权限目录不能仅为前端显示，未来委派规则须在每个业务入口执行。 |
| `/api/token` | 基本 CRUD/批量 reveal/启停都有路由；但仅 default 组，IP allowlist、自动跨组/重试、部分查询权限等策略字段尚不支持。矩阵的 keys 缺口 0 仅表示路径齐全。 |
| `/pg/chat/completions`、`/v1/chat/completions` | 仅纯文本聊天与 SSE；多模态、tools、Responses、WebSocket、异步生成等不因前端拥有控件而自动支持。默认演示费率与完整 New API 模型定价表达式是两套语义。 |
| `/api/verify`、`/api/verify/methods` | 仅 password 与当前有限 scopes；session/2fa/passkey/OAuth proof 分支、个人安全操作 scopes 并非完整实现。现有 proof 的用户/会话/上下文/单次消费绑定需保留。 |
| `/api/pricing`、`/api/prefill_group` | 当前目录派生自启用渠道、测试费率，prefill 返回空列表；不包含模型元数据/厂商管理、官方同步、预填 CRUD、缓存/分层/插件计价与定价版本协商。 |
| `/api/log`、`/api/data` | 真实已落库账务查询已实现；并无完整审计事件、任务/绘图日志、上游请求 ID 过滤和性能采集全链路。部分新功能需要先补生产者/采集记录，不能只补空查询接口。 |

缺失静态路径可能被现有 `/:id` 接住并报 400/401，而不总是进入 501 catch-all；例如 GET `/api/channel/ops` 不能因为匹配了 `GET /api/channel/:id` 就算实现。

## 可独立实施的任务分组

下面是业务所有权划分，跨组共享基础服务应先约定接口，迁移编号、公共实体、Auth/Billing 写入口由主协调者统一安排。分组覆盖全量矩阵；优先先落当前自动请求，再继续完整业务，不以 catch-all 成功代替实现。

| 组 | 独立模块/接口范围 | 必需真实数据或外部依赖 | 关键验收与副作用 |
| --- | --- | --- | --- |
| A 观测与节点 | performance-metrics 三路由、uptime、system-info、performance/stats、system-task 生命周期/日志清理 | 本地实例注册、revision/applied 状态、真实调用计时/首 token；uptime 可配置监测源 | Dashboard/Channels 后台请求；多实例状态；不能伪造 synced/TTFT；删除磁盘日志/历史需明确范围，GC 必须真实可用才能报告成功。 |
| B 设置和定价 | `/api/option`、model_pricing GET/PATCH/issues/preview/convert、ratio_sync、request_policy、channel_affinity、公共 about/legal | 持久化设置、加密/去敏、版本快照；上游价格同步需要配置的渠道鉴权；邮件/商户选项由外部组消费 | 新设置必须实际影响鉴权/路由/计费，不是只保存文本；价格预览/转换与并发 version 冲突；对接 Billing 的整数额度快照/精度与插件计价。 |
| C 渠道增强 | 36 个渠道目录缺口：ops、priority、批量、copy、tag、fetch_models POST、多 key、健康/余额/任务、Codex/Ollama/插件登录等 | 基础管理可本地完成；厂商操作需要各自协议及上游凭据，Ollama 拉取会耗磁盘/网络，Codex reset 涉及远端状态 | root/敏感 proof、host allowlist、密钥加密；preview 不写库；测试真实耗时；不同厂商不能套一个 OpenAI 成功返回。 |
| D 元数据和厂商 | `/api/models`、`/api/vendors` CRUD/搜索/批量、vendor operations preview/apply、官方同步、prefill CRUD | 本地模型/厂商/引用关系；官方元数据源网络与 schema | 分页/过滤、square/capabilities、引用计数、版本冲突、同步 diff/选择字段；启用模型与 Channels/定价一致。该组不拥有云 GPU 部署。 |
| E 个人资料/安全 | `/api/user/self` PUT/DELETE、setting/checkin、sessions/access_tokens、个人 OAuth binding、MFA/passkey 与管理员重置；users 其余五个 URL 缺口 | 本地会话、偏好、TOTP/恢复码、WebAuthn RP 域名和 HTTPS；邮箱/OAuth 接 F | 当前语言切换立即覆盖；所有者隔离、proof rotation、凭证撤销即时生效、不可再依赖不存在的 scope；账户删除保留账务完整性。 |
| F 外部登录/通知 | register/reset/verification、OAuth state/callback、GitHub/Discord/LinuxDO/Telegram/Wechat、自定义 OIDC CRUD/discovery、2FA login challenge | SMTP 或 Resend 凭据、第三方 client ID/secret、回调 origin，必要时 Turnstile；Passkey 不需商户凭据但需实际 ceremony | 状态防 CSRF/重放、一次性验证码、账户绑定/解绑与会话轮换；邮件真实发送，未配置状态不能伪造已发送。 |
| G 资金/权益 | redemption 8 个模板、wallet 16 个、subscriptions 20 个缺口、支付配置/Pancake 产品 | 本地兑换/账单/订阅权益可持久化；Stripe/Creem/Epay/Waffo/Pancake 需真实商户配置、签名/回调凭据 | 幂等订单、支付成功回调验签、重复/乱序通知、原子额度/权益变更；管理员 complete_order、aff_transfer、balance/pay 都有真实账务副作用。所有额度修改经过唯一 Billing 边界。 |
| H 插件与任务 | task-plugins 14 个目录缺口、`task_plugin_options`、request_plugin instances/dry_run、task/mj 日志与 artifacts | 真实插件目录/版本存储、来源摘要校验、下载/运行隔离、任务执行与轮询；任务厂商另需凭据 | 页面目录反映实际插件；安装/激活/删除与路由冲突、dry-run 外部调用、副作用、artifact归属；仅建配置表或回空列表不足以证明执行能力。 |
| I 云 GPU 部署 | `/api/deployments/*` 列表/详情/硬件/地点/估价/创建/更新/伸长/日志/删除等（都在 models 目录） | **io.net API Key**（`model_deployment.ionet.api_key`）、真实硬件区域与控制面，私有镜像可能需 registry 凭据 | 创建/延长会实际租用 GPU、更新/删除影响运行资源与费用；只能据实返回供应商状态，代码实现与发起付费部署的授权分开。 |
| J 其余内容/分析 | audit all/self、log export、rankings、about/legal、首页设置展示 | 真实审计事件写入、账务聚合、可配置静态内容；若 A/B 已包含对应内容则本组只负责查询/渲染合同 | 归属/脱敏/导出最终标记；rankings 排名规则与窗口；公开内容无需伪造运营数据。 |

实施顺序建议：A 中当前自动请求 + B 的 issues + C 的 ops/新建发现/优先级 + E 的 language → 基础设置/元数据/批量 → 账号安全、账务与任务生产者 → 各真实外部适配。完整实现外部服务的代码/配置校验/本地协议测试可先做，真实商户支付、云资源租用和第三方账户绑定仍需实际凭据及对应明确操作授权，不能用空 success 宣告已端到端完成。

## 敏感配置与外部依赖审计备注

- `src/features/system-settings/integrations/waffo-pancake-api.ts:67` 现有 GET catalog contract 将 `merchant_id`、`private_key` 放在 query；直接照搬会让密钥暴露于 URL/access log。实现时应协调改为服务端已存凭据或安全请求体，并保证网关、代理和调试输出去敏。
- 支付配置字段已存在于 `src/features/system-settings/types.ts`：StripeApiSecret/StripeWebhookSecret、CreemApiKey/CreemWebhookSecret、WaffoApiKey/沙箱配置等；HTTP 创建订单路由齐全仍不能替代服务商签名验证、回调和可核对账务。
- 插件市场下载是浏览器对外请求，不是本 Nest 的缺失 API。官方/社区索引为 `www.newapi.ai/api/v1/plugins/index.json`、`www.newapi.ai/api/v1/community/index.json`，另有 GitHub raw 索引；可选择 `www.newapi.pro` 镜像，源码/图标/文档按动态 URL 下载并校验摘要。
- 全局 Header 的更新检查直连 GitHub release API，网络/429 不应登记为 Nest 缺失路由。相关设置把外部系统文案、链接和真实平台实现区分开，不能因前端原有 Go/New API 标签就伪造当前 Node 运行时信息。

## 业务分组汇总

同一 HTTP 方法与动态路径形状仅统计一次，归入首次调用所在目录；共享路由的全部调用方保留在主表同一行。因此目录汇总是去重归属，不是各目录原始调用行数。query 变化（例如 status_only）不增加路由数，其语义差异仍需实现。vllm/sglang 等参数枚举按一个模板计数，而非假定仅有一个具体厂商 URL。

| 前端业务目录 | 模板数 | 路由匹配 | 缺口 |
| --- | ---: | ---: | ---: |
| about | 1 | 0 | 1 |
| auth | 27 | 5 | 22 |
| channels | 50 | 14 | 36 |
| dashboard | 6 | 5 | 1 |
| home | 1 | 1 | 0 |
| keys | 11 | 11 | 0 |
| legal | 2 | 0 | 2 |
| model-pricing | 4 | 0 | 4 |
| models | 40 | 0 | 40 |
| performance-metrics | 3 | 0 | 3 |
| playground | 3 | 3 | 0 |
| pricing | 1 | 1 | 0 |
| profile | 14 | 1 | 13 |
| rankings | 1 | 0 | 1 |
| redemption-codes | 8 | 0 | 8 |
| security | 10 | 0 | 10 |
| setup | 2 | 2 | 0 |
| shared | 5 | 2 | 3 |
| subscriptions | 21 | 1 | 20 |
| system-info | 5 | 0 | 5 |
| system-settings | 32 | 0 | 32 |
| task-plugins | 14 | 0 | 14 |
| usage-logs | 14 | 5 | 9 |
| users | 12 | 7 | 5 |
| wallet | 16 | 0 | 16 |

## 全量确定的调用矩阵

字段约定：signature 为调用函数参数/显式返回类型；response 为泛型响应或显式返回类型；body/config 保留前端表达式名以便定位类型定义，未把类型名当成已验证的运行时响应。每条均附精确源码行号。

### about

| 方法 / 路径模板 | 覆盖 | 依赖/副作用 | 调用方 / contract |
| --- | --- | --- | --- |
| `GET /api/about` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/about/api.ts:27` `getAboutContent(): Promise<AboutResponse>`；response `AboutResponse`；config `{ headers: { 'Cache-Control': null }, }` |

### auth

| 方法 / 路径模板 | 覆盖 | 依赖/副作用 | 调用方 / contract |
| --- | --- | --- | --- |
| `GET /api/oauth/{provider}` | **未实现** | OAuth/邮件/Telegram等身份依赖；令牌/绑定/权限敏感 | `src/features/auth/secure-verification/api.ts:336` `verifyOAuth(provider: string, operation: VerificationOperation, signal: AbortSignal): Promise<SecurityProof>`；response `Promise<SecurityProof>`；config `{ ...authRequestOptions, singleUseAuthorization: true, disableDuplicate: true, signal: exchange.signal, params: { state: callback.state, code: callback.code, error: callback.error, error_description: callback.errorDescription, }, }`<br>`src/features/security/components/account-bindings.tsx:189` `<callback>(signal)`；config `{ ...authRequestOptions, singleUseAuthorization: true, disableDuplicate: true, signal: exchange.signal, params: { state: callback.state, code: callback.code, error: callback.error, error_description: callback.errorDescription, }, }`<br>`src/routes/oauth/$provider.tsx:224` `<callback>()`；response `LoginResponse`；config `config` |
| `POST /api/oauth/email/bind` | **未实现** | OAuth/邮件/Telegram等身份依赖；令牌/绑定/权限敏感 | `src/features/auth/api.ts:275` `bindEmail(flowToken: string, newCode: string, oldCode = '', signal?: AbortSignal): Promise<ApiResponse>`；response `Promise<ApiResponse>`；body `{ flow_token: flowToken, new_code: newCode, old_code: oldCode, }`；config `{ singleUseAuthorization: true, signal }`<br>`src/features/profile/api.ts:184` `bindEmail(flowToken: string, newCode: string, oldCode: string, signal: AbortSignal): Promise<AccountSecurityResult>`；response `Promise<AccountSecurityResult>`；body `{ flow_token: flowToken, new_code: newCode, old_code: oldCode }`；config `{ ...authRequestOptions, singleUseAuthorization: true, signal, }` |
| `POST /api/oauth/state` | **未实现** | OAuth/邮件/Telegram等身份依赖；令牌/绑定/权限敏感 | `src/features/auth/api.ts:181` `createOAuthAuthorization(provider: string, intent: 'login' \| 'bind' \| 'verify', operation?: VerificationOperation, signal?: AbortSignal, proofToken?: string): Promise<{ state: string; authorizationUrl?: string }>`；response `Promise<{ state: string; authorizationUrl?: string }>`；body `{ provider, intent, aff: aff \|\| undefined, scope: operation?.scope, ...(operation?.context ? { context: operation.context } : {}), }`；config `{ skipAuthRefresh: intent === 'login', ...(proofToken ? { headers: { 'X-Security-Proof': proofToken } } : {}), singleUseAuthorization: intent === 'bind', signal, skipBusinessError: true, skipErrorHandler: true, }` |
| `GET /api/oauth/telegram/login` | **未实现** | OAuth/邮件/Telegram等身份依赖；令牌/绑定/权限敏感 | `src/features/auth/api.ts:235` `telegramLogin(authorization: TelegramAuthorization): Promise<ApiResponse>`；response `Promise<ApiResponse>`；config `{ params: authorization, disableDuplicate: true, skipAuthRefresh: true, skipBusinessError: true, skipErrorHandler: true, }` |
| `GET /api/oauth/wechat` | **未实现** | OAuth/邮件/Telegram等身份依赖；令牌/绑定/权限敏感 | `src/features/auth/api.ts:228` `wechatLoginByCode(code: string): Promise<ApiResponse>`；response `Promise<ApiResponse>`；config `{ params: { code } }` |
| `GET /api/reset_password` | **未实现** | SMTP/验证服务；发送邮件/恢复账户副作用 | `src/features/auth/api.ts:156` `sendPasswordResetEmail(email: string, turnstile?: string): Promise<ApiResponse>`；response `Promise<ApiResponse>`；config `{ params: { email, turnstile }, }` |
| `GET /api/status` | 路由存在 `/api/status` | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/auth/secure-verification/api.ts:318` `<callback>(popupSignal)`；config `{ ...authRequestOptions, signal: popupSignal, disableDuplicate: true, }`<br>`src/lib/api.ts:74` `getStatus()` |
| `POST /api/user/auth/logout` | 路由存在 `/api/user/auth/logout` | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/auth/api.ts:136` `<callback>(sid)`；body `undefined`；config `{ headers: sid ? { 'X-Auth-Session': sid } : undefined, skipAuthRefresh: true, skipErrorHandler: true, }` |
| `POST /api/user/login/2fa` | **未实现** | 账户安全凭据/会话；撤销、授权、MFA、proof绑定敏感 | `src/features/auth/api.ts:91` `login2fa(payload: TwoFAPayload)`；response `Login2FAResponse`；body `payload`；config `{ skipAuthRefresh: true, }` |
| `GET /api/user/login/encryption-key` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/auth/lib/password-encryption.ts:65` `getPasswordEncryptionKey(): Promise<PasswordEncryptionKey>`；response `{     success: boolean     data?: PasswordEncryptionKey   }` |
| `POST /api/user/login/passkey/begin` | **未实现** | 账户安全凭据/会话；撤销、授权、MFA、proof绑定敏感 | `src/features/auth/secure-verification/api.ts:166` `<callback>(rpID)`；body `{ flow_token: challenge.flow_token, ...(rpID ? { rp_id: rpID } : {}), }`；config `options` |
| `POST /api/user/login/passkey/finish` | **未实现** | 账户安全凭据/会话；撤销、授权、MFA、proof绑定敏感 | `src/features/auth/secure-verification/api.ts:179` `verifyLogin(input: VerificationInput, challenge: LoginChallenge, signal: AbortSignal, onDomains?: (domains: PasskeyDomains) => void): Promise<AuthBundle>`；response `Promise<AuthBundle>`；body `{ flow_token: challenge.flow_token, passkey_flow_token: passkey.flowToken, credential: passkey.assertion, }`；config `options` |
| `POST /api/user/login/verify` | **未实现** | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/auth/secure-verification/api.ts:152` `verifyLogin(input: VerificationInput, challenge: LoginChallenge, signal: AbortSignal, onDomains?: (domains: PasskeyDomains) => void): Promise<AuthBundle>`；response `Promise<AuthBundle>`；body `{ flow_token: challenge.flow_token, method: '2fa', code: input.code.trim(), }`；config `options` |
| `POST /api/user/login` | 路由存在 `/api/user/login` | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/auth/api.ts:69` `login(payload: LoginPayload): Promise<LoginResponse>`；response `LoginResponse`；body `{ username: payload.username, ...passwordFields, }`；config `{ skipAuthRefresh: true }`；query `turnstile={payload.turnstile}`<br>`src/features/auth/api.ts:69` `login(payload: LoginPayload): Promise<LoginResponse>`；response `LoginResponse`；body `{ username: payload.username, ...passwordFields, }`；config `{ skipAuthRefresh: true }`；query `turnstile=` |
| `POST /api/user/passkey/login/begin` | **未实现** | 账户安全凭据/会话；撤销、授权、MFA、proof绑定敏感 | `src/features/auth/passkey/api.ts:88` `beginPasskeyLogin(rpID?: string, signal?: AbortSignal): Promise<PasskeyOptionsPayload>`；response `ApiResponse<PasskeyOptionsPayload>`；body `rpID ? { rp_id: rpID } : undefined`；config `{ ...authRequestOptions, signal, skipAuthRefresh: true }` |
| `POST /api/user/passkey/login/finish` | **未实现** | 账户安全凭据/会话；撤销、授权、MFA、proof绑定敏感 | `src/features/auth/passkey/api.ts:101` `finishPasskeyLogin(flowToken: string, payload: Record<string, unknown>, signal?: AbortSignal): Promise<ApiResponse>`；response `ApiResponse`；body `{ flow_token: flowToken, credential: payload }`；config `{ skipAuthRefresh: true, signal }` |
| `POST /api/user/passkey/register/begin` | **未实现** | 账户安全凭据/会话；撤销、授权、MFA、proof绑定敏感 | `src/features/auth/passkey/api.ts:42` `beginPasskeyRegistration(proofToken: string, signal?: AbortSignal): Promise<PasskeyOptionsPayload>`；response `Promise<PasskeyOptionsPayload>`；body `undefined`；config `{ ...authRequestOptions, headers: proofHeaders(proofToken), signal, }` |
| `POST /api/user/passkey/register/finish` | **未实现** | 账户安全凭据/会话；撤销、授权、MFA、proof绑定敏感 | `src/features/auth/passkey/api.ts:56` `finishPasskeyRegistration(flowToken: string, payload: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>`；response `Promise<unknown>`；body `{ flow_token: flowToken, credential: payload }`；config `{ ...authRequestOptions, acceptAuthRotation: true, singleUseAuthorization: true, signal, }` |
| `POST /api/user/passkey/verify/begin` | **未实现** | 账户安全凭据/会话；撤销、授权、MFA、proof绑定敏感 | `src/features/auth/passkey/api.ts:115` `beginPasskeyVerification(operation: VerificationOperation, signal?: AbortSignal, rpID?: string): Promise<PasskeyOptionsPayload>`；response `Promise<PasskeyOptionsPayload>`；body `{ scope: operation.scope, ...(rpID ? { rp_id: rpID } : {}), ...(operation.context ? { context: operation.context } : {}), }`；config `{ ...authRequestOptions, signal }` |
| `POST /api/user/passkey/verify/finish` | **未实现** | 账户安全凭据/会话；撤销、授权、MFA、proof绑定敏感 | `src/features/auth/passkey/api.ts:133` `finishPasskeyVerification(flowToken: string, payload: Record<string, unknown>, signal?: AbortSignal): Promise<SecurityProof>`；response `Promise<SecurityProof>`；body `{ flow_token: flowToken, credential: payload }`；config `{ ...authRequestOptions, singleUseAuthorization: true, signal }` |
| `DELETE /api/user/passkey` | **未实现** | 账户安全凭据/会话；撤销、授权、MFA、proof绑定敏感 | `src/features/auth/passkey/api.ts:74` `deletePasskey(proofToken: string, signal?: AbortSignal): Promise<unknown>`；response `Promise<unknown>`；config `{ ...authRequestOptions, headers: proofHeaders(proofToken), acceptAuthRotation: true, signal, }` |
| `GET /api/user/passkey` | **未实现** | 账户安全凭据/会话；撤销、授权、MFA、proof绑定敏感 | `src/features/auth/passkey/api.ts:33` `getPasskeyStatus(): Promise<ApiResponse<PasskeyStatus>>`；response `ApiResponse<PasskeyStatus>` |
| `POST /api/user/register` | **未实现** | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/auth/api.ts:251` `register(payload: RegisterPayload): Promise<ApiResponse>`；response `Promise<ApiResponse>`；body `payload`；config `{ params: { turnstile: payload.turnstile ?? '' }, }` |
| `POST /api/user/reset` | **未实现** | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/auth/reset-password-confirm/index.tsx:71` `handleSubmit()`；body `{ email, token }`；config `{ skipBusinessError: true, } as Record<string, unknown>` |
| `GET /api/verification` | **未实现** | SMTP/验证服务；发送邮件/恢复账户副作用 | `src/features/auth/api.ts:262` `sendEmailVerification(email: string, turnstile?: string): Promise<ApiResponse>`；response `Promise<ApiResponse>`；config `{ params: { email, turnstile }, }`<br>`src/features/profile/api.ts:134` `sendEmailVerification(email: string, turnstileToken?: string): Promise<ApiResponse>`；response `Promise<ApiResponse>`；query `{new URLSearchParams({ email })}` |
| `GET /api/verify/methods` | 路由存在 `/api/verify/methods` | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/auth/secure-verification/api.ts:58` `checkVerificationMethods(scope: SecurityProofScope, signal?: AbortSignal): Promise<VerificationRequirements>`；response `Promise<VerificationRequirements>`；config `{ ...authRequestOptions, params: { scope }, signal, disableDuplicate: true, }` |
| `POST /api/verify` | 路由存在 `/api/verify` | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/auth/secure-verification/api.ts:218` `verify(input: VerificationInput, operation: VerificationOperation, passwordEncryptionEnabled: boolean, signal: AbortSignal, onDomains?: (domains: PasskeyDomains) => void): Promise<SecurityProof>`；response `Promise<SecurityProof>`；body `{ method: 'session', ...operationFields }`；config `{ ...authRequestOptions, signal, }`<br>`src/features/auth/secure-verification/api.ts:230` `verify(input: VerificationInput, operation: VerificationOperation, passwordEncryptionEnabled: boolean, signal: AbortSignal, onDomains?: (domains: PasskeyDomains) => void): Promise<SecurityProof>`；response `Promise<SecurityProof>`；body `{ method: input.method, ...operationFields, code: input.code.trim(), }`；config `{ ...authRequestOptions, signal }`<br>`src/features/auth/secure-verification/api.ts:247` `verify(input: VerificationInput, operation: VerificationOperation, passwordEncryptionEnabled: boolean, signal: AbortSignal, onDomains?: (domains: PasskeyDomains) => void): Promise<SecurityProof>`；response `Promise<SecurityProof>`；body `{ method: input.method, ...operationFields, ...passwordFields }`；config `{ ...authRequestOptions, signal }` |

### channels

| 方法 / 路径模板 | 覆盖 | 依赖/副作用 | 调用方 / contract |
| --- | --- | --- | --- |
| `GET /api/channel/{channelId}/{provider}/status` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/channels/api.ts:87` `getInferenceStatus(channelId: number, provider: 'vllm' \| 'sglang', signal?: AbortSignal): Promise<InferenceStatus>`；response `{ success: boolean; data: InferenceStatus }`；config `{ signal, disableDuplicate: true }` |
| `POST /api/channel/{channelId}/codex/refresh` | **未实现** | 配置的上游凭据/厂商协议；测试、拉模型、重置等可能有费用或远端变更 | `src/features/channels/api.ts:450` `refreshCodexCredential(channelId: number): Promise<CodexCredentialRefreshResponse>`；response `Promise<CodexCredentialRefreshResponse>`；body `{}`；config `channelActionConfig()` |
| `GET /api/channel/{channelId}/codex/usage/reset-credits` | **未实现** | 配置的上游凭据/厂商协议；测试、拉模型、重置等可能有费用或远端变更 | `src/features/channels/api.ts:471` `getCodexResetCredits(channelId: number): Promise<CodexResetCreditsResponse>`；response `Promise<CodexResetCreditsResponse>`；config `channelActionConfig({ disableDuplicate: true })` |
| `POST /api/channel/{channelId}/codex/usage/reset` | **未实现** | 配置的上游凭据/厂商协议；测试、拉模型、重置等可能有费用或远端变更 | `src/features/channels/api.ts:481` `resetCodexUsage(channelId: number): Promise<CodexUsageResetResponse>`；response `Promise<CodexUsageResetResponse>`；body `{}`；config `channelActionConfig({ disableDuplicate: true })` |
| `GET /api/channel/{channelId}/codex/usage` | **未实现** | 配置的上游凭据/厂商协议；测试、拉模型、重置等可能有费用或远端变更 | `src/features/channels/api.ts:461` `getCodexUsage(channelId: number): Promise<CodexUsageResponse>`；response `Promise<CodexUsageResponse>`；config `channelActionConfig({ disableDuplicate: true })` |
| `GET /api/channel/{channelId}/plugin_credentials` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/channels/api.ts:548` `getPluginCredentials(channelId: number): Promise<PluginCredentialSummary[]>`；response `{     success: boolean     data: { items: PluginCredentialSummary[] \| null }   }`；config `channelActionConfig()` |
| `POST /api/channel/{channelId}/plugin_login/continue` | **未实现** | 配置的上游凭据/厂商协议；测试、拉模型、重置等可能有费用或远端变更 | `src/features/channels/api.ts:518` `continuePluginLogin(channelId: number, flow: string, input: PluginLoginInput): Promise<PluginLoginStep>`；response `{     success: boolean     data: { step: PluginLoginStep }   }`；body `{ flow, input }`；config `channelActionConfig()` |
| `POST /api/channel/{channelId}/plugin_login` | **未实现** | 配置的上游凭据/厂商协议；测试、拉模型、重置等可能有费用或远端变更 | `src/features/channels/api.ts:502` `startPluginLogin(channelId: number, keyIndex: number \| null, add = false): Promise<{ flow: string; step: PluginLoginStep }>`；response `{     success: boolean     data: { flow: string; step: PluginLoginStep }   }`；body `add ? { add: true } : { key_index: keyIndex }`；config `channelActionConfig()` |
| `POST /api/channel/{id}/key` | 路由存在 `/api/channel/{id}/key` | 凭证明文揭示；所有者或root+proof、no-store与审计 | `src/features/channels/api.ts:432` `getChannelKey(id: number, proofToken: string, signal?: AbortSignal): Promise<{ success: boolean; message?: string; data?: { key: string } }>`；response `Promise<{ success: boolean; message?: string; data?: { key: string } }>`；body `undefined`；config `channelActionConfig({ headers: { 'X-Security-Proof': proofToken }, signal, })` |
| `POST /api/channel/{id}/status` | 路由存在 `/api/channel/{id}/status` | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/channels/api.ts:280` `updateChannelStatus(id: number, status: number): Promise<{ success: boolean; message?: string; data?: boolean }>`；response `Promise<{ success: boolean; message?: string; data?: boolean }>`；body `{ status }`；config `channelActionConfig()` |
| `DELETE /api/channel/{id}` | 路由存在 `/api/channel/{id}` | 本地删除/撤销副作用；归属与引用完整性 | `src/features/channels/api.ts:309` `deleteChannel(id: number): Promise<{ success: boolean; message?: string }>`；response `Promise<{ success: boolean; message?: string }>`；config `channelActionConfig()` |
| `GET /api/channel/{id}` | 路由存在 `/api/channel/{id}` | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/channels/api.ts:218` `getChannel(id: number): Promise<GetChannelResponse>`；response `Promise<GetChannelResponse>` |
| `POST /api/channel/batch/tag` | **未实现** | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/channels/api.ts:329` `batchSetChannelTag(data: BatchSetTagParams): Promise<{ success: boolean; message?: string; data?: number }>`；response `Promise<{ success: boolean; message?: string; data?: number }>`；body `data`；config `channelActionConfig()` |
| `POST /api/channel/batch` | **未实现** | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/channels/api.ts:319` `batchDeleteChannels(data: BatchDeleteParams): Promise<{ success: boolean; message?: string; data?: number }>`；response `Promise<{ success: boolean; message?: string; data?: number }>`；body `data`；config `channelActionConfig()` |
| `POST /api/channel/copy/{id}` | **未实现** | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/channels/api.ts:388` `copyChannel(id: number, params: CopyChannelParams = {}): Promise<CopyChannelResponse>`；response `Promise<CopyChannelResponse>`；body `null`；config `channelActionConfig({ params })` |
| `GET /api/channel/default_base_urls` | 路由存在 `/api/channel/default_base_urls` | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/channels/api.ts:240` `getChannelDefaultBaseURLs(): Promise< Partial<Record<number, string>> >`；response `{     success: boolean     data: Partial<Record<number, string>>   }` |
| `DELETE /api/channel/disabled` | **未实现** | 本地删除/撤销副作用；归属与引用完整性 | `src/features/channels/api.ts:420` `deleteDisabledChannels(): Promise<{ success: boolean message?: string data?: number }>`；response `Promise<{   success: boolean   message?: string   data?: number }>`；config `channelActionConfig()` |
| `GET /api/channel/fetch_models/{id}` | 路由存在 `/api/channel/fetch_models/{id}` | 配置的上游凭据/厂商协议；测试、拉模型、重置等可能有费用或远端变更 | `src/features/channels/api.ts:374` `fetchUpstreamModels(id: number): Promise<FetchModelsResponse>`；response `Promise<FetchModelsResponse>`；config `channelActionConfig()` |
| `POST /api/channel/fetch_models` | **未实现** | 配置的上游凭据/厂商协议；测试、拉模型、重置等可能有费用或远端变更 | `src/features/channels/api.ts:738` `fetchModels(data: { base_url: string type: number key?: string channel_id?: number task_plugin_key?: string advanced_custom?: string header_override?: string proxy?: string }): Promise<FetchModelsResponse>`；response `Promise<FetchModelsResponse>`；body `data`；config `channelActionConfig()` |
| `POST /api/channel/fix` | **未实现** | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/channels/api.ts:404` `fixChannelAbilities(): Promise<{ success: boolean message?: string data?: { success: number; fails: number } }>`；response `Promise<{   success: boolean   message?: string   data?: { success: number; fails: number } }>`；body `undefined`；config `channelActionConfig()` |
| `GET /api/channel/models_enabled` | 路由存在 `/api/channel/models_enabled` | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/channels/api.ts:832` `getEnabledModels(): Promise<{ success: boolean message?: string data?: string[] }>`；response `Promise<{   success: boolean   message?: string   data?: string[] }>` |
| `GET /api/channel/models` | 路由存在 `/api/channel/models` | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/channels/api.ts:820` `getAllModels(): Promise<{ success: boolean message?: string data?: Array<{ id: string; [key: string]: unknown }> }>`；response `Promise<{   success: boolean   message?: string   data?: Array<{ id: string; [key: string]: unknown }> }>` |
| `POST /api/channel/multi_key/manage` | **未实现** | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/channels/api.ts:565` `manageMultiKeys(params: MultiKeyManageParams): Promise<MultiKeyStatusResponse \| { success: boolean; message?: string }>`；response `Promise<MultiKeyStatusResponse \| { success: boolean; message?: string }>`；body `params`；config `channelActionConfig()` |
| `DELETE /api/channel/ollama/delete` | **未实现** | 配置的上游凭据/厂商协议；测试、拉模型、重置等可能有费用或远端变更 | `src/features/channels/api.ts:753` `deleteOllamaModel(params: { channel_id: number model_name: string }): Promise<{ success: boolean; message?: string }>`；response `Promise<{ success: boolean; message?: string }>`；config `channelActionConfig({ data: params })` |
| `POST /api/channel/ollama/pull/stream` | **未实现** | 配置的上游凭据/厂商协议；测试、拉模型、重置等可能有费用或远端变更 | `src/features/channels/components/dialogs/ollama-models-dialog.tsx:248` `pullModel()`；body `JSON.stringify({ channel_id: channelId, model_name: pullName.trim(), })`；config `{ method: 'POST', credentials: 'include', headers: { ...authHeaders, Accept: 'text/event-stream', }, body: JSON.stringify({ channel_id: channelId, model_name: pullName.trim(), }), signal: controller.signal, }` |
| `GET /api/channel/ollama/version/{channelId}` | **未实现** | 配置的上游凭据/厂商协议；测试、拉模型、重置等可能有费用或远端变更 | `src/features/channels/api.ts:846` `getOllamaVersion(channelId: number): Promise<{ success: boolean; message?: string; data?: { version: string } }>`；response `Promise<{ success: boolean; message?: string; data?: { version: string } }>` |
| `GET /api/channel/ops` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/channels/api.ts:228` `getChannelOps(autoBan?: boolean): Promise<ChannelOpsResponse>`；response `Promise<ChannelOpsResponse>`；config `channelActionConfig({ params: autoBan === undefined ? undefined : { auto_ban: autoBan }, })` |
| `POST /api/channel/plugin_login/callback` | **未实现** | 配置的上游凭据/厂商协议；测试、拉模型、重置等可能有费用或远端变更 | `src/features/channels/api.ts:534` `submitPluginLoginCallback(plugin: string, params: Record<string, string>): Promise<{ channel_id: number; step: PluginLoginStep }>`；response `{     success: boolean     data: { channel_id: number; step: PluginLoginStep }   }`；body `{ plugin, params }`；config `channelActionConfig()` |
| `GET /api/channel/priority/order` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/channels/api.ts:65` `getChannelPriorityOrder(): Promise<PriorityOrder>`；response `{ success: boolean; data: PriorityOrder }`；config `{ disableDuplicate: true }` |
| `POST /api/channel/priority/reorder` | **未实现** | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/channels/api.ts:75` `reorderChannelPriority(move: PriorityMove): Promise<PriorityOrder>`；response `{ success: boolean; data: PriorityOrder }`；body `move` |
| `GET /api/channel/search` | 路由存在 `/api/channel/search` | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/channels/api.ts:210` `searchChannels(params: SearchChannelsParams): Promise<SearchChannelsResponse>`；response `Promise<SearchChannelsResponse>`；config `{ params }` |
| `POST /api/channel/status/batch` | **未实现** | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/channels/api.ts:295` `batchUpdateChannelStatus(ids: number[], status: number): Promise<{ success: boolean; message?: string; data?: number }>`；response `Promise<{ success: boolean; message?: string; data?: number }>`；body `{ ids, status }`；config `channelActionConfig()` |
| `POST /api/channel/tag/disabled` | **未实现** | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/channels/api.ts:693` `disableTagChannels(tag: string): Promise<{ success: boolean; message?: string }>`；response `Promise<{ success: boolean; message?: string }>`；body `{ tag }`；config `channelActionConfig()` |
| `POST /api/channel/tag/enabled` | **未实现** | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/channels/api.ts:679` `enableTagChannels(tag: string): Promise<{ success: boolean; message?: string }>`；response `Promise<{ success: boolean; message?: string }>`；body `{ tag }`；config `channelActionConfig()` |
| `GET /api/channel/tag/models` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/channels/api.ts:717` `getTagModels(tag: string): Promise<{ success: boolean; message?: string; data?: string }>`；response `Promise<{ success: boolean; message?: string; data?: string }>`；config `{ params: { tag } }` |
| `PUT /api/channel/tag` | **未实现** | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/channels/api.ts:707` `editTagChannels(params: TagOperationParams): Promise<{ success: boolean; message?: string }>`；response `Promise<{ success: boolean; message?: string }>`；body `params`；config `channelActionConfig()` |
| `GET /api/channel/test/{id}` | 路由存在 `/api/channel/test/{id}` | 配置的上游凭据/厂商协议；测试、拉模型、重置等可能有费用或远端变更 | `src/features/channels/api.ts:348` `testChannel(id: number, params?: { model?: string; endpoint_type?: string; stream?: boolean }): Promise<ChannelTestResponse>`；response `Promise<ChannelTestResponse>`；config `channelActionConfig({ params })` |
| `GET /api/channel/test` | **未实现** | 配置的上游凭据/厂商协议；测试、拉模型、重置等可能有费用或远端变更 | `src/features/channels/api.ts:767` `testAllChannels(): Promise<{ success: boolean message?: string }>`；response `Promise<{   success: boolean   message?: string }>`；config `channelActionConfig()` |
| `GET /api/channel/update_balance/{id}` | **未实现** | 配置的上游凭据/厂商协议；测试、拉模型、重置等可能有费用或远端变更 | `src/features/channels/api.ts:361` `updateChannelBalance(id: number): Promise<ChannelBalanceResponse>`；response `Promise<ChannelBalanceResponse>`；config `channelActionConfig()` |
| `GET /api/channel/update_balance/task/{taskId}` | **未实现** | 配置的上游凭据/厂商协议；测试、拉模型、重置等可能有费用或远端变更 | `src/features/channels/api.ts:805` `getChannelBalanceTask(taskId: string): Promise<{ success: boolean message?: string data?: ChannelBalanceTask \| null }>`；response `Promise<{   success: boolean   message?: string   data?: ChannelBalanceTask \| null }>`；config `channelActionConfig()` |
| `GET /api/channel/update_balance` | **未实现** | 配置的上游凭据/厂商协议；测试、拉模型、重置等可能有费用或远端变更 | `src/features/channels/api.ts:781` `updateAllChannelsBalance(): Promise<{ success: boolean message?: string /** `started` is false when a run was already queued or running; `task_id` is that run. */ data?: { started?: boolean; task_id?: string; status?: string } \| null }>`；response `Promise<{   success: boolean   message?: string   /** `started` is false when a run was already queued or running; `task_id` is that run. */   data?: { started?: boolean; task_id?: string; status?: string } \| null }>`；config `channelActionConfig()` |
| `POST /api/channel/upstream_updates/apply_all` | **未实现** | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/channels/hooks/use-channel-upstream-updates.ts:199` `<callback>()`；body `{}`；config `upstreamUpdateRequestConfig` |
| `POST /api/channel/upstream_updates/apply` | **未实现** | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/channels/hooks/use-channel-upstream-updates.ts:142` `<callback>({ addModels: selectedAdd = [], removeModels: selectedRemove = [], }: { addModels?: string[] removeModels?: string[] } = {})`；response `UpstreamUpdateResponse<{             added_models: string[] \| null             removed_models: string[] \| null             remaining_models: string[] \| null             remaining_remove_models: string[] \| null           }>`；body `{ id: channel.id, add_models: normSelectedAdd, ignore_models: [], remove_models: normSelectedRemove, }`；config `upstreamUpdateRequestConfig` |
| `POST /api/channel/upstream_updates/detect_all` | **未实现** | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/channels/hooks/use-channel-upstream-updates.ts:278` `<callback>()`；body `{}`；config `upstreamUpdateRequestConfig` |
| `POST /api/channel/upstream_updates/detect` | **未实现** | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/channels/hooks/use-channel-upstream-updates.ts:243` `<callback>(ch: UpstreamUpdateChannel \| null)`；response `UpstreamUpdateResponse<{             add_models: string[] \| null             remove_models: string[] \| null           }>`；body `{ id: ch.id }`；config `upstreamUpdateRequestConfig` |
| `GET /api/channel` | 路由存在 `/api/channel` | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/channels/api.ts:200` `getChannels(params: GetChannelsParams = {}): Promise<GetChannelsResponse>`；response `Promise<GetChannelsResponse>`；config `{ params }` |
| `POST /api/channel` | 路由存在 `/api/channel` | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/channels/api.ts:254` `createChannel(data: AddChannelRequest): Promise<{ success: boolean; message?: string; data?: { ids?: number[] } }>`；response `Promise<{ success: boolean; message?: string; data?: { ids?: number[] } }>`；body `data`；config `channelActionConfig()` |
| `PUT /api/channel` | 路由存在 `/api/channel` | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/channels/api.ts:265` `updateChannel(id: number, data: Partial<Channel>): Promise<{ success: boolean; message?: string; data?: Channel }>`；response `Promise<{ success: boolean; message?: string; data?: Channel }>`；body `{ id, ...data }`；config `channelActionConfig()` |
| `GET /api/prefill_group` | 路由存在 `/api/prefill_group` | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/channels/api.ts:873` `getPrefillGroups(type: 'model' \| 'group' = 'model'): Promise<{ success: boolean message?: string data?: Array<{ id: number; name: string; items: string \| string[] }> }>`；response `Promise<{   success: boolean   message?: string   data?: Array<{ id: number; name: string; items: string \| string[] }> }>`；config `{ params: { type } }`<br>`src/features/models/api.ts:261` `getPrefillGroups(type?: 'model' \| 'tag' \| 'endpoint'): Promise<PrefillGroupsResponse>`；response `Promise<PrefillGroupsResponse>`；config `{ params: type ? { type } : undefined, }` |
| `GET /api/task_plugin_options` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/channels/api.ts:156` `getTaskPluginOptions(): Promise<TaskPluginOption[]>`；response `{     success: boolean     data: TaskPluginOption[]   }`<br>`src/features/task-plugins/api.ts:214` `listRequestPluginOptions()`；response `ApiResponse<TaskPluginOption[]>` |

### dashboard

| 方法 / 路径模板 | 覆盖 | 依赖/副作用 | 调用方 / contract |
| --- | --- | --- | --- |
| `GET /api/data/flow/self` | 路由存在 `/api/data/flow/self` | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/dashboard/api.ts:79` `getFlowQuotaDates(params: { start_timestamp: number end_timestamp: number default_time?: string username?: string }, isAdmin = false)`；response `{     success: boolean     data?: FlowQuotaDataItem[]     message?: string   }`；config `{ params }` |
| `GET /api/data/flow` | 路由存在 `/api/data/flow` | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/dashboard/api.ts:79` `getFlowQuotaDates(params: { start_timestamp: number end_timestamp: number default_time?: string username?: string }, isAdmin = false)`；response `{     success: boolean     data?: FlowQuotaDataItem[]     message?: string   }`；config `{ params }` |
| `GET /api/data/self` | 路由存在 `/api/data/self` | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/dashboard/api.ts:47` `getUserQuotaDates(params: { start_timestamp: number end_timestamp: number default_time?: string username?: string }, isAdmin = false)`；response `{ success: boolean; data: QuotaDataItem[] }`；config `{ params }` |
| `GET /api/data/users` | 路由存在 `/api/data/users` | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/dashboard/api.ts:62` `getUserQuotaDataByUsers(params: { start_timestamp: number end_timestamp: number })`；response `{ success: boolean; data: QuotaDataItem[] }`；config `{ params }` |
| `GET /api/data` | 路由存在 `/api/data` | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/dashboard/api.ts:47` `getUserQuotaDates(params: { start_timestamp: number end_timestamp: number default_time?: string username?: string }, isAdmin = false)`；response `{ success: boolean; data: QuotaDataItem[] }`；config `{ params }` |
| `GET /api/uptime/status` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/dashboard/api.ts:89` `getUptimeStatus()`；response `{ success: boolean; data: UptimeGroupResult[] }` |

### home

| 方法 / 路径模板 | 覆盖 | 依赖/副作用 | 调用方 / contract |
| --- | --- | --- | --- |
| `GET /api/home_page_content` | 路由存在 `/api/home_page_content` | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/home/api.ts:35` `getHomePageContent(): Promise<HomePageContentResponse>`；response `Promise<HomePageContentResponse>`；config `{ headers: { 'Cache-Control': null }, }` |

### keys

| 方法 / 路径模板 | 覆盖 | 依赖/副作用 | 调用方 / contract |
| --- | --- | --- | --- |
| `POST /api/token/{id}/key` | 路由存在 `/api/token/{id}/key` | 凭证明文揭示；所有者或root+proof、no-store与审计 | `src/features/keys/api.ts:128` `fetchTokenKey(id: number): Promise<{ success: boolean; message?: string; data?: { key: string } }>`；response `Promise<{ success: boolean; message?: string; data?: { key: string } }>` |
| `DELETE /api/token/{id}` | 路由存在 `/api/token/{id}` | 本地删除/撤销副作用；归属与引用完整性 | `src/features/keys/api.ts:103` `deleteApiKey(id: number): Promise<ApiResponse>`；response `Promise<ApiResponse>` |
| `GET /api/token/{id}` | 路由存在 `/api/token/{id}` | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/keys/api.ts:60` `getApiKey(id: number): Promise<ApiResponse<ApiKey>>`；response `Promise<ApiResponse<ApiKey>>` |
| `GET /api/token/auto-groups` | 路由存在 `/api/token/auto-groups` | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/keys/api.ts:68` `getTokenAutoGroups(): Promise< ApiResponse<TokenAutoGroupsConfig> >`；response `Promise<   ApiResponse<TokenAutoGroupsConfig> >` |
| `POST /api/token/batch/keys` | 路由存在 `/api/token/batch/keys` | 凭证明文揭示；所有者或root+proof、no-store与审计 | `src/features/keys/api.ts:138` `fetchTokenKeysBatch(ids: number[]): Promise<{ success: boolean message?: string data?: { keys: Record<number, string> } }>`；response `Promise<{   success: boolean   message?: string   data?: { keys: Record<number, string> } }>`；body `{ ids }` |
| `POST /api/token/batch` | 路由存在 `/api/token/batch` | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/keys/api.ts:111` `batchDeleteApiKeys(ids: number[]): Promise<ApiResponse<number>>`；response `Promise<ApiResponse<number>>`；body `{ ids }` |
| `GET /api/token/policy-models` | 路由存在 `/api/token/policy-models` | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/keys/api.ts:81` `getTokenPolicyModels(group: string, autoGroups: string[], modelLimits: string[]): Promise<ApiResponse<string[]>>`；response `Promise<ApiResponse<string[]>>`；query `{params.toString()}` |
| `GET /api/token/search` | 路由存在 `/api/token/search` | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/keys/api.ts:54` `searchApiKeys(params: SearchApiKeysParams): Promise<GetApiKeysResponse>`；response `Promise<GetApiKeysResponse>`；query `{queryParams.toString()}` |
| `GET /api/token` | 路由存在 `/api/token` | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/keys/api.ts:40` `getApiKeys(params: GetApiKeysParams = {}): Promise<GetApiKeysResponse>`；response `Promise<GetApiKeysResponse>`；query `p={p}&size={size}` |
| `POST /api/token` | 路由存在 `/api/token` | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/keys/api.ts:89` `createApiKey(data: ApiKeyFormData): Promise<ApiResponse<ApiKey>>`；response `Promise<ApiResponse<ApiKey>>`；body `data` |
| `PUT /api/token` | 路由存在 `/api/token` | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/keys/api.ts:97` `updateApiKey(data: ApiKeyFormData & { id: number }): Promise<ApiResponse<ApiKey>>`；response `Promise<ApiResponse<ApiKey>>`；body `data`<br>`src/features/keys/api.ts:120` `updateApiKeyStatus(id: number, status: number): Promise<ApiResponse<ApiKey>>`；response `Promise<ApiResponse<ApiKey>>`；body `{ id, status }`；query `status_only=true` |

### legal

| 方法 / 路径模板 | 覆盖 | 依赖/副作用 | 调用方 / contract |
| --- | --- | --- | --- |
| `GET /api/privacy-policy` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/legal/api.ts:36` `getPrivacyPolicy(): Promise<LegalDocumentResponse>`；response `LegalDocumentResponse`；config `{ headers: { 'Cache-Control': null }, }` |
| `GET /api/user-agreement` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/legal/api.ts:29` `getUserAgreement(): Promise<LegalDocumentResponse>`；response `LegalDocumentResponse`；config `{ headers: { 'Cache-Control': null }, }` |

### model-pricing

| 方法 / 路径模板 | 覆盖 | 依赖/副作用 | 调用方 / contract |
| --- | --- | --- | --- |
| `POST /api/option/model_pricing/convert` | **未实现** | 持久化设置；安全/定价/支付/通知项必须实际生效，不能只保存或回显 | `src/features/model-pricing/api.ts:96` `previewModelPricingConversion(request: { model_name: string pricing: PricingValues }): Promise<ModelPricingConversion>`；response `Promise<ModelPricingConversion>`；body `request` |
| `POST /api/option/model_pricing/preview` | **未实现** | 持久化设置；安全/定价/支付/通知项必须实际生效，不能只保存或回显 | `src/features/model-pricing/api.ts:114` `previewModelPricing(request: { model_name: string pricing: PricingValues }): Promise<{ effective: PricingValues cacheWriteMode?: CacheWriteMode billingDetails?: LegacyBillingDetails }>`；response `Promise<{   effective: PricingValues   cacheWriteMode?: CacheWriteMode   billingDetails?: LegacyBillingDetails }>`；body `request` |
| `GET /api/option/model_pricing` | **未实现** | 设置/密钥去敏/权限分层；部分配置依赖外部商户或身份服务 | `src/features/model-pricing/api.ts:134` `getModelPricing(names: string[] = []): Promise<ModelPricingConfig>`；response `Promise<ModelPricingConfig>`；config `{ params }` |
| `PATCH /api/option/model_pricing` | **未实现** | 持久化设置；安全/定价/支付/通知项必须实际生效，不能只保存或回显 | `src/features/model-pricing/api.ts:163` `saveModelPricing(changes: ModelPricingChange[])`；body `{ changes }` |

### models

| 方法 / 路径模板 | 覆盖 | 依赖/副作用 | 调用方 / contract |
| --- | --- | --- | --- |
| `GET /api/deployments/{deploymentId}/containers/{containerId}` | **未实现** | 外部GPU控制面/凭据；创建、扩时、更新、删除有真实资源和费用副作用 | `src/features/models/api.ts:426` `getDeploymentContainerDetails(deploymentId: string \| number, containerId: string): Promise<{ success: boolean message?: string data?: Record<string, unknown> }>`；response `Promise<{   success: boolean   message?: string   data?: Record<string, unknown> }>` |
| `GET /api/deployments/{deploymentId}/containers` | **未实现** | 外部GPU控制面/凭据；创建、扩时、更新、删除有真实资源和费用副作用 | `src/features/models/api.ts:411` `listDeploymentContainers(deploymentId: string \| number): Promise<{ success: boolean message?: string data?: { total?: number containers?: Array<Record<string, unknown>> } }>`；response `Promise<{   success: boolean   message?: string   data?: {     total?: number     containers?: Array<Record<string, unknown>>   } }>` |
| `GET /api/deployments/{deploymentId}/logs` | **未实现** | 外部GPU控制面/凭据；创建、扩时、更新、删除有真实资源和费用副作用 | `src/features/models/api.ts:458` `getDeploymentLogs(deploymentId: string \| number, params: { container_id: string stream?: 'stdout' \| 'stderr' \| 'all' \| string level?: string cursor?: string limit?: number follow?: boolean start_time?: string end_time?: string }): Promise<{ success: boolean; message?: string; data?: string }>`；response `Promise<{ success: boolean; message?: string; data?: string }>`；config `{ params }` |
| `POST /api/deployments/{id}/extend` | **未实现** | 外部GPU控制面/凭据；创建、扩时、更新、删除有真实资源和费用副作用 | `src/features/models/api.ts:628` `extendDeployment(id: string \| number, durationHours: number): Promise<{ success: boolean message?: string data?: Record<string, unknown> }>`；response `Promise<{   success: boolean   message?: string   data?: Record<string, unknown> }>`；body `{ duration_hours: durationHours, }` |
| `PUT /api/deployments/{id}/name` | **未实现** | 外部GPU控制面/凭据；创建、扩时、更新、删除有真实资源和费用副作用 | `src/features/models/api.ts:613` `updateDeploymentName(id: string \| number, name: string): Promise<{ success: boolean message?: string data?: Record<string, unknown> }>`；response `Promise<{   success: boolean   message?: string   data?: Record<string, unknown> }>`；body `{ name }` |
| `DELETE /api/deployments/{id}` | **未实现** | 外部GPU控制面/凭据；创建、扩时、更新、删除有真实资源和费用副作用 | `src/features/models/api.ts:438` `deleteDeployment(id: string \| number): Promise<{ success: boolean; message?: string }>`；response `Promise<{ success: boolean; message?: string }>` |
| `GET /api/deployments/{id}` | **未实现** | 外部GPU控制面/凭据；创建、扩时、更新、删除有真实资源和费用副作用 | `src/features/models/api.ts:394` `getDeployment(id: string \| number): Promise<{ success: boolean message?: string data?: Record<string, unknown> }>`；response `Promise<{   success: boolean   message?: string   data?: Record<string, unknown> }>` |
| `PUT /api/deployments/{id}` | **未实现** | 外部GPU控制面/凭据；创建、扩时、更新、删除有真实资源和费用副作用 | `src/features/models/api.ts:598` `updateDeployment(id: string \| number, data: { env_variables?: Record<string, string> secret_env_variables?: Record<string, string> entrypoint?: string[] traffic_port?: number \| null image_url?: string registry_username?: string registry_secret?: string args?: string[] command?: string }): Promise<{ success: boolean message?: string data?: Record<string, unknown> }>`；response `Promise<{   success: boolean   message?: string   data?: Record<string, unknown> }>`；body `payload` |
| `GET /api/deployments/available-replicas` | **未实现** | 外部GPU控制面/凭据；创建、扩时、更新、删除有真实资源和费用副作用 | `src/features/models/api.ts:495` `getAvailableReplicas(params: { hardware_id: string gpu_count: number }): Promise<{ success: boolean data?: { replicas?: Array<Record<string, unknown>> } }>`；response `Promise<{   success: boolean   data?: { replicas?: Array<Record<string, unknown>> } }>`；config `{ params }` |
| `GET /api/deployments/check-name` | **未实现** | 外部GPU控制面/凭据；创建、扩时、更新、删除有真实资源和费用副作用 | `src/features/models/api.ts:642` `checkClusterNameAvailability(name: string): Promise<{ success: boolean message?: string data?: { available?: boolean; name?: string } }>`；response `Promise<{   success: boolean   message?: string   data?: { available?: boolean; name?: string } }>`；config `{ params: { name }, }` |
| `GET /api/deployments/hardware-types` | **未实现** | 外部GPU控制面/凭据；创建、扩时、更新、删除有真实资源和费用副作用 | `src/features/models/api.ts:469` `getHardwareTypes(): Promise<{ success: boolean data?: { hardware_types?: Array<Record<string, unknown>> } }>`；response `Promise<{   success: boolean   data?: { hardware_types?: Array<Record<string, unknown>> } }>` |
| `GET /api/deployments/locations` | **未实现** | 外部GPU控制面/凭据；创建、扩时、更新、删除有真实资源和费用副作用 | `src/features/models/api.ts:481` `getDeploymentLocations(): Promise<{ success: boolean message?: string data?: { locations?: Array<Record<string, unknown>>; total?: number } }>`；response `Promise<{   success: boolean   message?: string   data?: { locations?: Array<Record<string, unknown>>; total?: number } }>` |
| `POST /api/deployments/price-estimation` | **未实现** | 外部GPU控制面/凭据；创建、扩时、更新、删除有真实资源和费用副作用 | `src/features/models/api.ts:538` `estimatePrice(params: { location_ids: Array<string \| number> hardware_id: string \| number gpus_per_container: number duration_hours: number replica_count: number currency?: string }): Promise<{ success: boolean message?: string data?: Record<string, unknown> }>`；response `Promise<{   success: boolean   message?: string   data?: Record<string, unknown> }>`；body `payload` |
| `GET /api/deployments/search` | **未实现** | 外部GPU控制面/凭据；创建、扩时、更新、删除有真实资源和费用副作用 | `src/features/models/api.ts:382` `searchDeployments(params: { p?: number page_size?: number status?: string keyword?: string }): Promise<ListDeploymentsResponse>`；response `Promise<ListDeploymentsResponse>`；config `{ params }` |
| `POST /api/deployments/settings/test-connection` | **未实现** | 外部GPU控制面/凭据；创建、扩时、更新、删除有真实资源和费用副作用 | `src/features/models/api.ts:326` `testDeploymentConnection(): Promise<{ success: boolean message?: string }>`；response `Promise<{   success: boolean   message?: string }>`；body `{}`；config `config`<br>`src/features/models/api.ts:350` `testDeploymentConnectionWithKey(apiKey?: string): Promise<{ success: boolean message?: string }>`；response `Promise<{   success: boolean   message?: string }>`；body `payload`；config `config` |
| `GET /api/deployments/settings` | **未实现** | 外部GPU控制面/凭据；创建、扩时、更新、删除有真实资源和费用副作用 | `src/features/models/api.ts:312` `getDeploymentSettings(): Promise<DeploymentSettingsResponse>`；response `Promise<DeploymentSettingsResponse>` |
| `GET /api/deployments` | **未实现** | 外部GPU控制面/凭据；创建、扩时、更新、删除有真实资源和费用副作用 | `src/features/models/api.ts:366` `listDeployments(params: { p?: number page_size?: number status?: string }): Promise<ListDeploymentsResponse>`；response `Promise<ListDeploymentsResponse>`；config `{ params }` |
| `POST /api/deployments` | **未实现** | 外部GPU控制面/凭据；创建、扩时、更新、删除有真实资源和费用副作用 | `src/features/models/api.ts:569` `createDeployment(data: { resource_private_name: string duration_hours: number gpus_per_container: number hardware_id: number location_ids: number[] container_config: { replica_count: number env_variables?: Record<string, string> secret_env_variables?: Record<string, string> entrypoint?: string[] traffic_port?: number args?: string[] } registry_config: { image_url: string registry_username?: string registry_secret?: string } }): Promise<{ success: boolean message?: string data?: Record<string, unknown> }>`；response `Promise<{   success: boolean   message?: string   data?: Record<string, unknown> }>`；body `data` |
| `DELETE /api/models/{id}` | **未实现** | 本地删除/撤销副作用；归属与引用完整性 | `src/features/models/api.ts:119` `deleteModel(id: number, removeFromChannels = false, removePricing = false): Promise<{ success: boolean; message?: string; data: ModelDeleteResult }>`；response `Promise<{ success: boolean; message?: string; data: ModelDeleteResult }>`；config `{ params: { remove_from_channels: removeFromChannels, remove_pricing: removePricing, }, }` |
| `GET /api/models/{id}` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/models/api.ts:70` `getModel(id: number): Promise<GetModelResponse>`；response `Promise<GetModelResponse>` |
| `POST /api/models/delete` | **未实现** | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/models/api.ts:658` `deleteModels(modelIds: number[], removeFromChannels = false, removePricing = false): Promise<{ success: boolean; message?: string; data: ModelDeleteResult }>`；response `Promise<{ success: boolean; message?: string; data: ModelDeleteResult }>`；body `{ model_ids: modelIds, remove_from_channels: removeFromChannels, remove_pricing: removePricing, }` |
| `GET /api/models/missing` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/models/api.ts:240` `getMissingModels(): Promise<MissingModelsResponse>`；response `Promise<MissingModelsResponse>` |
| `GET /api/models/search` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/models/api.ts:62` `searchModels(params: SearchModelsParams): Promise<GetModelsResponse>`；response `Promise<GetModelsResponse>`；config `{ params }` |
| `GET /api/models/square_usage` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/models/api.ts:251` `getModelSquareUsage(days: number): Promise<ModelSquareUsageResponse>`；response `Promise<ModelSquareUsageResponse>`；config `{ params: { days } }` |
| `GET /api/models/sync_upstream/preview` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/models/api.ts:228` `previewUpstreamDiff(params?: { locale?: SyncLocale source?: SyncSource }): Promise<PreviewUpstreamDiffResponse>`；response `Promise<PreviewUpstreamDiffResponse>`；query `{searchParams.toString()}`<br>`src/features/models/api.ts:228` `previewUpstreamDiff(params?: { locale?: SyncLocale source?: SyncSource }): Promise<PreviewUpstreamDiffResponse>`；response `Promise<PreviewUpstreamDiffResponse>` |
| `POST /api/models/sync_upstream` | **未实现** | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/models/api.ts:206` `syncUpstream(params: MetadataSyncRequest): Promise<SyncUpstreamResponse>`；response `Promise<SyncUpstreamResponse>`；body `params` |
| `GET /api/models` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/models/api.ts:52` `getModels(params: GetModelsParams = {}): Promise<GetModelsResponse>`；response `Promise<GetModelsResponse>`；config `{ params }` |
| `POST /api/models` | **未实现** | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/models/api.ts:80` `createModel(data: Partial<Model>): Promise<{ success: boolean; message?: string; data?: Model }>`；response `Promise<{ success: boolean; message?: string; data?: Model }>`；body `data`；config `{ skipBusinessError: true, skipErrorHandler: true, }` |
| `PUT /api/models` | **未实现** | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/models/api.ts:93` `updateModel(data: Partial<Model> & { id: number }): Promise<{ success: boolean; message?: string; data?: Model }>`；response `Promise<{ success: boolean; message?: string; data?: Model }>`；body `data`；config `{ skipBusinessError: true, skipErrorHandler: true, }`<br>`src/features/models/api.ts:107` `updateModelStatus(id: number, status: number): Promise<{ success: boolean; message?: string }>`；response `Promise<{ success: boolean; message?: string }>`；body `{ id, status }`；query `status_only=true` |
| `DELETE /api/prefill_group/{id}` | **未实现** | 本地删除/撤销副作用；归属与引用完整性 | `src/features/models/api.ts:300` `deletePrefillGroup(id: number): Promise<{ success: boolean; message?: string }>`；response `Promise<{ success: boolean; message?: string }>` |
| `POST /api/prefill_group` | **未实现** | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/models/api.ts:276` `createPrefillGroup(data: { name: string type: 'model' \| 'tag' \| 'endpoint' items: string \| string[] description?: string }): Promise<{ success: boolean; message?: string }>`；response `Promise<{ success: boolean; message?: string }>`；body `data` |
| `PUT /api/prefill_group` | **未实现** | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/models/api.ts:290` `updatePrefillGroup(data: { id: number type?: 'model' \| 'tag' \| 'endpoint' name?: string items?: string \| string[] description?: string }): Promise<{ success: boolean; message?: string }>`；response `Promise<{ success: boolean; message?: string }>`；body `data` |
| `DELETE /api/vendors/{id}` | **未实现** | 本地删除/撤销副作用；归属与引用完整性 | `src/features/models/api.ts:192` `deleteVendor(id: number): Promise<{ success: boolean; message?: string }>`；response `Promise<{ success: boolean; message?: string }>` |
| `GET /api/vendors/{id}` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/models/api.ts:162` `getVendor(id: number): Promise<GetVendorResponse>`；response `Promise<GetVendorResponse>` |
| `POST /api/vendors/operations/preview` | **未实现** | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/models/vendor-api.ts:108` `previewVendorOperation(operation: VendorOperation): Promise<VendorOperationPreview>`；response `Promise<VendorOperationPreview>`；body `operation` |
| `POST /api/vendors/operations` | **未实现** | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/models/vendor-api.ts:120` `applyVendorOperation(operation: VendorOperation): Promise<VendorOperationResult>`；response `Promise<VendorOperationResult>`；body `operation` |
| `GET /api/vendors/search` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/models/api.ts:154` `searchVendors(params: { association?: string keyword?: string p?: number page_size?: number }): Promise<GetVendorsResponse>`；response `Promise<GetVendorsResponse>`；config `{ params }` |
| `GET /api/vendors` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/models/api.ts:139` `getVendors(params?: { p?: number page_size?: number }): Promise<GetVendorsResponse>`；response `Promise<GetVendorsResponse>`；config `{ params: params \|\| { page_size: 1000 }, }` |
| `POST /api/vendors` | **未实现** | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/models/api.ts:172` `createVendor(data: Partial<Vendor>): Promise<{ success: boolean; message?: string; data?: Vendor }>`；response `Promise<{ success: boolean; message?: string; data?: Vendor }>`；body `data` |
| `PUT /api/vendors` | **未实现** | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/models/api.ts:182` `updateVendor(data: Partial<Vendor> & { id: number }): Promise<{ success: boolean; message?: string; data?: Vendor }>`；response `Promise<{ success: boolean; message?: string; data?: Vendor }>`；body `data` |

### performance-metrics

| 方法 / 路径模板 | 覆盖 | 依赖/副作用 | 调用方 / contract |
| --- | --- | --- | --- |
| `GET /api/data/perf-metrics/summary` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/performance-metrics/api.ts:26` `getDashboardPerfMetricsSummary(hours = 24): Promise<PerfSummaryAllData>`；response `PerfSummaryAllData`；config `{ params: { hours }, }` |
| `GET /api/perf-metrics/summary` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/performance-metrics/api.ts:39` `getPerfMetricsSummary(hours = 24, recentModels?: string[]): Promise<PerfSummaryAllData>`；response `PerfSummaryAllData`；config `{ params: { hours, recent_model: recentModels }, paramsSerializer: { indexes: null }, }` |
| `GET /api/perf-metrics` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/performance-metrics/api.ts:50` `getPerfMetrics(modelName: string, hours = 24): Promise<PerformanceMetricsData>`；response `PerformanceMetricsData`；config `{ params: { model: modelName, hours, }, }` |

### playground

| 方法 / 路径模板 | 覆盖 | 依赖/副作用 | 调用方 / contract |
| --- | --- | --- | --- |
| `GET /api/user/models` | 路由存在 `/api/user/models` | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/playground/api.ts:48` `getUserModels(group: string): Promise<ModelOption[]>`；response `Promise<ModelOption[]>`；config `{ params: { group }, }`<br>`src/lib/api.ts:56` `getUserModels(): Promise<{ success: boolean message?: string data?: string[] }>`；response `Promise<{   success: boolean   message?: string   data?: string[] }>` |
| `GET /api/user/self/groups` | 路由存在 `/api/user/self/groups` | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/playground/api.ts:68` `getUserGroups(): Promise<GroupOption[]>`；response `Promise<GroupOption[]>`<br>`src/lib/api.ts:65` `getUserGroups(): Promise<{ success: boolean message?: string data?: Record<string, { desc: string; ratio: number \| string }> }>`；response `Promise<{   success: boolean   message?: string   data?: Record<string, { desc: string; ratio: number \| string }> }>` |
| `POST /pg/chat/completions` | 路由存在 `/pg/chat/completions` | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/playground/api.ts:37` `sendChatCompletion(payload: ChatCompletionRequest, signal?: AbortSignal): Promise<ChatCompletionResponse>`；response `Promise<ChatCompletionResponse>`；body `payload`；config `{ signal, skipErrorHandler: true, } as Record<string, unknown>`<br>`src/features/playground/hooks/use-stream-request.ts:195` `<callback>(payload, headers)`；config `{ headers, method: 'POST', payload: JSON.stringify(payload), }` |

### pricing

| 方法 / 路径模板 | 覆盖 | 依赖/副作用 | 调用方 / contract |
| --- | --- | --- | --- |
| `GET /api/pricing` | 路由存在 `/api/pricing` | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/pricing/api.ts:29` `getPricing(): Promise<PricingData>`；response `Promise<PricingData>` |

### profile

| 方法 / 路径模板 | 覆盖 | 依赖/副作用 | 调用方 / contract |
| --- | --- | --- | --- |
| `POST /api/oauth/email/bind/resend` | **未实现** | OAuth/邮件/Telegram等身份依赖；令牌/绑定/权限敏感 | `src/features/profile/api.ts:165` `resendEmailBinding(flowToken: string, signal: AbortSignal): Promise<EmailBindingFlow>`；response `Promise<EmailBindingFlow>`；body `{ flow_token: flowToken }`；config `{ ...authRequestOptions, singleUseAuthorization: true, signal, }` |
| `POST /api/oauth/email/bind/start` | **未实现** | OAuth/邮件/Telegram等身份依赖；令牌/绑定/权限敏感 | `src/features/profile/api.ts:147` `startEmailBinding(email: string, proofToken: string, signal: AbortSignal): Promise<EmailBindingFlow>`；response `Promise<EmailBindingFlow>`；body `{ email }`；config `{ ...authRequestOptions, headers: { 'X-Security-Proof': proofToken }, singleUseAuthorization: true, signal, }` |
| `POST /api/oauth/telegram/bind/start` | **未实现** | OAuth/邮件/Telegram等身份依赖；令牌/绑定/权限敏感 | `src/features/profile/api.ts:227` `startTelegramBind(): Promise< ApiResponse<TelegramBindFlow> >`；response `Promise<   ApiResponse<TelegramBindFlow> >` |
| `POST /api/oauth/wechat/bind` | **未实现** | OAuth/邮件/Telegram等身份依赖；令牌/绑定/权限敏感 | `src/features/profile/api.ts:205` `bindWeChat(code: string, proofToken: string, signal: AbortSignal): Promise<AccountSecurityResult>`；response `Promise<AccountSecurityResult>`；body `{ code }`；config `{ ...authRequestOptions, headers: { 'X-Security-Proof': proofToken }, singleUseAuthorization: true, signal, }` |
| `GET /api/user/checkin` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/profile/api.ts:292` `getCheckinStatus(month: string): Promise<ApiResponse<CheckinStatusResponse>>`；response `Promise<ApiResponse<CheckinStatusResponse>>`；query `month={month}` |
| `POST /api/user/checkin` | **未实现** | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/profile/api.ts:305` `performCheckin(turnstileToken?: string): Promise<ApiResponse<CheckinResponse>>`；response `Promise<ApiResponse<CheckinResponse>>`；query `turnstile={turnstileToken}`<br>`src/features/profile/api.ts:305` `performCheckin(turnstileToken?: string): Promise<ApiResponse<CheckinResponse>>`；response `Promise<ApiResponse<CheckinResponse>>` |
| `DELETE /api/user/oauth/bindings/{providerId}` | **未实现** | OAuth/邮件/Telegram等身份依赖；令牌/绑定/权限敏感 | `src/features/profile/api.ts:273` `unbindCustomOAuth(providerId: number, proofToken: string, signal: AbortSignal): Promise<AccountSecurityResult>`；response `Promise<AccountSecurityResult>`；config `{ ...authRequestOptions, headers: { 'X-Security-Proof': proofToken }, singleUseAuthorization: true, signal, }` |
| `GET /api/user/oauth/bindings` | **未实现** | OAuth/邮件/Telegram等身份依赖；令牌/绑定/权限敏感 | `src/features/profile/api.ts:260` `getSelfOAuthBindings(): Promise< ApiResponse<CustomOAuthBinding[]> >`；response `Promise<   ApiResponse<CustomOAuthBinding[]> >` |
| `DELETE /api/user/self` | **未实现** | 本地删除/撤销副作用；归属与引用完整性 | `src/features/profile/api.ts:109` `deleteUserAccount(proof: string, signal: AbortSignal): Promise<AccountSecurityResult>`；response `Promise<AccountSecurityResult>`；config `{ ...authRequestOptions, headers: { 'X-Security-Proof': proof }, singleUseAuthorization: true, signal, }` |
| `GET /api/user/self` | 路由存在 `/api/user/self` | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/profile/api.ts:44` `getUserProfile(): Promise<ApiResponse<UserProfile>>`；response `Promise<ApiResponse<UserProfile>>`<br>`src/features/profile/components/sidebar-modules-card.tsx:158` `<callback>()`<br>`src/lib/api.ts:45` `getSelf()`；config `{ skipErrorHandler: true, }` |
| `DELETE /api/user/sessions/{sid}` | **未实现** | 账户安全凭据/会话；撤销、授权、MFA、proof绑定敏感 | `src/features/profile/api.ts:241` `revokeLoginSession(sid: string): Promise<ApiResponse>`；response `Promise<ApiResponse>` |
| `POST /api/user/sessions/revoke-others` | **未实现** | 账户安全凭据/会话；撤销、授权、MFA、proof绑定敏感 | `src/features/profile/api.ts:246` `revokeOtherLoginSessions(): Promise<ApiResponse>`；response `Promise<ApiResponse>` |
| `GET /api/user/sessions` | **未实现** | 账户安全凭据/会话；撤销、授权、MFA、proof绑定敏感 | `src/features/profile/api.ts:236` `getLoginSessions(): Promise<ApiResponse<LoginSession[]>>`；response `Promise<ApiResponse<LoginSession[]>>` |
| `PUT /api/user/setting` | **未实现** | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/profile/api.ts:87` `updateUserSettings(data: UpdateUserSettingsRequest): Promise<ApiResponse>`；response `Promise<ApiResponse>`；body `{ ...settings, ...data }` |

### rankings

| 方法 / 路径模板 | 覆盖 | 依赖/副作用 | 调用方 / contract |
| --- | --- | --- | --- |
| `GET /api/rankings` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/rankings/api.ts:32` `getRankings(period: RankingPeriod): Promise<RankingsResponse>`；response `Promise<RankingsResponse>`；config `{ params: { period } }` |

### redemption-codes

| 方法 / 路径模板 | 覆盖 | 依赖/副作用 | 调用方 / contract |
| --- | --- | --- | --- |
| `DELETE /api/redemption/{id}` | **未实现** | 具有额度价值的兑换码；发放/删除/兑换需事务及审计 | `src/features/redemption-codes/api.ts:92` `deleteRedemption(id: number): Promise<ApiResponse>`；response `Promise<ApiResponse>` |
| `GET /api/redemption/{id}` | **未实现** | 具有额度价值的兑换码；发放/删除/兑换需事务及审计 | `src/features/redemption-codes/api.ts:61` `getRedemption(id: number): Promise<ApiResponse<Redemption>>`；response `Promise<ApiResponse<Redemption>>` |
| `POST /api/redemption/batch` | **未实现** | 具有额度价值的兑换码；发放/删除/兑换需事务及审计 | `src/features/redemption-codes/api.ts:105` `batchDeleteRedemptions(ids: number[]): Promise<ApiResponse<number>>`；response `Promise<ApiResponse<number>>`；body `{ ids }` |
| `DELETE /api/redemption/invalid` | **未实现** | 具有额度价值的兑换码；发放/删除/兑换需事务及审计 | `src/features/redemption-codes/api.ts:98` `deleteInvalidRedemptions(): Promise<ApiResponse<number>>`；response `Promise<ApiResponse<number>>` |
| `GET /api/redemption/search` | **未实现** | 具有额度价值的兑换码；发放/删除/兑换需事务及审计 | `src/features/redemption-codes/api.ts:53` `searchRedemptions(params: SearchRedemptionsParams): Promise<GetRedemptionsResponse>`；response `Promise<GetRedemptionsResponse>`；query `{queryParams.toString()}` |
| `GET /api/redemption` | **未实现** | 具有额度价值的兑换码；发放/删除/兑换需事务及审计 | `src/features/redemption-codes/api.ts:39` `getRedemptions(params: GetRedemptionsParams = {}): Promise<GetRedemptionsResponse>`；response `Promise<GetRedemptionsResponse>`；query `p={p}&page_size={page_size}` |
| `POST /api/redemption` | **未实现** | 具有额度价值的兑换码；发放/删除/兑换需事务及审计 | `src/features/redemption-codes/api.ts:69` `createRedemption(data: RedemptionFormData): Promise<ApiResponse<string[]>>`；response `Promise<ApiResponse<string[]>>`；body `data` |
| `PUT /api/redemption` | **未实现** | 具有额度价值的兑换码；发放/删除/兑换需事务及审计 | `src/features/redemption-codes/api.ts:77` `updateRedemption(data: RedemptionFormData & { id: number }): Promise<ApiResponse<Redemption>>`；response `Promise<ApiResponse<Redemption>>`；body `data`<br>`src/features/redemption-codes/api.ts:86` `updateRedemptionStatus(id: number, status: number): Promise<ApiResponse<Redemption>>`；response `Promise<ApiResponse<Redemption>>`；body `{ id, status }`；query `status_only=true` |

### security

| 方法 / 路径模板 | 覆盖 | 依赖/副作用 | 调用方 / contract |
| --- | --- | --- | --- |
| `POST /api/user/2fa/enable` | **未实现** | 账户安全凭据/会话；撤销、授权、MFA、proof绑定敏感 | `src/features/security/api.ts:208` `enable2FA(code: string, flowToken: string, signal: AbortSignal): Promise<unknown>`；response `Promise<unknown>`；body `{ code, flow_token: flowToken }`；config `{ ...authRequestOptions, signal, acceptAuthRotation: true, singleUseAuthorization: true, }` |
| `POST /api/user/2fa/setup` | **未实现** | 账户安全凭据/会话；撤销、授权、MFA、proof绑定敏感 | `src/features/security/api.ts:194` `setup2FA(proofToken: string, signal: AbortSignal): Promise<TwoFASetupData>`；response `Promise<TwoFASetupData>`；body `undefined`；config `{ ...authRequestOptions, signal, headers: { 'X-Security-Proof': proofToken }, }` |
| `GET /api/user/2fa/status` | **未实现** | 账户安全凭据/会话；撤销、授权、MFA、proof绑定敏感 | `src/features/security/api.ts:186` `get2FAStatus(): Promise<TwoFAStatus>`；response `Promise<TwoFAStatus>`；config `authRequestOptions` |
| `DELETE /api/user/access_tokens/{id}` | **未实现** | 账户安全凭据/会话；撤销、授权、MFA、proof绑定敏感 | `src/features/security/api.ts:152` `revokeAccessToken(id: number, proofToken: string, signal: AbortSignal): Promise<void>`；response `Promise<void>`；config `{ ...authRequestOptions, headers: { 'X-Security-Proof': proofToken }, singleUseAuthorization: true, signal, }` |
| `PATCH /api/user/access_tokens/{id}` | **未实现** | 账户安全凭据/会话；撤销、授权、MFA、proof绑定敏感 | `src/features/security/api.ts:141` `updateAccessToken(id: number, input: AccessTokenUpdate, proof?: { token: string; signal: AbortSignal }): Promise<AccessTokenItem>`；response `Promise<AccessTokenItem>`；body `input`；config `options` |
| `GET /api/user/access_tokens/catalog` | **未实现** | 账户安全凭据/会话；撤销、授权、MFA、proof绑定敏感 | `src/features/security/api.ts:90` `getAccessTokenCatalog(): Promise<AccessTokenCatalog>`；response `Promise<AccessTokenCatalog>`；config `authRequestOptions` |
| `DELETE /api/user/access_tokens/legacy` | **未实现** | 账户安全凭据/会话；撤销、授权、MFA、proof绑定敏感 | `src/features/security/api.ts:167` `revokeLegacyAccessToken(proofToken: string, signal: AbortSignal): Promise<void>`；response `Promise<void>`；config `{ ...authRequestOptions, headers: { 'X-Security-Proof': proofToken }, singleUseAuthorization: true, signal, }` |
| `GET /api/user/access_tokens/scopes` | **未实现** | 账户安全凭据/会话；撤销、授权、MFA、proof绑定敏感 | `src/features/security/api.ts:101` `getAccessTokenScopes(): Promise<{ resources: PermissionResourceDef[] }>`；response `Promise<{   resources: PermissionResourceDef[] }>`；config `authRequestOptions` |
| `GET /api/user/access_tokens` | **未实现** | 账户安全凭据/会话；撤销、授权、MFA、proof绑定敏感 | `src/features/security/api.ts:83` `listAccessTokens(): Promise<AccessTokenList>`；response `Promise<AccessTokenList>`；config `authRequestOptions` |
| `POST /api/user/access_tokens` | **未实现** | 账户安全凭据/会话；撤销、授权、MFA、proof绑定敏感 | `src/features/security/api.ts:112` `createAccessToken(input: AccessTokenInput, proofToken: string, signal: AbortSignal): Promise<CreatedAccessToken>`；response `Promise<CreatedAccessToken>`；body `input`；config `{ ...authRequestOptions, headers: { 'X-Security-Proof': proofToken }, singleUseAuthorization: true, signal, }` |

### setup

| 方法 / 路径模板 | 覆盖 | 依赖/副作用 | 调用方 / contract |
| --- | --- | --- | --- |
| `GET /api/setup` | 路由存在 `/api/setup` | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/setup/api.ts:24` `getSetupStatus(): Promise<SetupResponse>`；response `Promise<SetupResponse>`；config `{ // We want fresh status on every visit. params: { t: Date.now(), }, }` |
| `POST /api/setup` | 路由存在 `/api/setup` | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/setup/api.ts:36` `submitSetup(payload: Record<string, unknown>): Promise<SetupResponse>`；response `Promise<SetupResponse>`；body `payload` |

### shared

| 方法 / 路径模板 | 覆盖 | 依赖/副作用 | 调用方 / contract |
| --- | --- | --- | --- |
| `GET /api/notice` | 路由存在 `/api/notice` | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/lib/api.ts:88` `getNotice(): Promise<{ success: boolean message?: string data?: string }>`；response `Promise<{   success: boolean   message?: string   data?: string }>`；config `{ headers: { 'Cache-Control': null }, }` |
| `POST /api/user/2fa/backup_codes` | **未实现** | 账户安全凭据/会话；撤销、授权、MFA、proof绑定敏感 | `src/lib/api.ts:122` `regenerate2FABackupCodes(proofToken: string, signal?: AbortSignal): Promise<{ backup_codes: string[]; notification_warning?: boolean }>`；response `Promise<{ backup_codes: string[]; notification_warning?: boolean }>`；body `{}`；config `{ ...authRequestOptions, headers: { 'X-Security-Proof': proofToken }, acceptAuthRotation: true, singleUseAuthorization: true, signal, }` |
| `POST /api/user/2fa/disable` | **未实现** | 账户安全凭据/会话；撤销、授权、MFA、proof绑定敏感 | `src/lib/api.ts:103` `disable2FA(proofToken: string, signal?: AbortSignal): Promise<{ notification_warning?: boolean }>`；response `Promise<{ notification_warning?: boolean }>`；body `{}`；config `{ ...authRequestOptions, headers: { 'X-Security-Proof': proofToken }, acceptAuthRotation: true, singleUseAuthorization: true, signal, }` |
| `POST /api/user/auth/refresh` | 路由存在 `/api/user/auth/refresh` | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/lib/auth-session.ts:280` `requestRefresh(expectedSID?: string): Promise<AuthRefreshHTTPResponse>`；response `Promise<AuthRefreshHTTPResponse>`；body `undefined`；config `{ headers: expectedSID ? { 'X-Auth-Session': expectedSID } : undefined, }` |
| `PUT /api/user/self` | **未实现** | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/components/language-switcher.tsx:47` `<callback>(code: string)`；body `{ language: code }`<br>`src/features/profile/api.ts:54` `updateUserProfile(data: UpdateUserRequest): Promise<ApiResponse>`；response `Promise<ApiResponse>`；body `data`；config `{ acceptAuthRotation: Boolean(data.password), }`<br>`src/features/profile/api.ts:66` `changeAccountPassword(data: UpdateUserRequest, proofToken: string, signal: AbortSignal): Promise<AccountSecurityResult & { has_password: boolean }>`；response `Promise<AccountSecurityResult & { has_password: boolean }>`；body `data`；config `{ ...authRequestOptions, headers: { 'X-Security-Proof': proofToken }, acceptAuthRotation: true, singleUseAuthorization: true, signal, }`<br>`src/features/profile/api.ts:97` `updateUserLanguage(language: string): Promise<ApiResponse>`；response `Promise<ApiResponse>`；body `{ language }`<br>`src/features/profile/components/sidebar-modules-card.tsx:198` `handleSave()`；body `{ sidebar_modules: serialized, }` |

### subscriptions

| 方法 / 路径模板 | 覆盖 | 依赖/副作用 | 调用方 / contract |
| --- | --- | --- | --- |
| `GET /api/group` | 路由存在 `/api/group` | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/subscriptions/api.ts:237` `getGroups(): Promise<ApiResponse<string[]>>`；response `Promise<ApiResponse<string[]>>`<br>`src/features/users/api.ts:208` `getGroups(): Promise<ApiResponse<string[]>>`；response `Promise<ApiResponse<string[]>>` |
| `GET /api/option/waffo-pancake/subscription-product-options` | **未实现** | 设置/密钥去敏/权限分层；部分配置依赖外部商户或身份服务 | `src/features/subscriptions/api.ts:188` `listWaffoPancakeSubscriptionProductOptions(): Promise< ApiResponse<{ store_id: string products: { id: string; name: string; status: string }[] }> >`；response `Promise<   ApiResponse<{     store_id: string     products: { id: string; name: string; status: string }[]   }> >` |
| `POST /api/option/waffo-pancake/subscription-product` | **未实现** | 支付商/商户凭据；真实订单/支付产品/费用副作用 | `src/features/subscriptions/api.ts:173` `createWaffoPancakeSubscriptionProduct(data: { name: string amount: string }): Promise< ApiResponse<{ product_id: string; product_name: string; store_id: string }> >`；response `Promise<   ApiResponse<{ product_id: string; product_name: string; store_id: string }> >`；body `data` |
| `PATCH /api/subscription/admin/plans/{id}` | **未实现** | 用户额度/角色或订阅权益真实变更；权限/事务/审计 | `src/features/subscriptions/api.ts:63` `patchPlanStatus(id: number, enabled: boolean): Promise<ApiResponse>`；response `Promise<ApiResponse>`；body `{ enabled, }` |
| `PUT /api/subscription/admin/plans/{id}` | **未实现** | 用户额度/角色或订阅权益真实变更；权限/事务/审计 | `src/features/subscriptions/api.ts:55` `updatePlan(id: number, data: PlanPayload): Promise<ApiResponse<PlanRecord>>`；response `Promise<ApiResponse<PlanRecord>>`；body `data` |
| `POST /api/subscription/admin/plans/{planId}/subscriptions/reset` | **未实现** | 用户额度/角色或订阅权益真实变更；权限/事务/审计 | `src/features/subscriptions/api.ts:126` `resetPlanSubscriptions(planId: number, data: ResetPlanSubscriptionsRequest): Promise<ApiResponse<SubscriptionResetResult>>`；response `Promise<ApiResponse<SubscriptionResetResult>>`；body `data` |
| `GET /api/subscription/admin/plans` | **未实现** | 用户额度/角色或订阅权益真实变更；权限/事务/审计 | `src/features/subscriptions/api.ts:40` `getAdminPlans(): Promise<ApiResponse<PlanRecord[]>>`；response `Promise<ApiResponse<PlanRecord[]>>` |
| `POST /api/subscription/admin/plans` | **未实现** | 用户额度/角色或订阅权益真实变更；权限/事务/审计 | `src/features/subscriptions/api.ts:47` `createPlan(data: PlanPayload): Promise<ApiResponse<PlanRecord>>`；response `Promise<ApiResponse<PlanRecord>>`；body `data` |
| `POST /api/subscription/admin/user_subscriptions/{subId}/invalidate` | **未实现** | 用户额度/角色或订阅权益真实变更；权限/事务/审计 | `src/features/subscriptions/api.ts:96` `invalidateUserSubscription(subId: number): Promise<ApiResponse<{ message?: string }>>`；response `Promise<ApiResponse<{ message?: string }>>` |
| `DELETE /api/subscription/admin/user_subscriptions/{subId}` | **未实现** | 用户额度/角色或订阅权益真实变更；权限/事务/审计 | `src/features/subscriptions/api.ts:105` `deleteUserSubscription(subId: number): Promise<ApiResponse>`；response `Promise<ApiResponse>` |
| `POST /api/subscription/admin/users/{userId}/subscriptions/reset` | **未实现** | 用户额度/角色或订阅权益真实变更；权限/事务/审计 | `src/features/subscriptions/api.ts:115` `resetUserSubscriptionsByPlan(userId: number, data: ResetUserSubscriptionsRequest): Promise<ApiResponse<SubscriptionResetResult>>`；response `Promise<ApiResponse<SubscriptionResetResult>>`；body `data` |
| `GET /api/subscription/admin/users/{userId}/subscriptions` | **未实现** | 用户额度/角色或订阅权益真实变更；权限/事务/审计 | `src/features/subscriptions/api.ts:76` `getUserSubscriptions(userId: number): Promise<ApiResponse<UserSubscriptionRecord[]>>`；response `Promise<ApiResponse<UserSubscriptionRecord[]>>` |
| `POST /api/subscription/admin/users/{userId}/subscriptions` | **未实现** | 用户额度/角色或订阅权益真实变更；权限/事务/审计 | `src/features/subscriptions/api.ts:86` `createUserSubscription(userId: number, data: CreateUserSubscriptionRequest): Promise<ApiResponse<{ message?: string }>>`；response `Promise<ApiResponse<{ message?: string }>>`；body `data` |
| `POST /api/subscription/balance/pay` | **未实现** | 本地账务真实变更；幂等/事务/权限/防重放 | `src/features/subscriptions/api.ts:161` `paySubscriptionBalance(data: SubscriptionPayRequest): Promise<SubscriptionPayResponse>`；response `Promise<SubscriptionPayResponse>`；body `data` |
| `POST /api/subscription/creem/pay` | **未实现** | 支付商/商户凭据；真实订单/支付产品/费用副作用 | `src/features/subscriptions/api.ts:147` `paySubscriptionCreem(data: SubscriptionPayRequest): Promise<SubscriptionPayResponse>`；response `Promise<SubscriptionPayResponse>`；body `data` |
| `POST /api/subscription/epay/pay` | **未实现** | 支付商/商户凭据；真实订单/支付产品/费用副作用 | `src/features/subscriptions/api.ts:197` `paySubscriptionEpay(data: SubscriptionPayRequest & { payment_method: string }): Promise<SubscriptionPayResponse & { url?: string }>`；response `Promise<SubscriptionPayResponse & { url?: string }>`；body `data` |
| `GET /api/subscription/plans` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/subscriptions/api.ts:223` `getPublicPlans(): Promise<ApiResponse<PlanRecord[]>>`；response `Promise<ApiResponse<PlanRecord[]>>` |
| `PUT /api/subscription/self/preference` | **未实现** | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/subscriptions/api.ts:230` `updateBillingPreference(preference: string): Promise<ApiResponse<{ billing_preference?: string }>>`；response `Promise<ApiResponse<{ billing_preference?: string }>>`；body `{ billing_preference: preference, }` |
| `GET /api/subscription/self` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/subscriptions/api.ts:211` `getSelfSubscriptions(): Promise< ApiResponse<UserSubscriptionRecord[]> >`；response `Promise<   ApiResponse<UserSubscriptionRecord[]> >`<br>`src/features/subscriptions/api.ts:218` `getSelfSubscriptionFull(): Promise< ApiResponse<SelfSubscriptionData> >`；response `Promise<   ApiResponse<SelfSubscriptionData> >` |
| `POST /api/subscription/stripe/pay` | **未实现** | 支付商/商户凭据；真实订单/支付产品/费用副作用 | `src/features/subscriptions/api.ts:140` `paySubscriptionStripe(data: SubscriptionPayRequest): Promise<SubscriptionPayResponse>`；response `Promise<SubscriptionPayResponse>`；body `data` |
| `POST /api/subscription/waffo-pancake/pay` | **未实现** | 支付商/商户凭据；真实订单/支付产品/费用副作用 | `src/features/subscriptions/api.ts:154` `paySubscriptionWaffoPancake(data: SubscriptionPayRequest): Promise<SubscriptionPayResponse>`；response `Promise<SubscriptionPayResponse>`；body `data` |

### system-info

| 方法 / 路径模板 | 覆盖 | 依赖/副作用 | 调用方 / contract |
| --- | --- | --- | --- |
| `DELETE /api/system-info/instances/{nodeName}` | **未实现** | 本地删除/撤销副作用；归属与引用完整性 | `src/features/system-info/api.ts:53` `deleteStaleSystemInstance(nodeName: string)`；response `SystemInstanceDeleteResponse` |
| `GET /api/system-info/instances` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/system-info/api.ts:39` `listSystemInstances()`；response `SystemInstanceListResponse` |
| `DELETE /api/system-info/stale-instances` | **未实现** | 本地删除/撤销副作用；归属与引用完整性 | `src/features/system-info/api.ts:46` `deleteStaleSystemInstances()`；response `SystemInstanceDeleteResponse` |
| `GET /api/system-info/sync` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/system-info/api.ts:33` `getNodeSync(): Promise<NodeSync>`；response `NodeSyncResponse` |
| `DELETE /api/system-task/history` | **未实现** | 本地删除/撤销副作用；归属与引用完整性 | `src/features/system-info/api.ts:62` `deleteSystemTaskHistory(filters: Pick<SystemTaskFilters, 'type' \| 'status'>)`；response `SystemTaskHistoryDeleteResponse`；config `{ params: filters }` |

### system-settings

| 方法 / 路径模板 | 覆盖 | 依赖/副作用 | 调用方 / contract |
| --- | --- | --- | --- |
| `DELETE /api/custom-oauth-provider/{id}` | **未实现** | 本地删除/撤销副作用；归属与引用完整性 | `src/features/system-settings/auth/custom-oauth/api.ts:69` `deleteCustomOAuthProvider(id: number): Promise<ApiResponse>`；response `Promise<ApiResponse>` |
| `GET /api/custom-oauth-provider/{id}` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/system-settings/auth/custom-oauth/api.ts:47` `getCustomOAuthProvider(id: number): Promise<ApiResponse<CustomOAuthProvider>>`；response `Promise<ApiResponse<CustomOAuthProvider>>` |
| `PUT /api/custom-oauth-provider/{id}` | **未实现** | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/system-settings/auth/custom-oauth/api.ts:62` `updateCustomOAuthProvider(id: number, data: Partial<CustomOAuthProvider>): Promise<ApiResponse<CustomOAuthProvider>>`；response `Promise<ApiResponse<CustomOAuthProvider>>`；body `data` |
| `POST /api/custom-oauth-provider/discovery` | **未实现** | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/system-settings/auth/custom-oauth/api.ts:76` `discoverOIDCEndpoints(wellKnownUrl: string): Promise<DiscoveryResponse>`；response `Promise<DiscoveryResponse>`；body `{ well_known_url: wellKnownUrl, }` |
| `GET /api/custom-oauth-provider` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/system-settings/auth/custom-oauth/api.ts:40` `getCustomOAuthProviders(): Promise< ApiResponse<CustomOAuthProvider[]> >`；response `Promise<   ApiResponse<CustomOAuthProvider[]> >` |
| `POST /api/custom-oauth-provider` | **未实现** | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/system-settings/auth/custom-oauth/api.ts:54` `createCustomOAuthProvider(data: Omit<CustomOAuthProvider, 'id'>): Promise<ApiResponse<CustomOAuthProvider>>`；response `Promise<ApiResponse<CustomOAuthProvider>>`；body `data` |
| `GET /api/log/channel_affinity_usage_cache` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/system-settings/general/channel-affinity/api.ts:59` `getAffinityUsageCache(params: { rule_name: string using_group: string key_hint: string key_fp: string }): Promise<{ success: boolean; message?: string; data?: unknown }>`；response `Promise<{ success: boolean; message?: string; data?: unknown }>`；config `{ params, disableDuplicate: true, } as Record<string, unknown>` |
| `DELETE /api/option/channel_affinity_cache` | **未实现** | 持久化设置；安全/定价/支付/通知项必须实际生效，不能只保存或回显 | `src/features/system-settings/general/channel-affinity/api.ts:38` `clearAllCache(): Promise<{ success: boolean message?: string }>`；response `Promise<{   success: boolean   message?: string }>`；config `{ params: { all: true }, }`<br>`src/features/system-settings/general/channel-affinity/api.ts:47` `clearRuleCache(ruleName: string): Promise<{ success: boolean; message?: string }>`；response `Promise<{ success: boolean; message?: string }>`；config `{ params: { rule_name: ruleName }, }` |
| `GET /api/option/channel_affinity_cache` | **未实现** | 设置/密钥去敏/权限分层；部分配置依赖外部商户或身份服务 | `src/features/system-settings/general/channel-affinity/api.ts:28` `getCacheStats(): Promise<{ success: boolean message?: string data?: CacheStats }>`；response `Promise<{   success: boolean   message?: string   data?: CacheStats }>`；config `{ disableDuplicate: true, } as Record<string, unknown>` |
| `GET /api/option/model_pricing/issues` | **未实现** | 设置/密钥去敏/权限分层；部分配置依赖外部商户或身份服务 | `src/features/system-settings/models/pricing-issues.ts:57` `getModelPricingIssues(): Promise<ModelPricingIssue[]>`；response `Promise<ModelPricingIssue[]>` |
| `PUT /api/option/passkey/domains` | **未实现** | 账户安全凭据/会话；撤销、授权、MFA、proof绑定敏感 | `src/features/system-settings/api.ts:50` `updatePasskeyDomains(request: UpdatePasskeyDomainsRequest)`；response `UpdatePasskeyDomainsResponse`；body `request`；config `{ validateStatus: (status) => (status >= 200 && status < 300) \|\| status === 409, }` |
| `POST /api/option/payment_compliance` | **未实现** | 持久化设置；安全/定价/支付/通知项必须实际生效，不能只保存或回显 | `src/features/system-settings/api.ts:62` `confirmPaymentCompliance()`；response `ConfirmPaymentComplianceResponse`；body `{ confirmed: true }` |
| `GET /api/option/request_policy` | **未实现** | 设置/密钥去敏/权限分层；部分配置依赖外部商户或身份服务 | `src/features/system-settings/request-policies/api.ts:22` `getPolicyConfig()`；response `Response<PolicyConfig>` |
| `PATCH /api/option/request_policy` | **未实现** | 持久化设置；安全/定价/支付/通知项必须实际生效，不能只保存或回显 | `src/features/system-settings/request-policies/api.ts:28` `savePolicyConfig(options: Record<string, string>)`；response `Response<PolicyConfig>`；body `{ options }` |
| `POST /api/option/rest_model_ratio` | **未实现** | 持久化设置；安全/定价/支付/通知项必须实际生效，不能只保存或回显 | `src/features/system-settings/api.ts:108` `resetModelRatios()`；response `UpdateOptionResponse` |
| `GET /api/option/waffo-pancake/catalog` | **未实现** | 设置/密钥去敏/权限分层；部分配置依赖外部商户或身份服务 | `src/features/system-settings/integrations/waffo-pancake-api.ts:67` `listWaffoPancakeCatalog(merchantID: string, privateKey: string): Promise<CatalogResponse>`；response `CatalogResponse`；config `{ params: { merchant_id: merchantID, private_key: privateKey } }` |
| `POST /api/option/waffo-pancake/pair` | **未实现** | 持久化设置；安全/定价/支付/通知项必须实际生效，不能只保存或回显 | `src/features/system-settings/integrations/waffo-pancake-api.ts:79` `createWaffoPancakePair(params: { merchantID: string privateKey: string returnURL: string }): Promise<PairResponse>`；response `PairResponse`；body `{ merchant_id: params.merchantID, private_key: params.privateKey, return_url: params.returnURL, }` |
| `POST /api/option/waffo-pancake/save` | **未实现** | 持久化设置；安全/定价/支付/通知项必须实际生效，不能只保存或回显 | `src/features/system-settings/integrations/waffo-pancake-api.ts:94` `saveWaffoPancakeConfig(params: { merchantID: string privateKey: string returnURL: string storeID: string productID: string }): Promise<SaveResponse>`；response `SaveResponse`；body `{ merchant_id: params.merchantID, private_key: params.privateKey, return_url: params.returnURL, store_id: params.storeID, product_id: params.productID, }` |
| `GET /api/option` | **未实现** | 设置/密钥去敏/权限分层；部分配置依赖外部商户或身份服务 | `src/features/system-settings/api.ts:38` `getSystemOptions()`；response `SystemOptionsResponse`<br>`src/features/task-plugins/api.ts:193` `getTaskPluginEnabledOption()`；response `ApiResponse<Array<{ key: string; value: string }>>` |
| `PUT /api/option` | **未实现** | 持久化设置；安全/定价/支付/通知项必须实际生效，不能只保存或回显 | `src/features/system-settings/api.ts:43` `updateSystemOption(request: UpdateOptionRequest)`；response `UpdateOptionResponse`；body `request`<br>`src/features/task-plugins/api.ts:204` `setTaskPluginEnabledOption(enabled: boolean)`；response `ApiResponse<null>`；body `{ key: 'TaskPluginEnabled', value: String(enabled) }`；config `mutationConfig` |
| `DELETE /api/performance/disk_cache` | **未实现** | 本地删除/撤销副作用；归属与引用完整性 | `src/features/system-settings/maintenance/performance-section.tsx:259` `clearDiskCache()` |
| `POST /api/performance/gc` | **未实现** | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/system-settings/maintenance/performance-section.tsx:287` `forceGC()` |
| `DELETE /api/performance/logs` | **未实现** | 本地删除/撤销副作用；归属与引用完整性 | `src/features/system-settings/maintenance/server-log-files.tsx:111` `cleanupServerLogFiles()`；query `mode={serverLogCleanupMode}&value={serverLogCleanupValue}` |
| `GET /api/performance/logs` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/system-settings/maintenance/server-log-files.tsx:87` `<callback>()` |
| `POST /api/performance/reset_stats` | **未实现** | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/system-settings/maintenance/performance-section.tsx:273` `resetStats()` |
| `GET /api/performance/stats` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/system-settings/maintenance/performance-section.tsx:218` `<callback>()` |
| `GET /api/ratio_sync/channels` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/system-settings/api.ts:115` `getUpstreamChannels()`；response `UpstreamChannelsResponse` |
| `POST /api/ratio_sync/fetch` | **未实现** | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/system-settings/api.ts:122` `fetchUpstreamRatios(request: FetchUpstreamRatiosRequest)`；response `UpstreamRatiosResponse`；body `request` |
| `GET /api/system-task/{taskId}` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/system-settings/api.ts:91` `getSystemTask(taskId: string)`；response `SystemTaskResponse<LogCleanupTask>` |
| `GET /api/system-task/current` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/system-settings/api.ts:81` `getCurrentLogCleanupTask()`；response `SystemTaskResponse<LogCleanupTask \| null>`；config `{ params: { type: 'log_cleanup' }, }` |
| `GET /api/system-task/list` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/system-settings/api.ts:101` `listSystemTasks(limit = 20, filters: SystemTaskFilters = {})`；response `SystemTaskListResponse`；config `{ params: { limit, ...filters }, }` |
| `POST /api/system-task/log-cleanup` | **未实现** | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/system-settings/api.ts:70` `startLogCleanupTask(targetTimestamp: number)`；response `SystemTaskResponse<LogCleanupTask>`；body `null`；config `{ params: { target_timestamp: targetTimestamp }, }` |

### task-plugins

| 方法 / 路径模板 | 覆盖 | 依赖/副作用 | 调用方 / contract |
| --- | --- | --- | --- |
| `POST /api/plugin/task/{key}/activate` | **未实现** | 插件下载/版本与来源验证/执行隔离；安装、激活、删除敏感 | `src/features/task-plugins/api.ts:158` `activateTaskPlugin(key: string, version: string)`；response `ApiResponse<TaskPluginPricingNotice>`；body `{ version }`；config `mutationConfig` |
| `POST /api/plugin/task/{key}/dryrun` | **未实现** | 插件下载/版本与来源验证/执行隔离；安装、激活、删除敏感 | `src/features/task-plugins/api.ts:46` `dryRunTaskPlugin(key: string, request: TaskPluginDryRunRequest)`；response `ApiResponse<unknown>`；body `request`；config `mutationConfig` |
| `GET /api/plugin/task/{key}/icon` | **未实现** | 插件持久化/真实运行注册表；详情含配置 | `src/features/task-plugins/components/plugin-icon.tsx:44` `<callback>({ signal })`；response `Blob`；config `{ responseType: 'blob', signal, // React Query owns deduplication and cancellation for this key. The // HTTP client's shared promise can still belong to an aborted mount. disableDuplicate: true, skipErrorHandler: true, skipBusinessError: true, }`；query `version={version}`<br>`src/features/task-plugins/components/plugin-icon.tsx:44` `<callback>({ signal })`；response `Blob`；config `{ responseType: 'blob', signal, // React Query owns deduplication and cancellation for this key. The // HTTP client's shared promise can still belong to an aborted mount. disableDuplicate: true, skipErrorHandler: true, skipBusinessError: true, }` |
| `POST /api/plugin/task/{key}/status` | **未实现** | 插件下载/版本与来源验证/执行隔离；安装、激活、删除敏感 | `src/features/task-plugins/api.ts:171` `setTaskPluginStatus(key: string, enabled: boolean, options?: { cascade?: boolean; force?: boolean })`；response `ApiResponse<TaskPluginPricingNotice>`；body `{ enabled }`；config `{ ...mutationConfig, params: options }` |
| `DELETE /api/plugin/task/{key}/versions/{version}` | **未实现** | 插件下载/版本与来源验证/执行隔离；安装、激活、删除敏感 | `src/features/task-plugins/api.ts:184` `deleteTaskPluginVersion(key: string, version: string, force = false)`；response `ApiResponse<TaskPluginPricingNotice>`；config `{ ...mutationConfig, params: force ? { force: true } : undefined }` |
| `GET /api/plugin/task/{key}/versions` | **未实现** | 插件持久化/真实运行注册表；详情含配置 | `src/features/task-plugins/api.ts:89` `getTaskPluginVersions(key: string)`；response `ApiResponse<TaskPluginRecord[]>` |
| `GET /api/plugin/task/{key}` | **未实现** | 插件持久化/真实运行注册表；详情含配置 | `src/features/task-plugins/api.ts:81` `getTaskPlugin(key: string, version?: string)`；response `ApiResponse<TaskPluginDetail>`；config `{ params: version ? { version } : undefined }` |
| `GET /api/plugin/task/marketplace/sources` | **未实现** | 插件持久化/真实运行注册表；详情含配置 | `src/features/task-plugins/api.ts:142` `listMarketplaceSources()`；response `ApiResponse<MarketplaceSource[]>` |
| `PUT /api/plugin/task/marketplace/sources` | **未实现** | 插件下载/版本与来源验证/执行隔离；安装、激活、删除敏感 | `src/features/task-plugins/api.ts:149` `updateMarketplaceSources(sources: MarketplaceSource[])`；response `ApiResponse<MarketplaceSource[]>`；body `sources`；config `mutationConfig` |
| `GET /api/plugin/task` | **未实现** | 插件持久化/真实运行注册表；详情含配置 | `src/features/task-plugins/api.ts:76` `listTaskPlugins()`；response `ApiResponse<TaskPluginListItem[]>` |
| `POST /api/plugin/task` | **未实现** | 插件下载/版本与来源验证/执行隔离；安装、激活、删除敏感 | `src/features/task-plugins/api.ts:104` `uploadTaskPlugin(source: string, remark: string, icon?: string)`；response `ApiResponse<TaskPluginDetail>`；body `{ source, remark, icon: icon \|\| undefined }`；config `mutationConfig`<br>`src/features/task-plugins/api.ts:126` `installMarketplacePlugin(request: { source: string sourceSha256?: string remark: string icon?: string /** The marketplace source the plugin came from; the gateway checks its key rules. */ marketplaceIndexUrl: string })`；response `ApiResponse<TaskPluginDetail>`；body `{ source: request.source, sourceSha256: request.sourceSha256, enabled: true, remark: request.remark, icon: request.icon \|\| undefined, marketplaceIndexUrl: request.marketplaceIndexUrl, }`；config `mutationConfig` |
| `POST /api/request_plugin/dry_run` | **未实现** | 真实插件运行时；dry-run可能产生网络/插件副作用，不能伪造 | `src/features/task-plugins/api.ts:240` `dryRunRequestPlugins(request: RequestPluginDryRunRequest)`；response `ApiResponse<RequestPluginDryRunResult>`；body `request`；config `mutationConfig` |
| `GET /api/request_plugin/instances` | **未实现** | 真实插件运行时；dry-run可能产生网络/插件副作用，不能伪造 | `src/features/task-plugins/api.ts:221` `listRequestPluginInstances()`；response `ApiResponse<{ instances: RequestPluginInstance[] \| null }>` |
| `PUT /api/request_plugin/instances` | **未实现** | 真实插件运行时；dry-run可能产生网络/插件副作用，不能伪造 | `src/features/task-plugins/api.ts:231` `saveRequestPluginInstances(instances: RequestPluginInstance[])`；response `ApiResponse<{ instances: RequestPluginInstance[] \| null }>`；body `{ instances }`；config `mutationConfig` |

### usage-logs

| 方法 / 路径模板 | 覆盖 | 依赖/副作用 | 调用方 / contract |
| --- | --- | --- | --- |
| `GET /api/audit/self` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/usage-logs/audit/api.ts:61` `getAuditLogs(scope: 'all' \| 'self', params: AuditFilters): Promise<{ items: AuditLog[]; total: number }>`；response `ApiResponse<{ items: AuditLog[]; total: number }>`；config `{ params }` |
| `GET /api/audit` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/usage-logs/audit/api.ts:61` `getAuditLogs(scope: 'all' \| 'self', params: AuditFilters): Promise<{ items: AuditLog[]; total: number }>`；response `ApiResponse<{ items: AuditLog[]; total: number }>`；config `{ params }` |
| `GET /api/log/export` | **未实现** | 批量日志导出；归属限制、流式完成标记与数据隐私 | `src/features/usage-logs/api.ts:104` `exportLogs`；response `Promise<number>`；config `NDJSON lines: UsageLog records, final {success:true,data:{count}}; authenticated fetch`；query `{GetLogsParams}` |
| `GET /api/log/self/export` | **未实现** | 批量日志导出；归属限制、流式完成标记与数据隐私 | `src/features/usage-logs/api.ts:104` `exportLogs`；response `Promise<number>`；config `NDJSON lines: UsageLog records, final {success:true,data:{count}}; authenticated fetch`；query `{GetLogsParams}` |
| `GET /api/log/self/stat` | 路由存在 `/api/log/self/stat` | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/usage-logs/api.ts:61` `getUserLogStats`；response `GetLogStatsResponse`；config `fetchLogStats wrapper: filters`；query `{GetLogStatsParams}` |
| `GET /api/log/self` | 路由存在 `/api/log/self` | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/usage-logs/api.ts:45` `getUserLogs`；response `GetLogsResponse`；config `fetchLogs wrapper: p/page_size + filters; isAdmin selects /self`；query `{GetLogsParams\|GetMidjourneyLogsParams\|GetTaskLogsParams}` |
| `GET /api/log/stat` | 路由存在 `/api/log/stat` | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/usage-logs/api.ts:61` `getLogStats`；response `GetLogStatsResponse`；config `fetchLogStats wrapper: filters`；query `{GetLogStatsParams}` |
| `GET /api/log` | 路由存在 `/api/log` | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/usage-logs/api.ts:45` `getAllLogs`；response `GetLogsResponse`；config `fetchLogs wrapper: p/page_size + filters; isAdmin selects /self`；query `{GetLogsParams\|GetMidjourneyLogsParams\|GetTaskLogsParams}` |
| `GET /api/mj/self` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/usage-logs/api.ts:45` `getUserMidjourneyLogs`；response `GetLogsResponse`；config `fetchLogs wrapper: p/page_size + filters; isAdmin selects /self`；query `{GetLogsParams\|GetMidjourneyLogsParams\|GetTaskLogsParams}` |
| `GET /api/mj` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/usage-logs/api.ts:45` `getAllMidjourneyLogs`；response `GetLogsResponse`；config `fetchLogs wrapper: p/page_size + filters; isAdmin selects /self`；query `{GetLogsParams\|GetMidjourneyLogsParams\|GetTaskLogsParams}` |
| `GET /api/task/{taskId}/artifacts` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/usage-logs/api.ts:178` `getTaskArtifacts(taskId: string)`；response `TaskArtifactsResponse`；config `taskArtifactRequestConfig` |
| `GET /api/task/self` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/usage-logs/api.ts:45` `getUserTaskLogs`；response `GetLogsResponse`；config `fetchLogs wrapper: p/page_size + filters; isAdmin selects /self`；query `{GetLogsParams\|GetMidjourneyLogsParams\|GetTaskLogsParams}` |
| `GET /api/task` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/usage-logs/api.ts:45` `getAllTaskLogs`；response `GetLogsResponse`；config `fetchLogs wrapper: p/page_size + filters; isAdmin selects /self`；query `{GetLogsParams\|GetMidjourneyLogsParams\|GetTaskLogsParams}` |
| `GET /api/user/{userId}` | 路由存在 `/api/user/{id}` | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/usage-logs/api.ts:148` `getUserInfo(userId: number): Promise<{ success: boolean; message?: string; data?: UserInfo }>`；response `Promise<{ success: boolean; message?: string; data?: UserInfo }>`<br>`src/features/users/api.ts:102` `getUser(id: number): Promise<ApiResponse<User>>`；response `Promise<ApiResponse<User>>` |

### users

| 方法 / 路径模板 | 覆盖 | 依赖/副作用 | 调用方 / contract |
| --- | --- | --- | --- |
| `GET /api/authz/catalog` | 路由存在 `/api/authz/catalog` | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/users/api.ts:217` `getPermissionCatalog(): Promise<PermissionCatalog>`；response `Promise<PermissionCatalog>` |
| `DELETE /api/user/{id}/2fa` | **未实现** | 账户安全凭据/会话；撤销、授权、MFA、proof绑定敏感 | `src/features/users/api.ts:197` `resetUserTwoFA(id: number, proofToken: string): Promise<ApiResponse>`；response `Promise<ApiResponse>`；config `securityProofConfig(proofToken)` |
| `DELETE /api/user/{id}/reset_passkey` | **未实现** | 账户安全凭据/会话；撤销、授权、MFA、proof绑定敏感 | `src/features/users/api.ts:182` `resetUserPasskey(id: number, proofToken: string): Promise<ApiResponse>`；response `Promise<ApiResponse>`；config `securityProofConfig(proofToken)` |
| `DELETE /api/user/{id}` | 路由存在 `/api/user/{id}` | 本地删除/撤销副作用；归属与引用完整性 | `src/features/users/api.ts:141` `deleteUser(id: number, proofToken: string): Promise<ApiResponse>`；response `Promise<ApiResponse>`；config `securityProofConfig(proofToken)` |
| `DELETE /api/user/{userId}/bindings/{bindingType}` | **未实现** | 本地删除/撤销副作用；归属与引用完整性 | `src/features/users/api.ts:248` `adminClearUserBinding(userId: number, bindingType: string, proofToken: string): Promise<ApiResponse>`；response `Promise<ApiResponse>`；config `securityProofConfig(proofToken)` |
| `DELETE /api/user/{userId}/oauth/bindings/{providerId}` | **未实现** | OAuth/邮件/Telegram等身份依赖；令牌/绑定/权限敏感 | `src/features/users/api.ts:264` `adminUnbindCustomOAuth(userId: number, providerId: number, proofToken: string): Promise<ApiResponse>`；response `Promise<ApiResponse>`；config `securityProofConfig(proofToken)` |
| `GET /api/user/{userId}/oauth/bindings` | **未实现** | OAuth/邮件/Telegram等身份依赖；令牌/绑定/权限敏感 | `src/features/users/api.ts:235` `getUserOAuthBindings(userId: number): Promise<ApiResponse<CustomOAuthBinding[]>>`；response `Promise<ApiResponse<CustomOAuthBinding[]>>` |
| `POST /api/user/manage` | 路由存在 `/api/user/manage` | 用户额度/角色或订阅权益真实变更；权限/事务/审计 | `src/features/users/api.ts:157` `manageUser(id: number, action: ManageUserAction, proofToken: string): Promise<ApiResponse<Partial<User>>>`；response `Promise<ApiResponse<Partial<User>>>`；body `{ id, action }`；config `securityProofConfig(proofToken)`<br>`src/features/users/api.ts:171` `adjustUserQuota(payload: ManageUserQuotaPayload): Promise<ApiResponse<Partial<User>>>`；response `Promise<ApiResponse<Partial<User>>>`；body `payload` |
| `GET /api/user/search` | 路由存在 `/api/user/search` | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/users/api.ts:94` `searchUsers(params: SearchUsersParams): Promise<GetUsersResponse>`；response `Promise<GetUsersResponse>`；query `{queryParams.toString()}` |
| `GET /api/user` | 路由存在 `/api/user` | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/users/api.ts:58` `getUsers(params: GetUsersParams = {}): Promise<GetUsersResponse>`；response `Promise<GetUsersResponse>`；config `{ params: { p, page_size, sort_by, sort_order, }, }` |
| `POST /api/user` | 路由存在 `/api/user` | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/users/api.ts:114` `createUser(data: UserFormData, proofToken?: string): Promise<ApiResponse<User>>`；response `Promise<ApiResponse<User>>`；body `data`；config `securityProofConfig(proofToken)` |
| `PUT /api/user` | 路由存在 `/api/user` | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/users/api.ts:130` `updateUser(data: UserFormData & { id: number }, proofToken?: string): Promise<ApiResponse<Partial<User>>>`；response `Promise<ApiResponse<Partial<User>>>`；body `data`；config `securityProofConfig(proofToken)` |

### wallet

| 方法 / 路径模板 | 覆盖 | 依赖/副作用 | 调用方 / contract |
| --- | --- | --- | --- |
| `POST /api/user/aff_transfer` | **未实现** | 本地账务真实变更；幂等/事务/权限/防重放 | `src/features/wallet/api.ts:198` `transferAffiliateQuota(request: AffiliateTransferRequest): Promise<AffiliateTransferResponse>`；response `Promise<AffiliateTransferResponse>`；body `request` |
| `GET /api/user/aff` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/wallet/api.ts:188` `getAffiliateCode(): Promise<AffiliateCodeResponse>`；response `Promise<AffiliateCodeResponse>` |
| `POST /api/user/amount` | **未实现** | 本地业务写入/授权检查；部分字段能力仍受后端支持范围限制 | `src/features/wallet/api.ts:79` `calculateAmount(request: AmountRequest): Promise<AmountResponse>`；response `Promise<AmountResponse>`；body `request`；config `{ skipBusinessError: true, } as Record<string, unknown>` |
| `POST /api/user/creem/pay` | **未实现** | 支付商/商户凭据；真实订单/支付产品/费用副作用 | `src/features/wallet/api.ts:142` `requestCreemPayment(request: CreemPaymentRequest): Promise<CreemPaymentResponse>`；response `Promise<CreemPaymentResponse>`；body `request`；config `{ skipBusinessError: true, } as Record<string, unknown>` |
| `POST /api/user/pay` | **未实现** | 支付商/商户凭据；真实订单/支付产品/费用副作用 | `src/features/wallet/api.ts:115` `requestPayment(request: PaymentRequest): Promise<PaymentResponse>`；response `Promise<PaymentResponse>`；body `request`；config `{ skipBusinessError: true, } as Record<string, unknown>` |
| `POST /api/user/stripe/amount` | **未实现** | 支付配置/金额口径；不得将估价当成扣款成功 | `src/features/wallet/api.ts:91` `calculateStripeAmount(request: AmountRequest): Promise<AmountResponse>`；response `Promise<AmountResponse>`；body `request`；config `{ skipBusinessError: true, } as Record<string, unknown>` |
| `POST /api/user/stripe/pay` | **未实现** | 支付商/商户凭据；真实订单/支付产品/费用副作用 | `src/features/wallet/api.ts:130` `requestStripePayment(request: PaymentRequest): Promise<StripePaymentResponse>`；response `Promise<StripePaymentResponse>`；body `request`；config `{ skipBusinessError: true, } as Record<string, unknown>` |
| `POST /api/user/topup/complete` | **未实现** | 本地账务真实变更；幂等/事务/权限/防重放 | `src/features/wallet/api.ts:246` `completeOrder(request: CompleteOrderRequest): Promise<ApiResponse>`；response `Promise<ApiResponse>`；body `request` |
| `GET /api/user/topup/info` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/wallet/api.ts:59` `getTopupInfo(): Promise<TopupInfoResponse>`；response `Promise<TopupInfoResponse>` |
| `GET /api/user/topup/self` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/wallet/api.ts:217` `getUserBillingHistory(page: number, pageSize: number, keyword?: string): Promise<ApiResponse<BillingHistoryResponse>>`；response `Promise<ApiResponse<BillingHistoryResponse>>`；query `{params.toString()}` |
| `GET /api/user/topup` | **未实现** | 本地真实数据查询；需身份/归属/分页约束（公开入口除外） | `src/features/wallet/api.ts:236` `getAllBillingHistory(page: number, pageSize: number, keyword?: string): Promise<ApiResponse<BillingHistoryResponse>>`；response `Promise<ApiResponse<BillingHistoryResponse>>`；query `{params.toString()}` |
| `POST /api/user/topup` | **未实现** | 本地账务真实变更；幂等/事务/权限/防重放 | `src/features/wallet/api.ts:69` `redeemTopupCode(request: RedemptionRequest): Promise<RedemptionResponse>`；response `Promise<RedemptionResponse>`；body `request` |
| `POST /api/user/waffo-pancake/amount` | **未实现** | 支付配置/金额口径；不得将估价当成扣款成功 | `src/features/wallet/api.ts:166` `calculateWaffoPancakeAmount(request: AmountRequest): Promise<AmountResponse>`；response `Promise<AmountResponse>`；body `request`；config `{ skipBusinessError: true, } as Record<string, unknown>` |
| `POST /api/user/waffo-pancake/pay` | **未实现** | 支付商/商户凭据；真实订单/支付产品/费用副作用 | `src/features/wallet/api.ts:178` `requestWaffoPancakePayment(request: WaffoPancakePaymentRequest): Promise<WaffoPancakePaymentResponse>`；response `Promise<WaffoPancakePaymentResponse>`；body `request`；config `{ skipBusinessError: true, } as Record<string, unknown>` |
| `POST /api/user/waffo/amount` | **未实现** | 支付配置/金额口径；不得将估价当成扣款成功 | `src/features/wallet/api.ts:103` `calculateWaffoAmount(request: AmountRequest): Promise<AmountResponse>`；response `Promise<AmountResponse>`；body `request`；config `{ skipBusinessError: true, } as Record<string, unknown>` |
| `POST /api/user/waffo/pay` | **未实现** | 支付商/商户凭据；真实订单/支付产品/费用副作用 | `src/features/wallet/api.ts:154` `requestWaffoPayment(request: WaffoPaymentRequest): Promise<WaffoPaymentResponse>`；response `Promise<WaffoPaymentResponse>`；body `request`；config `{ skipBusinessError: true, } as Record<string, unknown>` |

## 未完全解析的动态调用（必须人工追踪）

| 方法/表达式 | 位置/函数 | 配置 |
| --- | --- | --- |
| `GET {url}`；raw `url` | `src/components/ai-elements/prompt-input.tsx:690` `convertBlobUrlToDataUrl(url: string): Promise<string>` | `` |
| `HEAD {url}`；raw `url` | `src/features/dashboard/lib/api-info.ts:40` `testUrlLatency(url: string): Promise<PingStatus>` | `{ method: 'HEAD', mode: 'no-cors', cache: 'no-cache', }` |
| `GET {input}`；raw `input` | `src/features/task-plugins/lib/plugin-site.ts:48` `fetchFromPluginSite(input: RequestInfo \| URL, init?: RequestInit): Promise<Response>` | `init` |
| `GET {input}`；raw `input` | `src/features/task-plugins/lib/plugin-site.ts:54` `fetchFromPluginSite(input: RequestInfo \| URL, init?: RequestInit): Promise<Response>` | `init` |
| `GET {input}`；raw `input` | `src/features/task-plugins/lib/plugin-site.ts:56` `fetchFromPluginSite(input: RequestInfo \| URL, init?: RequestInit): Promise<Response>` | `init` |

上述 5 个动态调用已人工归类：blob URL 转 data URL 是浏览器本地资源；Dashboard HEAD ping 是用户配置 URL；三条 `fetchFromPluginSite(input,init)` 是动态外部插件下载封装。日志内部动态封装已展开并计入主矩阵，其他 auth runtime.request 是对已登记真实调用的重试/会话封装。未将这些动态 URL 误计为 Nest 缺失接口。

## 直接外部 HTTP 调用

这些请求不应错误登记为 Nest 缺失路由；外部网络、供应商凭据、下载与市场服务需单独处理。

| 方法/URL | 位置/函数 | 请求 |
| --- | --- | --- |
| `GET https://api.github.com/repos/QuantumNous/new-api/releases?per_page=100` | `src/features/system-update/api.ts:44` `fetchLatestSystemRelease(signal: AbortSignal): Promise<SystemRelease \| null>` | `{ credentials: 'omit', headers: { Accept: 'application/vnd.github+json' }, signal: controller.signal, }` |
| `GET https://www.newapi.pro{url.pathname}{url.search}` | `src/features/task-plugins/lib/plugin-site.ts:57` `fetchFromPluginSite(input: RequestInfo \| URL, init?: RequestInit): Promise<Response>` | `init` |

## 字符串/路径常量补漏索引

下列生产代码中的 HTTP 路径字面量未恰好位于一个已计入调用表达式的起始行，包含跨行调用、常量、帮助文案与 URL builder；不能直接累计成新接口。用于人工确认 AST 没有漏掉封装或下载链接。

- `src/features/auth/api.ts:70` ``/api/user/login?turnstile=${turnstile}``
- `src/features/auth/api.ts:182` `'/api/oauth/state'`
- `src/features/auth/api.ts:276` `'/api/oauth/email/bind'`
- `src/features/auth/lib/password-encryption.ts:68` `'/api/user/login/encryption-key'`
- `src/features/auth/passkey/api.ts:57` `'/api/user/passkey/register/finish'`
- `src/features/auth/passkey/api.ts:89` `'/api/user/passkey/login/begin'`
- `src/features/auth/passkey/api.ts:102` `'/api/user/passkey/login/finish'`
- `src/features/auth/passkey/api.ts:116` `'/api/user/passkey/verify/begin'`
- `src/features/auth/passkey/api.ts:134` `'/api/user/passkey/verify/finish'`
- `src/features/auth/secure-verification/api.ts:153` `'/api/user/login/verify'`
- `src/features/auth/secure-verification/api.ts:167` `'/api/user/login/passkey/begin'`
- `src/features/auth/secure-verification/api.ts:180` `'/api/user/login/passkey/finish'`
- `src/features/auth/secure-verification/api.ts:219` `'/api/verify'`
- `src/features/auth/secure-verification/api.ts:231` `'/api/verify'`
- `src/features/auth/secure-verification/api.ts:248` `'/api/verify'`
- `src/features/channels/api.ts:66` `'/api/channel/priority/order'`
- `src/features/channels/api.ts:76` `'/api/channel/priority/reorder'`
- `src/features/channels/api.ts:88` ``/api/channel/${channelId}/${provider}/status``
- `src/features/channels/api.ts:159` `'/api/task_plugin_options'`
- `src/features/channels/api.ts:229` `'/api/channel/ops'`
- `src/features/channels/api.ts:243` `'/api/channel/default_base_urls'`
- `src/features/channels/api.ts:266` `'/api/channel/'`
- `src/features/channels/api.ts:281` ``/api/channel/${id}/status``
- `src/features/channels/api.ts:296` `'/api/channel/status/batch'`
- `src/features/channels/api.ts:330` `'/api/channel/batch/tag'`
- `src/features/channels/api.ts:349` ``/api/channel/test/${id}``
- `src/features/channels/api.ts:362` ``/api/channel/update_balance/${id}``
- `src/features/channels/api.ts:375` ``/api/channel/fetch_models/${id}``
- `src/features/channels/api.ts:389` ``/api/channel/copy/${id}``
- `src/features/channels/api.ts:405` `'/api/channel/fix'`
- `src/features/channels/api.ts:433` ``/api/channel/${id}/key``
- `src/features/channels/api.ts:451` ``/api/channel/${channelId}/codex/refresh``
- `src/features/channels/api.ts:462` ``/api/channel/${channelId}/codex/usage``
- `src/features/channels/api.ts:472` ``/api/channel/${channelId}/codex/usage/reset-credits``
- `src/features/channels/api.ts:482` ``/api/channel/${channelId}/codex/usage/reset``
- `src/features/channels/api.ts:506` ``/api/channel/${channelId}/plugin_login``
- `src/features/channels/api.ts:522` ``/api/channel/${channelId}/plugin_login/continue``
- `src/features/channels/api.ts:538` `'/api/channel/plugin_login/callback'`
- `src/features/channels/api.ts:551` ``/api/channel/${channelId}/plugin_credentials``
- `src/features/channels/api.ts:566` `'/api/channel/multi_key/manage'`
- `src/features/channels/api.ts:680` `'/api/channel/tag/enabled'`
- `src/features/channels/api.ts:694` `'/api/channel/tag/disabled'`
- `src/features/channels/api.ts:739` `'/api/channel/fetch_models'`
- `src/features/channels/api.ts:754` `'/api/channel/ollama/delete'`
- `src/features/channels/api.ts:782` `'/api/channel/update_balance'`
- `src/features/channels/api.ts:806` ``/api/channel/update_balance/task/${encodeURIComponent(taskId)}``
- `src/features/channels/components/dialogs/advanced-custom-editor-dialog.tsx:425` `'/v1/chat/completions'`
- `src/features/channels/components/dialogs/advanced-custom-editor-dialog.tsx:465` `'/v1/chat/completions'`
- `src/features/channels/components/dialogs/advanced-custom-editor-dialog.tsx:1059` `'/v1/models'`
- `src/features/channels/components/dialogs/advanced-custom-editor-dialog.tsx:1147` `'/v1/chat/completions'`
- `src/features/channels/components/dialogs/channel-test-dialog.tsx:189` `'/v1/chat/completions'`
- `src/features/channels/components/dialogs/channel-test-dialog.tsx:194` `'/v1/responses'`
- `src/features/channels/components/dialogs/channel-test-dialog.tsx:199` `'/v1/responses/compact'`
- `src/features/channels/components/dialogs/channel-test-dialog.tsx:204` `'/v1/messages'`
- `src/features/channels/components/dialogs/channel-test-dialog.tsx:209` `'/v1beta/models/{model}:generateContent'`
- `src/features/channels/components/dialogs/channel-test-dialog.tsx:214` `'/v1/rerank'`
- `src/features/channels/components/dialogs/channel-test-dialog.tsx:219` `'/v1/images/generations'`
- `src/features/channels/components/dialogs/channel-test-dialog.tsx:224` `'/v1/embeddings'`
- `src/features/channels/components/dialogs/inference-status-dialog.tsx:473` `'/v1/models'`
- `src/features/channels/components/drawers/channel-mutate-drawer.tsx:1230` `'/v1'`
- `src/features/channels/hooks/use-channel-upstream-updates.ts:150` `'/api/channel/upstream_updates/apply'`
- `src/features/channels/hooks/use-channel-upstream-updates.ts:200` `'/api/channel/upstream_updates/apply_all'`
- `src/features/channels/hooks/use-channel-upstream-updates.ts:249` `'/api/channel/upstream_updates/detect'`
- `src/features/channels/hooks/use-channel-upstream-updates.ts:279` `'/api/channel/upstream_updates/detect_all'`
- `src/features/channels/lib/advanced-custom.ts:28` `'/v1/models'`
- `src/features/channels/lib/advanced-custom.ts:31` `'/v1/dashboard/billing/credit_grants'`
- `src/features/channels/lib/advanced-custom.ts:117` `'/v1/chat/completions'`
- `src/features/channels/lib/advanced-custom.ts:121` `'/v1/responses'`
- `src/features/channels/lib/advanced-custom.ts:125` `'/v1/responses/compact'`
- `src/features/channels/lib/advanced-custom.ts:129` `'/v1/alpha/search'`
- `src/features/channels/lib/advanced-custom.ts:133` `'/v1/embeddings'`
- `src/features/channels/lib/advanced-custom.ts:137` `'/v1/images/generations'`
- `src/features/channels/lib/advanced-custom.ts:141` `'/v1/images/edits'`
- `src/features/channels/lib/advanced-custom.ts:145` `'/v1/completions'`
- `src/features/channels/lib/advanced-custom.ts:149` `'/v1/audio/speech'`
- `src/features/channels/lib/advanced-custom.ts:153` `'/v1/audio/transcriptions'`
- `src/features/channels/lib/advanced-custom.ts:157` `'/v1/audio/translations'`
- `src/features/channels/lib/advanced-custom.ts:161` `'/v1/rerank'`
- `src/features/channels/lib/advanced-custom.ts:165` `'/v1/realtime'`
- `src/features/channels/lib/advanced-custom.ts:169` `'/v1/messages'`
- `src/features/channels/lib/advanced-custom.ts:173` `'/v1beta/models/{model}:generateContent'`
- `src/features/channels/lib/advanced-custom.ts:177` `'/v1beta/models/{model}:embedContent'`
- `src/features/channels/lib/advanced-custom.ts:181` `'/v1beta/models/{model}:batchEmbedContents'`
- `src/features/channels/lib/advanced-custom.ts:185` `'/v1/tools/search'`
- `src/features/channels/lib/advanced-custom.ts:189` `'/v1/tools/fetch'`
- `src/features/channels/lib/advanced-custom.ts:195` `'/v1/chat/completions'`
- `src/features/channels/lib/advanced-custom.ts:220` `'/v1/chat/completions'`
- `src/features/channels/lib/advanced-custom.ts:221` `'/v1/responses'`
- `src/features/channels/lib/advanced-custom.ts:222` `'/v1/messages'`
- `src/features/channels/lib/advanced-custom.ts:223` `'/v1beta/models/{model}:generateContent'`
- `src/features/channels/lib/advanced-custom.ts:245` `'/v1/chat/completions'`
- `src/features/channels/lib/advanced-custom.ts:246` `'/v1/completions'`
- `src/features/channels/lib/advanced-custom.ts:247` `'/v1/responses'`
- `src/features/channels/lib/advanced-custom.ts:248` `'/v1/responses/compact'`
- `src/features/channels/lib/advanced-custom.ts:249` `'/v1/embeddings'`
- `src/features/channels/lib/advanced-custom.ts:250` `'/v1/images/generations'`
- `src/features/channels/lib/advanced-custom.ts:251` `'/v1/images/edits'`
- `src/features/channels/lib/advanced-custom.ts:252` `'/v1/audio/speech'`
- `src/features/channels/lib/advanced-custom.ts:253` `'/v1/audio/transcriptions'`
- `src/features/channels/lib/advanced-custom.ts:254` `'/v1/audio/translations'`
- `src/features/channels/lib/advanced-custom.ts:255` `'/v1/realtime'`
- `src/features/channels/lib/advanced-custom.ts:267` `'/v1/messages'`
- `src/features/channels/lib/advanced-custom.ts:268` `'/v1/messages'`
- `src/features/channels/lib/advanced-custom.ts:277` `'/v1beta/models/{model}:generateContent'`
- `src/features/channels/lib/advanced-custom.ts:278` `'/v1beta/models/{model}:embedContent'`
- `src/features/channels/lib/advanced-custom.ts:279` `'/v1beta/models/{model}:batchEmbedContents'`
- `src/features/channels/lib/advanced-custom.ts:289` `'/v1/alpha/search'`
- `src/features/channels/lib/advanced-custom.ts:289` `'/v1/rerank'`
- `src/features/channels/lib/advanced-custom.ts:531` `'/v1/chat/completions'`
- `src/features/channels/lib/advanced-custom.ts:956` `'/v1/alpha/search'`
- `src/features/channels/lib/advanced-custom.ts:961` `'/v1/messages'`
- `src/features/channels/lib/advanced-custom.ts:968` `'/v1/chat/completions'`
- `src/features/channels/lib/advanced-custom.ts:975` `'/v1/responses'`
- `src/features/dashboard/api.ts:46` `'/api/data'`
- `src/features/dashboard/api.ts:46` `'/api/data/self'`
- `src/features/dashboard/api.ts:63` `'/api/data/users'`
- `src/features/dashboard/api.ts:78` `'/api/data/flow'`
- `src/features/dashboard/api.ts:78` `'/api/data/flow/self'`
- `src/features/dashboard/api.ts:90` `'/api/uptime/status'`
- `src/features/dashboard/components/overview/overview-dashboard.tsx:154` `'/v1/chat/completions'`
- `src/features/dashboard/components/overview/overview-dashboard.tsx:157` `'/v1'`
- `src/features/home/components/hero-terminal-demo.tsx:78` `'/v1/chat/completions'`
- `src/features/home/components/hero-terminal-demo.tsx:101` `'/v1/responses'`
- `src/features/home/components/hero-terminal-demo.tsx:119` `'/v1/messages'`
- `src/features/home/components/hero-terminal-demo.tsx:143` `'/v1beta/models/{model}:generateContent'`
- `src/features/models/api.ts:226` ``/api/models/sync_upstream/preview?${queryString}``
- `src/features/models/api.ts:227` `'/api/models/sync_upstream/preview'`
- `src/features/models/api.ts:327` `'/api/deployments/settings/test-connection'`
- `src/features/models/api.ts:351` `'/api/deployments/settings/test-connection'`
- `src/features/models/api.ts:427` ``/api/deployments/${deploymentId}/containers/${encodeURIComponent(containerId)}``
- `src/features/models/constants.ts:189` `'/v1/chat/completions'`
- `src/features/models/constants.ts:190` `'/v1/responses'`
- `src/features/models/constants.ts:191` `'/v1/messages'`
- `src/features/models/constants.ts:192` `'/v1beta/models/{model}:generateContent'`
- `src/features/models/constants.ts:194` `'/v1/images/generations'`
- `src/features/models/constants.ts:195` `'/v1/embeddings'`
- `src/features/performance-metrics/api.ts:27` `'/api/data/perf-metrics/summary'`
- `src/features/playground/constants.ts:37` `'/pg/chat/completions'`
- `src/features/playground/constants.ts:38` `'/api/user/models'`
- `src/features/playground/constants.ts:39` `'/api/user/self/groups'`
- `src/features/profile/api.ts:148` `'/api/oauth/email/bind/start'`
- `src/features/profile/api.ts:166` `'/api/oauth/email/bind/resend'`
- `src/features/profile/api.ts:185` `'/api/oauth/email/bind'`
- `src/features/profile/api.ts:206` `'/api/oauth/wechat/bind'`
- `src/features/profile/api.ts:303` ``/api/user/checkin?turnstile=${encodeURIComponent(turnstileToken)}``
- `src/features/profile/api.ts:304` `'/api/user/checkin'`
- `src/features/security/api.ts:209` `'/api/user/2fa/enable'`
- `src/features/subscriptions/api.ts:77` ``/api/subscription/admin/users/${userId}/subscriptions``
- `src/features/subscriptions/api.ts:87` ``/api/subscription/admin/users/${userId}/subscriptions``
- `src/features/subscriptions/api.ts:97` ``/api/subscription/admin/user_subscriptions/${subId}/invalidate``
- `src/features/subscriptions/api.ts:106` ``/api/subscription/admin/user_subscriptions/${subId}``
- `src/features/subscriptions/api.ts:116` ``/api/subscription/admin/users/${userId}/subscriptions/reset``
- `src/features/subscriptions/api.ts:127` ``/api/subscription/admin/plans/${planId}/subscriptions/reset``
- `src/features/subscriptions/api.ts:174` `'/api/option/waffo-pancake/subscription-product'`
- `src/features/subscriptions/api.ts:189` `'/api/option/waffo-pancake/subscription-product-options'`
- `src/features/system-info/api.ts:40` `'/api/system-info/instances'`
- `src/features/system-info/api.ts:47` `'/api/system-info/stale-instances'`
- `src/features/system-info/api.ts:54` ``/api/system-info/instances/${encodeURIComponent(nodeName)}``
- `src/features/system-info/api.ts:63` `'/api/system-task/history'`
- `src/features/system-settings/api.ts:51` `'/api/option/passkey/domains'`
- `src/features/system-settings/api.ts:63` `'/api/option/payment_compliance'`
- `src/features/system-settings/api.ts:71` `'/api/system-task/log-cleanup'`
- `src/features/system-settings/api.ts:82` `'/api/system-task/current'`
- `src/features/system-settings/api.ts:92` ``/api/system-task/${taskId}``
- `src/features/system-settings/api.ts:109` `'/api/option/rest_model_ratio'`
- `src/features/system-settings/api.ts:116` `'/api/ratio_sync/channels'`
- `src/features/system-settings/api.ts:123` `'/api/ratio_sync/fetch'`
- `src/features/system-settings/auth/custom-oauth/types.ts:126` `'/api/v3/user'`
- `src/features/system-settings/auth/custom-oauth/types.ts:140` `'/api/v4/user'`
- `src/features/system-settings/auth/custom-oauth/types.ts:154` `'/api/v1/user'`
- `src/features/system-settings/general/channel-affinity/constants.ts:92` `'/v1/responses'`
- `src/features/system-settings/general/channel-affinity/constants.ts:105` `'/v1/messages'`
- `src/features/system-settings/general/channel-affinity/rule-editor-dialog.tsx:309` `'/v1/chat/completions'`
- `src/features/system-settings/integrations/waffo-pancake-api.ts:68` `'/api/option/waffo-pancake/catalog'`
- `src/features/system-settings/maintenance/server-log-files.tsx:112` ``/api/performance/logs?mode=${serverLogCleanupMode}&value=${serverLogCleanupValue}``
- `src/features/system-settings/models/constants.ts:19` `'/api/pricing'`
- `src/features/system-settings/models/constants.ts:51` `'/api/pricing'`
- `src/features/system-settings/models/constants.ts:52` `'/api/ratio_config'`
- `src/features/system-settings/request-policies/api.ts:23` `'/api/option/request_policy'`
- `src/features/system-settings/request-policies/api.ts:29` `'/api/option/request_policy'`
- `src/features/task-plugins/api.ts:47` ``/api/plugin/task/${encodeURIComponent(key)}/dryrun``
- `src/features/task-plugins/api.ts:82` ``/api/plugin/task/${encodeURIComponent(key)}``
- `src/features/task-plugins/api.ts:90` ``/api/plugin/task/${encodeURIComponent(key)}/versions``
- `src/features/task-plugins/api.ts:105` `'/api/plugin/task'`
- `src/features/task-plugins/api.ts:127` `'/api/plugin/task'`
- `src/features/task-plugins/api.ts:143` `'/api/plugin/task/marketplace/sources'`
- `src/features/task-plugins/api.ts:150` `'/api/plugin/task/marketplace/sources'`
- `src/features/task-plugins/api.ts:159` ``/api/plugin/task/${encodeURIComponent(key)}/activate``
- `src/features/task-plugins/api.ts:172` ``/api/plugin/task/${encodeURIComponent(key)}/status``
- `src/features/task-plugins/api.ts:185` ``/api/plugin/task/${encodeURIComponent(key)}/versions/${encodeURIComponent(version)}``
- `src/features/task-plugins/api.ts:194` `'/api/option/'`
- `src/features/task-plugins/api.ts:205` `'/api/option/'`
- `src/features/task-plugins/api.ts:215` `'/api/task_plugin_options'`
- `src/features/task-plugins/api.ts:223` `'/api/request_plugin/instances'`
- `src/features/task-plugins/api.ts:233` `'/api/request_plugin/instances'`
- `src/features/task-plugins/api.ts:241` `'/api/request_plugin/dry_run'`
- `src/features/task-plugins/lib/host-protocols.ts:41` `'/v1/responses'`
- `src/features/task-plugins/lib/host-protocols.ts:42` `'/v1/responses/{response_id}'`
- `src/features/task-plugins/lib/host-protocols.ts:45` `'/v1/videos'`
- `src/features/task-plugins/lib/host-protocols.ts:46` `'/v1/videos/{task_id}'`
- `src/features/task-plugins/lib/host-protocols.ts:47` `'/v1/videos/{task_id}/content'`
- `src/features/task-plugins/lib/host-protocols.ts:52` `'/v1/images/generations'`
- `src/features/task-plugins/lib/host-protocols.ts:53` `'/v1/images/edits'`
- `src/features/task-plugins/lib/plugin-icon.ts:30` ``/api/plugin/task/${encodeURIComponent(key)}/icon``
- `src/features/task-plugins/lib/request-plugins.ts:516` `'/v1/responses'`
- `src/features/task-plugins/lib/request-plugins.ts:517` `'/v1/messages'`
- `src/features/task-plugins/lib/request-plugins.ts:518` ``/v1beta/models/${model}:generateContent``
- `src/features/task-plugins/lib/request-plugins.ts:519` `'/v1/chat/completions'`
- `src/features/usage-logs/api.ts:78` `'/api/log'`
- `src/features/usage-logs/api.ts:82` `'/api/log'`
- `src/features/usage-logs/api.ts:85` `'/api/log'`
- `src/features/usage-logs/api.ts:89` `'/api/log'`
- `src/features/usage-logs/api.ts:105` `'/api/log'`
- `src/features/usage-logs/api.ts:157` `'/api/mj'`
- `src/features/usage-logs/api.ts:160` `'/api/mj'`
- `src/features/usage-logs/api.ts:167` `'/api/task'`
- `src/features/usage-logs/api.ts:170` `'/api/task'`
- `src/features/usage-logs/api.ts:179` ``/api/task/${encodeURIComponent(taskId)}/artifacts``
- `src/features/usage-logs/audit/api.ts:63` `'/api/audit'`
- `src/features/usage-logs/audit/api.ts:63` `'/api/audit/self'`
- `src/features/usage-logs/lib/format.ts:618` `'/api/redemption/batch'`
- `src/features/users/api.ts:115` `'/api/user/'`
- `src/features/users/api.ts:142` ``/api/user/${id}/``
- `src/features/users/api.ts:158` `'/api/user/manage'`
- `src/features/users/api.ts:183` ``/api/user/${id}/reset_passkey``
- `src/features/users/api.ts:198` ``/api/user/${id}/2fa``
- `src/features/users/api.ts:249` ``/api/user/${userId}/bindings/${bindingType}``
- `src/features/users/api.ts:265` ``/api/user/${userId}/oauth/bindings/${providerId}``
- `src/lib/api.ts:104` `'/api/user/2fa/disable'`
- `src/lib/api.ts:123` `'/api/user/2fa/backup_codes'`
- `src/lib/auth-session.ts:281` `'/api/user/auth/refresh'`

## 后端实际 OpenAPI 路由全集

- `GET /api/setup` Read first-run setup state；`src/modules/auth/auth.controller.ts:25`
- `POST /api/setup` Atomically initialize root in an empty database；`src/modules/auth/auth.controller.ts:37`
- `POST /api/user/login` Sign in with username and password; issue opaque Bearer and refresh Cookie；`src/modules/auth/auth.controller.ts:53`
- `POST /api/user/auth/refresh` Rotate refresh Cookie and session; reject replay；`src/modules/auth/auth.controller.ts:68`
- `POST /api/user/auth/logout` Revoke current Cookie session and clear authentication Cookies；`src/modules/auth/auth.controller.ts:83`
- `GET /api/user/self` Read authenticated user profile and capabilities；`src/modules/auth/auth.controller.ts:94`
- `GET /api/verify/methods` List supported step-up verification methods for an authorized scope；`src/modules/auth/auth.controller.ts:107`
- `POST /api/verify` Issue a 120-second, single-use, context-bound step-up proof；`src/modules/auth/auth.controller.ts:120`
- `GET /api/user/models` 获取可调用的模型列表；`src/modules/models/models.controller.ts:26`
- `GET /api/user/self/groups` 获取用户可用分组；`src/modules/models/models.controller.ts:38`
- `GET /api/pricing` 读取网关费率；`src/modules/models/models.controller.ts:47`
- `PUT /api/gateway/prices/{model}` 配置模型网关收费规则（root）；`src/modules/models/models.controller.ts:68`
- `GET /api/prefill_group` 读取模型预填组；`src/modules/models/models.controller.ts:83`
- `GET /api/user` List users (root only), with safe pagination and whitelisted sorting；`src/modules/users/users.controller.ts:33`
- `POST /api/user` Create an ordinary user with zero quota (root only); delegated admins return 501；`src/modules/users/users.controller.ts:69`
- `PUT /api/user` Update user profile; password change requires admin.user.update proof and revokes sessions；`src/modules/users/users.controller.ts:82`
- `GET /api/user/search` Search users by keyword, group, role and status (root only)；`src/modules/users/users.controller.ts:49`
- `POST /api/user/manage` Atomically adjust quota, or enable/disable a user with step-up proof；`src/modules/users/users.controller.ts:95`
- `GET /api/group` List the supported default group (root only)；`src/modules/users/users.controller.ts:107`
- `GET /api/authz/catalog` Read root/user role catalog; delegated permission resources are not implemented；`src/modules/users/users.controller.ts:117`
- `GET /api/user/{id}` Read one user by ID (root only)；`src/modules/users/users.controller.ts:128`
- `DELETE /api/user/{id}` Hard deletion is unsupported (501); use disable to preserve financial data；`src/modules/users/users.controller.ts:140`
- `GET /api/token` List only the current user’s masked API keys；`src/modules/api-keys/api-keys.controller.ts:53`
- `POST /api/token` Create an owned high-entropy API key; return a masked key；`src/modules/api-keys/api-keys.controller.ts:124`
- `PUT /api/token` Update owned key policy or status only; accounting fields are read-only；`src/modules/api-keys/api-keys.controller.ts:139`
- `GET /api/token/search` Search the current user’s keys by name or token fragment；`src/modules/api-keys/api-keys.controller.ts:67`
- `GET /api/token/auto-groups` Read available token groups; only default is implemented；`src/modules/api-keys/api-keys.controller.ts:82`
- `GET /api/token/policy-models` List enabled default-group channel models for the policy selector；`src/modules/api-keys/api-keys.controller.ts:94`
- `GET /api/token/{id}` Read one owned API key with a masked secret；`src/modules/api-keys/api-keys.controller.ts:112`
- `DELETE /api/token/{id}` Delete an owned API key and revoke future requests；`src/modules/api-keys/api-keys.controller.ts:201`
- `POST /api/token/batch` Atomically delete 1–100 owned API keys；`src/modules/api-keys/api-keys.controller.ts:160`
- `POST /api/token/batch/keys` Reveal owned bare secrets; the frontend adds sk- to each value；`src/modules/api-keys/api-keys.controller.ts:174`
- `POST /api/token/{id}/key` Reveal one owned bare secret; callers must prepend sk- for relay use；`src/modules/api-keys/api-keys.controller.ts:188`
- `GET /api/channel` List channels with masked keys (root only)；`src/modules/channels/channels.controller.ts:62`
- `POST /api/channel` Create one encrypted single-key OpenAI-compatible channel (root only)；`src/modules/channels/channels.controller.ts:151`
- `PUT /api/channel` Update channel; omitted or blank key preserves credential (root only)；`src/modules/channels/channels.controller.ts:165`
- `GET /api/channel/search` Search channels by keyword, model and filters (root only)；`src/modules/channels/channels.controller.ts:79`
- `GET /api/channel/default_base_urls` Read supported channel default API prefixes (root only)；`src/modules/channels/channels.controller.ts:92`
- `GET /api/channel/models` List configured routable public model objects (root only)；`src/modules/channels/channels.controller.ts:102`
- `GET /api/channel/models_enabled` List enabled public model IDs (root only)；`src/modules/channels/channels.controller.ts:112`
- `GET /api/channel/fetch_models/{id}` Fetch live upstream model IDs for a channel (root only)；`src/modules/channels/channels.controller.ts:123`
- `GET /api/channel/test/{id}` Run an actual non-stream chat test, max_tokens=8; consumes upstream usage (root only)；`src/modules/channels/channels.controller.ts:137`
- `POST /api/channel/{id}/status` Enable or disable channel immediately (root only)；`src/modules/channels/channels.controller.ts:179`
- `POST /api/channel/{id}/key` Reveal key using single-use channel.key.read proof bound to channel_id (root only)；`src/modules/channels/channels.controller.ts:192`
- `GET /api/channel/{id}` Read a channel with masked key (root only)；`src/modules/channels/channels.controller.ts:206`
- `DELETE /api/channel/{id}` Delete one channel (root only)；`src/modules/channels/channels.controller.ts:218`
- `GET /v1/models` OpenAI SDK 模型目录；`src/modules/relay/relay.controller.ts:28`
- `POST /v1/chat/completions` OpenAI 兼容纯文本聊天；`src/modules/relay/relay.controller.ts:44`
- `POST /pg/chat/completions` 前端 Playground 聊天（登录用户额度）；`src/modules/relay/relay.controller.ts:59`
- `GET /api/log` 分页读取用量日志；/self强制当前用户；`src/modules/usage/usage.controller.ts:36`
- `GET /api/log/self` 分页读取用量日志；/self强制当前用户；`src/modules/usage/usage.controller.ts:36`
- `GET /api/log/stat` 汇总费用及最近一分钟请求/token；`src/modules/usage/usage.controller.ts:51`
- `GET /api/log/self/stat` 汇总费用及最近一分钟请求/token；`src/modules/usage/usage.controller.ts:51`
- `GET /api/data` 读取仪表盘聚合；/self仅当前用户；`src/modules/usage/usage.controller.ts:61`
- `GET /api/data/self` 读取仪表盘聚合；/self仅当前用户；`src/modules/usage/usage.controller.ts:61`
- `GET /api/data/flow` 读取仪表盘聚合；/self仅当前用户；`src/modules/usage/usage.controller.ts:61`
- `GET /api/data/flow/self` 读取仪表盘聚合；/self仅当前用户；`src/modules/usage/usage.controller.ts:61`
- `GET /api/data/users` 读取仪表盘聚合；/self仅当前用户；`src/modules/usage/usage.controller.ts:61`
- `GET /api/gateway/ledger/pending` 查看待对账预留（root）；`src/modules/usage/usage.controller.ts:70`
- `GET /health/live` 检查 API 进程存活；`src/modules/health/health.controller.ts:13`
- `GET /api/status` 读取站点能力与前端导航配置；`src/modules/status/status.controller.ts:13`
- `GET /api/notice` 读取公开公告；`src/modules/status/status.controller.ts:39`
- `GET /api/home_page_content` 读取自定义首页内容；当前使用内建首页；`src/modules/status/status.controller.ts:47`

源码显式 method-route 数：63；live 路由中无法对应源码的条目：0。源码 catch-all（全部排除覆盖统计）：`ALL /api/*path src/modules/status/status.controller.ts:57`、`ALL /v1/*path src/modules/status/status.controller.ts:57`、`ALL /pg/*path src/modules/status/status.controller.ts:57`、`ALL /mj/*path src/modules/status/status.controller.ts:57`。

## 字段 contract 类型字典

以下是 HTTP 参数/响应签名引用的前端自有类型及其传递依赖，按源码原样列出，含可选字段与联合类型。泛型、z.infer、Record等并不代替运行时验证；涉及的 schema/自定义校验仍以同文件源码为准。此字典避免把只有同名URL的接口误判为合同完整。

### AboutResponse — src/features/about/types.ts:19

```ts
export type AboutResponse = {
  success: boolean
  message: string
  data?: string
}
```

### AccessTokenCatalog — src/features/security/api.ts:58

```ts
export interface AccessTokenCatalog {
  groups: { group: AccessTokenGroup; resources: PermissionResourceDef[] }[]
  max_tokens: number
  default_expiry_days: number
}
```

### AccessTokenGroup — src/features/security/api.ts:56

```ts
export type AccessTokenGroup = 'personal' | 'admin' | 'system'
```

### AccessTokenInput — src/features/security/api.ts:64

```ts
export interface AccessTokenInput {
  name: string
  scopes: string[]
  expires_at: number
}
```

### AccessTokenItem — src/features/security/api.ts:28

```ts
export interface AccessTokenItem {
  id: number
  name: string
  token_ref: string
  token_hint: string
  scopes: string[]
  /** Unix seconds; 0 means the token never expires. */
  expires_at: number
  last_used_at: number
  last_used_ip: string
  created_at: number
}
```

### AccessTokenList — src/features/security/api.ts:51

```ts
export interface AccessTokenList {
  items: AccessTokenItem[]
  legacy: LegacyAccessToken | null
}
```

### AccessTokenUpdate — src/features/security/api.ts:71

```ts
export interface AccessTokenUpdate {
  name: string
  scopes?: string[]
}
```

### AccountSecurityResult — src/features/profile/types.ts:140

```ts
export interface AccountSecurityResult {
  notification_warning?: boolean
}
```

### AddChannelRequest — src/features/channels/types.ts:426

```ts
export interface AddChannelRequest {
  mode: 'single' | 'batch' | 'multi_to_single'
  multi_key_mode?: 'random' | 'polling'
  batch_add_set_key_prefix_2_name?: boolean
  channel: Partial<Channel>
}
```

### AdminCapabilities — src/lib/admin-permissions.ts:24

```ts
export type AdminCapabilities = AdminPermissionMatrix
```

### AdminPermissionMatrix — src/lib/admin-permissions.ts:23

```ts
export type AdminPermissionMatrix = Record<string, Record<string, boolean>>
```

### AdminUserManageAction — src/features/auth/secure-verification/types.ts:51

```ts
export type AdminUserManageAction = 'disable' | 'enable' | 'promote' | 'demote'
```

### AffiliateCodeResponse — src/features/wallet/types.ts:42

```ts
export type AffiliateCodeResponse = ApiResponse<string>
```

### AffiliateTransferRequest — src/features/wallet/types.ts:218

```ts
export interface AffiliateTransferRequest {
  /** Quota amount to transfer */
  quota: number
}
```

### AffiliateTransferResponse — src/features/wallet/types.ts:43

```ts
export type AffiliateTransferResponse = ApiResponse
```

### AmountRequest — src/features/wallet/types.ts:210

```ts
export interface AmountRequest {
  /** Topup amount to calculate */
  amount: number
}
```

### AmountResponse — src/features/wallet/types.ts:37

```ts
export type AmountResponse = ApiResponse<string>
```

### ApiKey — src/features/keys/types.ts:55

```ts
export type ApiKey = z.infer<typeof apiKeySchema>
```

### ApiKeyFormData — src/features/keys/types.ts:90

```ts
export interface ApiKeyFormData {
  name: string
  remain_quota: number
  expired_time: number
  unlimited_quota: boolean
  default_model?: string
  model_limits_enabled: boolean
  model_limits: string
  allow_ips: string
  allow_user_quota_query: boolean
  group: string
  auto_groups: string[]
  cross_group_retry: boolean
}
```

### ApiResponse — src/features/auth/passkey/types.ts:19

```ts
export interface ApiResponse<T = unknown> {
  success: boolean
  message?: string
  data?: T
}
```

### ApiResponse — src/features/auth/types.ts:80

```ts
export interface ApiResponse<T = unknown> {
  success: boolean
  message: string
  data?: T
}
```

### ApiResponse — src/features/keys/types.ts:61

```ts
export interface ApiResponse<T = unknown> {
  success: boolean
  message?: string
  data?: T
}
```

### ApiResponse — src/features/profile/types.ts:28

```ts
export interface ApiResponse<T = unknown> {
  success: boolean
  message?: string
  data?: T
}
```

### ApiResponse — src/features/redemption-codes/types.ts:44

```ts
export interface ApiResponse<T = unknown> {
  success: boolean
  message?: string
  data?: T
}
```

### ApiResponse — src/features/subscriptions/types.ts:82

```ts
export interface ApiResponse<T = unknown> {
  success: boolean
  message?: string
  data?: T
}
```

### ApiResponse — src/features/system-settings/auth/custom-oauth/api.ts:27

```ts
interface ApiResponse<T = unknown> {
  success: boolean
  message?: string
  data?: T
}
```

### ApiResponse — src/features/task-plugins/types.ts:294

```ts
export type ApiResponse<T> = {
  success: boolean
  message: string
  data: T
}
```

### ApiResponse — src/features/users/types.ts:75

```ts
export interface ApiResponse<T = unknown> {
  success: boolean
  message?: string
  data?: T
}
```

### ApiResponse — src/features/wallet/types.ts:26

```ts
export interface ApiResponse<T = unknown> {
  success?: boolean
  message?: string
  data?: T
}
```

### AuditFilters — src/features/usage-logs/audit/api.ts:45

```ts
export interface AuditFilters {
  p: number
  page_size: number
  start_timestamp?: number
  end_timestamp?: number
  success?: string
  category?: string
  token_ref?: string
  exclude_token_ref?: string
  username?: string
  request_id?: string
}
```

### AuditLog — src/features/usage-logs/audit/api.ts:25

```ts
export interface AuditLog {
  event_id: string
  user_id: number
  username: string
  actor_role: number
  created_at: number
  category: string
  action: string
  token_ref: string
  auth_method?: string
  ip: string
  user_agent: string
  method: string
  route: string
  status: number
  success: boolean
  request_id: string
  content: string
  other: Record<string, unknown> | null
}
```

### AuthBundle — src/stores/auth-store.ts:71

```ts
export interface AuthBundle {
  access_token: string
  token_type: 'Bearer' | string
  access_expires_at: number
  user: AuthUser
  session: LoginSession
}
```

### AuthRefreshHTTPResponse — src/lib/auth-session.ts:39

```ts
export interface AuthRefreshHTTPResponse {
  status: number
  data?: unknown
  error?: unknown
}
```

### AuthUser — src/stores/auth-store.ts:30

```ts
export interface AuthUser {
  has_password?: boolean
  id: number
  username: string
  display_name?: string
  email?: string
  role: number
  status?: number
  group?: string
  quota?: number
  used_quota?: number
  request_count?: number
  aff_code?: string
  aff_count?: number
  aff_quota?: number
  aff_history_quota?: number
  inviter_id?: number
  github_id?: string
  discord_id?: string
  oidc_id?: string
  wechat_id?: string
  telegram_id?: string
  linux_do_id?: string
  language?: string
  setting?: Record<string, unknown> | string
  stripe_customer?: string
  sidebar_modules?: string
  permissions?: UserPermissions
}
```

### BackendBody — src/features/system-settings/integrations/waffo-pancake-api.ts:54

```ts
interface BackendBody<T> {
  message?: string
  data?: T | string
}
```

### BatchDeleteParams — src/features/channels/types.ts:371

```ts
export interface BatchDeleteParams {
  ids: number[]
}
```

### BatchSetTagParams — src/features/channels/types.ts:375

```ts
export interface BatchSetTagParams {
  ids: number[]
  tag: string | null
}
```

### BillingHistoryResponse — src/features/wallet/types.ts:279

```ts
export interface BillingHistoryResponse {
  items: TopupRecord[]
  total: number
}
```

### BillingPluginVariant — src/features/pricing/types.ts:50

```ts
export type BillingPluginVariant = {
  plugin_key: string
  plugin_name: string
  icon?: string
  billing_expr: string
  billing_mode?: 'ratio' | 'tiered_expr'
  billing_usage_schema: BillingUsageSchema
  billing_usage_examples?: BillingUsageExample[]
}
```

### BillingUsageExample — src/features/pricing/types.ts:45

```ts
export type BillingUsageExample = {
  label: string
  facts: Record<string, string | number>
}
```

### BillingUsageFieldSchema — src/features/pricing/types.ts:34

```ts
export type BillingUsageFieldSchema = {
  type?: 'number' | 'boolean'
  unit?: BillingUsageUnit
  unitLabel?: string | Record<string, string>
  enum?: string[]
  enumLabels?: Record<string, string | Record<string, string>>
  description?: string | Record<string, string>
}
```

### BillingUsageSchema — src/features/pricing/types.ts:43

```ts
export type BillingUsageSchema = Record<string, BillingUsageFieldSchema>
```

### BoundChannel — src/features/models/types.ts:28

```ts
export interface BoundChannel {
  name: string
  type: number
}
```

### CacheStats — src/features/system-settings/general/channel-affinity/types.ts:44

```ts
export interface CacheStats {
  enabled: boolean
  total: number
  unknown: number
  by_rule_name: Record<string, number>
  cache_capacity: number
  cache_algo: string
}
```

### CacheWriteMode — src/features/model-pricing/pricing.ts:61

```ts
export type CacheWriteMode = 'none' | 'standard' | 'claude_ttl' | 'openai_ttl'
```

### CatalogProduct — src/features/system-settings/integrations/waffo-pancake-api.ts:26

```ts
export interface CatalogProduct {
  id: string
  name: string
  status: string
}
```

### CatalogResponse — src/features/system-settings/integrations/waffo-pancake-api.ts:59

```ts
export type CatalogResponse = BackendBody<{ stores: CatalogStore[] }>
```

### CatalogStore — src/features/system-settings/integrations/waffo-pancake-api.ts:32

```ts
export interface CatalogStore {
  id: string
  name: string
  status: string
  prodEnabled: boolean
  onetimeProducts: CatalogProduct[]
}
```

### Channel — src/features/channels/types.ts:106

```ts
export type Channel = z.infer<typeof channelSchema>
```

### ChannelBalanceDetail — src/features/channels/types.ts:64

```ts
export type ChannelBalanceDetail = z.infer<typeof channelBalanceDetailSchema>
```

### ChannelBalanceResponse — src/features/channels/types.ts:245

```ts
export interface ChannelBalanceResponse {
  success: boolean
  message?: string
  balance?: number
  balance_detail?: ChannelBalanceDetail | null
  currency?: string
  raw_response?: string
}
```

### ChannelBalanceTask — src/features/channels/api.ts:789

```ts
export type ChannelBalanceTask = {
  task_id: string
  status: 'pending' | 'running' | 'succeeded' | 'failed'
  state?: { total?: number; processed?: number; progress?: number } | null
  error?: string
}
```

### ChannelOpsResponse — src/features/channels/types.ts:222

```ts
export interface ChannelOpsResponse {
  success: boolean
  message?: string
  data?: {
    retry_times: number
    request_policy?: {
      automatic_disable: boolean
      source: string
    }
  }
}
```

### ChannelSortBy — src/features/channels/types.ts:310

```ts
export type ChannelSortBy =
  | 'id'
  | 'name'
  | 'priority'
  | 'balance'
  | 'response_time'
  | 'test_time'
```

### ChannelSortOrder — src/features/channels/types.ts:318

```ts
export type ChannelSortOrder = 'asc' | 'desc'
```

### ChannelTestResponse — src/features/channels/types.ts:234

```ts
export interface ChannelTestResponse {
  success: boolean
  message?: string
  error_code?: string
  time?: number
  data?: {
    response_time?: number
    error?: string
  }
}
```

### ChatCompletionMessage — src/features/playground/types.ts:55

```ts
export interface ChatCompletionMessage {
  role: MessageRole
  content: string | ContentPart[]
}
```

### ChatCompletionRequest — src/features/playground/types.ts:68

```ts
export interface ChatCompletionRequest {
  model: string
  group?: string
  messages: ChatCompletionMessage[]
  stream: boolean
  temperature?: number
  top_p?: number
  max_tokens?: number
  frequency_penalty?: number
  presence_penalty?: number
  seed?: number
}
```

### ChatCompletionResponse — src/features/playground/types.ts:98

```ts
export interface ChatCompletionResponse {
  id: string
  object: string
  created: number
  model: string
  choices: Array<{
    index: number
    message: {
      role: MessageRole
      content: string
      reasoning_content?: string | null
      reasoning?: string | null
    }
    finish_reason: string
  }>
  usage?: {
    prompt_tokens: number
    completion_tokens: number
    total_tokens: number
  }
}
```

### CheckinRecord — src/features/profile/types.ts:202

```ts
export interface CheckinRecord {
  /** Check-in date (YYYY-MM-DD) */
  checkin_date: string
  /** Quota awarded for this check-in */
  quota_awarded: number
}
```

### CheckinResponse — src/features/profile/types.ts:238

```ts
export interface CheckinResponse {
  /** Quota awarded for this check-in */
  quota_awarded: number
}
```

### CheckinStats — src/features/profile/types.ts:212

```ts
export interface CheckinStats {
  /** Whether user has checked in today */
  checked_in_today: boolean
  /** Total number of check-ins */
  total_checkins: number
  /** Total quota earned from check-ins */
  total_quota: number
  /** Current month check-in count */
  checkin_count: number
  /** Check-in records for the queried month */
  records: CheckinRecord[]
}
```

### CheckinStatusResponse — src/features/profile/types.ts:228

```ts
export interface CheckinStatusResponse {
  /** Whether check-in feature is enabled */
  enabled: boolean
  /** Check-in statistics */
  stats: CheckinStats
}
```

### CodexCredentialRefreshResponse — src/features/channels/api.ts:176

```ts
export type CodexCredentialRefreshResponse = {
  success: boolean
  message?: string
  data?: {
    expires_at?: string
    last_refresh?: string
    account_id?: string
    email?: string
    channel_id?: number
    channel_type?: number
    channel_name?: string
  }
}
```

### CodexResetCreditsResponse — src/features/channels/api.ts:172

```ts
export type CodexResetCreditsResponse = CodexUsageResponse
```

### CodexUsageResetResponse — src/features/channels/api.ts:174

```ts
export type CodexUsageResetResponse = CodexUsageResponse
```

### CodexUsageResponse — src/features/channels/api.ts:165

```ts
export type CodexUsageResponse = {
  success: boolean
  message?: string
  upstream_status?: number
  data?: Record<string, unknown>
}
```

### CompleteOrderRequest — src/features/wallet/types.ts:287

```ts
export interface CompleteOrderRequest {
  trade_no: string
}
```

### ConfirmPaymentComplianceResponse — src/features/system-settings/types.ts:68

```ts
export type ConfirmPaymentComplianceResponse = {
  success: boolean
  message: string
  data?: {
    confirmed: boolean
    terms_version: string
    confirmed_at: number
    confirmed_by: number
  }
}
```

### ContentPart — src/features/playground/types.ts:60

```ts
export interface ContentPart {
  type: 'text' | 'image_url'
  text?: string
  image_url?: {
    url: string
  }
}
```

### CopyChannelParams — src/features/channels/types.ts:350

```ts
export interface CopyChannelParams {
  suffix?: string
  reset_balance?: boolean
}
```

### CopyChannelResponse — src/features/channels/types.ts:260

```ts
export interface CopyChannelResponse {
  success: boolean
  message?: string
  data?: {
    id: number
  }
}
```

### CreateUserSubscriptionRequest — src/features/subscriptions/types.ts:116

```ts
export interface CreateUserSubscriptionRequest {
  plan_id: number
}
```

### CreatedAccessToken — src/features/security/api.ts:76

```ts
export interface CreatedAccessToken {
  token: string
  item: AccessTokenItem
}
```

### CreemPaymentRequest — src/features/wallet/types.ts:82

```ts
export interface CreemPaymentRequest {
  /** Creem product ID */
  product_id: string
  /** Payment method identifier */
  payment_method: 'creem'
}
```

### CreemPaymentResponse — src/features/wallet/types.ts:44

```ts
export type CreemPaymentResponse = ApiResponse<{ checkout_url: string }>
```

### CreemProduct — src/features/wallet/types.ts:66

```ts
export interface CreemProduct {
  /** Product display name */
  name: string
  /** Creem product ID */
  productId: string
  /** Product price */
  price: number
  /** Quota amount to credit */
  quota: number
  /** Currency (USD or EUR) */
  currency: 'USD' | 'EUR'
}
```

### CustomOAuthBinding — src/lib/oauth.ts:25

```ts
export interface CustomOAuthBinding {
  provider_id: number
  provider_name: string
  provider_slug: string
  provider_icon: string
  provider_user_id: string
}
```

### CustomOAuthProvider — src/features/system-settings/auth/custom-oauth/types.ts:25

```ts
export interface CustomOAuthProvider {
  id: number
  name: string
  slug: string
  icon: string
  enabled: boolean
  client_id: string
  client_secret: string
  authorization_endpoint: string
  token_endpoint: string
  user_info_endpoint: string
  scopes: string
  user_id_field: string
  username_field: string
  display_name_field: string
  email_field: string
  well_known: string
  auth_style: number // 0=auto, 1=params, 2=header
  access_policy: string
  access_denied_message: string
}
```

### Deployment — src/features/models/types.ts:390

```ts
export interface Deployment {
  id: string | number
  container_name?: string
  deployment_name?: string
  name?: string
  status?: string
  provider?: string
  /**
   * Human readable string returned by backend, e.g. "2 hour 15 minutes"
   * or "completed".
   */
  time_remaining?: string
  /**
   * Remaining minutes (numeric) returned by backend.
   */
  compute_minutes_remaining?: number
  /**
   * Served minutes (numeric) returned by backend.
   */
  compute_minutes_served?: number
  /**
   * Completed percent (0-100) returned by backend.
   */
  completed_percent?: number
  hardware_info?: string | Record<string, unknown>
  hardware_name?: string
  brand_name?: string
  hardware_quantity?: number
  created_at?: string | number
  updated_at?: string | number
  [key: string]: unknown
}
```

### DeploymentSettingsResponse — src/features/models/types.ts:426

```ts
export interface DeploymentSettingsResponse {
  success: boolean
  message?: string
  data?: {
    enabled?: boolean
    [key: string]: unknown
  }
}
```

### DifferencesMap — src/features/system-settings/types.ts:446

```ts
export type DifferencesMap = Record<
  string,
  Partial<Record<RatioType, RatioDifference>>
>
```

### DiscoveryResponse — src/features/system-settings/auth/custom-oauth/types.ts:86

```ts
export interface DiscoveryResponse {
  success: boolean
  message?: string
  data?: {
    well_known_url?: string
    discovery?: {
      authorization_endpoint?: string
      token_endpoint?: string
      userinfo_endpoint?: string
      scopes_supported?: string[]
    }
  }
}
```

### EmailBindingFlow — src/features/profile/types.ts:144

```ts
export interface EmailBindingFlow extends AccountSecurityResult {
  flow_token: string
  email: string
  current_email?: string
  old_email_required: boolean
  expires_at: number
  resend_at: number
}
```

### FetchModelsResponse — src/features/channels/types.ts:254

```ts
export interface FetchModelsResponse {
  success: boolean
  message?: string
  data?: string[]
}
```

### FetchUpstreamRatiosRequest — src/features/system-settings/types.ts:470

```ts
export type FetchUpstreamRatiosRequest = {
  include_unchanged?: boolean
  upstreams: UpstreamConfig[]
  timeout: number
}
```

### FlowQuotaDataItem — src/features/dashboard/types.ts:38

```ts
export interface FlowQuotaDataItem {
  user_id?: number
  username?: string
  node_name?: string
  use_group?: string
  token_id?: number
  token_name?: string
  channel_id?: number
  channel_name?: string
  model_name?: string
  token_used?: number
  count?: number
  quota?: number
}
```

### GetApiKeysParams — src/features/keys/types.ts:67

```ts
export interface GetApiKeysParams {
  p?: number
  size?: number
}
```

### GetApiKeysResponse — src/features/keys/types.ts:72

```ts
export interface GetApiKeysResponse {
  success: boolean
  message?: string
  data?: {
    items: ApiKey[]
    total: number
    page: number
    page_size: number
  }
}
```

### GetChannelResponse — src/features/channels/types.ts:216

```ts
export interface GetChannelResponse {
  success: boolean
  message?: string
  data?: Channel
}
```

### GetChannelsParams — src/features/channels/types.ts:320

```ts
export interface GetChannelsParams {
  p?: number
  page_size?: number
  status?: string // 'enabled', 'disabled', or empty for all
  type?: number
  group?: string
  id_sort?: boolean
  tag_mode?: boolean
  sort_by?: ChannelSortBy
  sort_order?: ChannelSortOrder
}
```

### GetChannelsResponse — src/features/channels/types.ts:194

```ts
export interface GetChannelsResponse {
  success: boolean
  message?: string
  data?: {
    items: Channel[]
    total: number
    page: number
    page_size: number
    type_counts?: Record<string, number>
  }
}
```

### GetLogStatsResponse — src/features/usage-logs/types.ts:555

```ts
export interface GetLogStatsResponse {
  success: boolean
  message?: string
  data?: LogStatistics
}
```

### GetLogsResponse — src/features/usage-logs/types.ts:531

```ts
export interface GetLogsResponse {
  success: boolean
  message?: string
  data?: {
    items: UsageLog[] | MidjourneyLog[] | TaskLog[]
    total: number
    page: number
    page_size: number
  }
}
```

### GetModelResponse — src/features/models/types.ts:156

```ts
export interface GetModelResponse {
  success: boolean
  message?: string
  data?: Model
}
```

### GetModelsParams — src/features/models/types.ts:112

```ts
export interface GetModelsParams {
  square_state?: ModelSquareState
  capabilities?: string // Comma-separated capability IDs
  include_channel_models?: boolean
  p?: number
  page_size?: number
  vendor?: string // vendor ID to filter by
  status?: string // filter by status
  sync_official?: string // filter by sync_official status
}
```

### GetModelsResponse — src/features/models/types.ts:141

```ts
export interface GetModelsResponse {
  success: boolean
  message?: string
  data?: {
    items: Model[]
    total: number
    page: number
    page_size: number
    vendor_counts?: Record<string, number>
  }
}
```

### GetRedemptionsParams — src/features/redemption-codes/types.ts:50

```ts
export interface GetRedemptionsParams {
  p?: number
  page_size?: number
}
```

### GetRedemptionsResponse — src/features/redemption-codes/types.ts:55

```ts
export interface GetRedemptionsResponse {
  success: boolean
  message?: string
  data?: {
    items: Redemption[]
    total: number
    page: number
    page_size: number
  }
}
```

### GetUsersParams — src/features/users/types.ts:91

```ts
export interface GetUsersParams {
  p?: number
  page_size?: number
  sort_by?: UserSortBy
  sort_order?: UserSortOrder
}
```

### GetUsersResponse — src/features/users/types.ts:98

```ts
export interface GetUsersResponse {
  success: boolean
  message?: string
  data?: {
    items: User[]
    total: number
    page: number
    page_size: number
  }
}
```

### GetVendorResponse — src/features/models/types.ts:179

```ts
export interface GetVendorResponse {
  success: boolean
  message?: string
  data?: Vendor
}
```

### GetVendorsResponse — src/features/models/types.ts:165

```ts
export interface GetVendorsResponse {
  success: boolean
  message?: string
  data?: {
    items: Vendor[]
    total: number
    page: number
    page_size: number
  }
}
```

### GroupOption — src/components/model-group-selector.tsx:78

```ts
interface GroupOption {
  label: string
  value: string
  ratio?: number | string
  desc?: string
  description?: string
}
```

### GroupOption — src/features/playground/types.ts:148

```ts
export interface GroupOption {
  label: string
  value: string
  ratio: number | string
  desc?: string
}
```

### HomePageContentResponse — src/features/home/types.ts:26

```ts
export interface HomePageContentResponse {
  success: boolean
  message?: string
  data?: string
}
```

### InferenceMetric — src/features/channels/lib/inference-status.ts:19

```ts
export type InferenceMetric = {
  name: string
  labels: Record<string, string>
  value: number
}
```

### InferenceStatus — src/features/channels/lib/inference-status.ts:25

```ts
export type InferenceStatus = {
  sampled_at: number
  endpoints: Record<string, { status: number; error?: string }>
  version: string
  models: { id: string; root: string; max_model_len: number | null }[]
  metrics: InferenceMetric[]
  raw_metrics: string
}
```

### KeyStatus — src/features/channels/types.ts:272

```ts
export interface KeyStatus {
  index: number
  status: number // 1: enabled, 2: manual disabled, 3: auto disabled
  disabled_time?: number
  reason?: string
  key_preview?: string
}
```

### LegacyAccessToken — src/features/security/api.ts:41

```ts
export interface LegacyAccessToken {
  token_hint: string
  token_ref: string
  created_at: number | null
  last_used_at: number | null
  last_used_ip: string
  /** Unix seconds after which the legacy token stops working. */
  retire_at: number
}
```

### LegacyBillingDetails — src/features/model-pricing/pricing.ts:63

```ts
export type LegacyBillingDetails = {
  audio_input_price?: number
  audio_output_price?: number
  audio_text_branches?: boolean
  image_count?: boolean
  request_rules?: { condition: string; multiplier: number }[]
}
```

### LegalDocumentResponse — src/features/legal/types.ts:19

```ts
export type LegalDocumentResponse = {
  success: boolean
  message?: string
  data?: string
}
```

### ListDeploymentsResponse — src/features/models/types.ts:438

```ts
export interface ListDeploymentsResponse {
  success: boolean
  message?: string
  data?: {
    items?: Deployment[]
    total?: number
    page?: number
    page_size?: number
    status_counts?: Record<string, number>
  }
}
```

### LocalizedTextValue — src/lib/localized-text.ts:24

```ts
export type LocalizedTextValue = string | Record<string, string>
```

### LogCleanupTask — src/features/system-settings/types.ts:117

```ts
export type LogCleanupTask = SystemTask<
  LogCleanupTaskPayload,
  LogCleanupTaskState,
  LogCleanupTaskResult
>
```

### LogCleanupTaskPayload — src/features/system-settings/types.ts:101

```ts
export type LogCleanupTaskPayload = {
  target_timestamp: number
  batch_size: number
}
```

### LogCleanupTaskResult — src/features/system-settings/types.ts:113

```ts
export type LogCleanupTaskResult = {
  deleted_count: number
}
```

### LogCleanupTaskState — src/features/system-settings/types.ts:106

```ts
export type LogCleanupTaskState = {
  total: number
  processed: number
  progress: number
  remaining: number
}
```

### LogStatistics — src/features/usage-logs/types.ts:373

```ts
export interface LogStatistics {
  quota: number
  rpm: number
  tpm: number
}
```

### Login2FAResponse — src/features/auth/types.ts:74

```ts
export interface Login2FAResponse {
  success: boolean
  message: string
  data?: AuthBundle
}
```

### LoginChallenge — src/features/auth/secure-verification/types.ts:131

```ts
export interface LoginChallenge {
  require_verification: true
  flow_token: string
  expires_at: number
  methods: VerificationRequirements['methods']
}
```

### LoginPayload — src/features/auth/types.ts:27

```ts
export interface LoginPayload {
  username: string
  password: string
  turnstile?: string
  passwordEncryptionEnabled?: boolean
}
```

### LoginResponse — src/features/auth/types.ts:68

```ts
export interface LoginResponse {
  success: boolean
  message: string
  data?: LoginResult
}
```

### LoginResult — src/features/auth/secure-verification/types.ts:148

```ts
export type LoginResult = AuthBundle | LoginChallenge
```

### LoginSession — src/stores/auth-store.ts:60

```ts
export interface LoginSession {
  sid: string
  current: boolean
  login_method: string
  ip: string
  user_agent: string
  created_at: number
  last_active_at: number
  expires_at: number
}
```

### ManageUserAction — src/features/users/types.ts:131

```ts
export type ManageUserAction =
  | 'promote'
  | 'demote'
  | 'enable'
  | 'disable'
  | 'delete'
  | 'add_quota'
```

### ManageUserQuotaPayload — src/features/users/types.ts:141

```ts
export interface ManageUserQuotaPayload {
  id: number
  action: 'add_quota'
  mode: QuotaAdjustMode
  value: number
}
```

### MarketplaceSource — src/features/task-plugins/types.ts:306

```ts
export type MarketplaceSource = {
  name: string
  index_url: string
}
```

### MessageRole — src/features/playground/types.ts:20

```ts
export type MessageRole = 'user' | 'assistant' | 'system'
```

### MetadataSyncCandidate — src/features/models/types.ts:205

```ts
export type MetadataSyncCandidate = {
  model_name: string
  kind:
    | 'create'
    | 'update'
    | 'unchanged'
    | 'blocked'
    | 'missing_upstream'
    | 'missing_vendor'
  scope: 'site' | 'catalog'
  record_version: string
  fields: Array<{
    field: MetadataSyncField
    local: string | number
    upstream: string | number
  }>
  upstream?: MetadataSyncValues
  vendor_to_create?: string
}
```

### MetadataSyncField — src/features/models/types.ts:188

```ts
export type MetadataSyncField =
  | 'description'
  | 'icon'
  | 'tags'
  | 'vendor'
  | 'endpoints'
  | 'name_rule'
  | 'status'
```

### MetadataSyncPreview — src/features/models/types.ts:230

```ts
export type MetadataSyncPreview = {
  source: MetadataSyncSource
  candidates: MetadataSyncCandidate[]
}
```

### MetadataSyncRequest — src/features/models/types.ts:240

```ts
export type MetadataSyncRequest = {
  locale: SyncLocale
  source_version: string
  selections: MetadataSyncSelection[]
}
```

### MetadataSyncResult — src/features/models/types.ts:245

```ts
export type MetadataSyncResult = {
  created_models: string[]
  updated_models: MetadataSyncSelection[]
  created_vendors: string[]
}
```

### MetadataSyncSelection — src/features/models/types.ts:234

```ts
export type MetadataSyncSelection = {
  model_name: string
  record_version: string
  create: boolean
  fields: MetadataSyncField[]
}
```

### MetadataSyncSource — src/features/models/types.ts:224

```ts
export type MetadataSyncSource = {
  locale: SyncLocale
  models_url: string
  vendors_url: string
  version: string
}
```

### MetadataSyncValues — src/features/models/types.ts:196

```ts
export type MetadataSyncValues = {
  description: string
  icon: string
  tags: string
  vendor: string
  endpoints: string
  name_rule: number
  status: number
}
```

### MidjourneyLog — src/features/usage-logs/types.ts:383

```ts
export interface MidjourneyLog {
  id: number
  user_id: number
  channel_id: number
  code: number
  mj_id: string
  action: string // IMAGINE, UPSCALE, VARIATION, etc. (backend field name)
  submit_time: number // milliseconds
  finish_time?: number // milliseconds
  start_time?: number // milliseconds
  fail_reason?: string
  progress: string
  prompt: string
  prompt_en?: string
  description?: string
  buttons?: string
  properties?: string
  image_url?: string
  status: string // NOT_START, SUBMITTED, IN_PROGRESS, SUCCESS, FAILURE, MODAL
  other?: string
  created_at?: number
  updated_at?: number
}
```

### MissingModelsResponse — src/features/models/types.ts:264

```ts
export interface MissingModelsResponse {
  success: boolean
  message?: string
  data?: string[]
}
```

### Modality — src/features/pricing/types.ts:111

```ts
export type Modality = 'text' | 'image' | 'audio' | 'video' | 'file'
```

### Model — src/features/models/types.ts:53

```ts
export interface Model {
  square_state?: ModelSquareState
  has_metadata?: boolean
  configured_channel_count?: number
  id: number
  model_name: string
  description?: string
  icon?: string
  tags?: string
  capabilities?: ModelCapability[]
  vendor_id?: number
  endpoints?: string
  supported_endpoints?: string[]
  status: number
  sync_official: number
  created_time: number
  updated_time: number
  name_rule: number
  // Runtime fields
  bound_channels?: BoundChannel[]
  enable_groups?: string[]
  quota_types?: number[]
  matched_models?: string[]
  matched_count?: number
}
```

### ModelCapability — src/features/models/types.ts:51

```ts
export type ModelCapability = z.infer<typeof modelCapabilitySchema>
```

### ModelDeleteResult — src/features/models/api.ts:648

```ts
export interface ModelDeleteResult {
  deleted_count: number
  updated_channels: number
}
```

### ModelHistoryPoint — src/features/rankings/types.ts:85

```ts
export type ModelHistoryPoint = {
  ts: string
  /** Pre-formatted x-axis label (e.g. "May 5", "12:00"). */
  label: string
  /** Model display name shown in tooltip / legend. */
  model: string
  vendor: string
  /** Token count routed through the model in this bucket. */
  tokens: number
}
```

### ModelHistorySeries — src/features/rankings/types.ts:96

```ts
export type ModelHistorySeries = {
  /** Flat points ready for VChart, ordered oldest → newest. */
  points: ModelHistoryPoint[]
  /** Models that appear in the series, sorted by total tokens desc. */
  models: Array<{ name: string; vendor: string; total: number }>
  /** Bucket count (used for sizing axis ticks). */
  buckets: number
}
```

### ModelOption — src/components/model-group-selector.tsx:71

```ts
interface ModelOption {
  label: string
  value: string
  category?: string
  description?: string
}
```

### ModelOption — src/features/playground/types.ts:143

```ts
export interface ModelOption {
  label: string
  value: string
}
```

### ModelOrder — src/features/pricing/types.ts:114

```ts
export type ModelOrder = Record<'recommended' | 'requests' | 'tokens', string[]>
```

### ModelPricingChange — src/features/model-pricing/api.ts:80

```ts
export type ModelPricingChange = {
  model_name: string
  expected_version: string
  pricing: PricingValues
  reset?: boolean
}
```

### ModelPricingConfig — src/features/model-pricing/api.ts:75

```ts
export type ModelPricingConfig = {
  entries: ModelPricingEntry[]
  options: PricingOptions
  empty_version: string
}
```

### ModelPricingConversion — src/features/model-pricing/api.ts:87

```ts
export type ModelPricingConversion = Partial<ModelPricingDescription> & {
  expression?: string
  unsupported_reason?: string
}
```

### ModelPricingDescription — src/features/model-pricing/api.ts:46

```ts
export type ModelPricingDescription = {
  billing_details?: LegacyBillingDetails
  effective: PricingValues
  cache_write_mode?: CacheWriteMode
}
```

### ModelPricingEntry — src/features/model-pricing/api.ts:67

```ts
export type ModelPricingEntry = ModelPricingDescription & {
  plugin_variants?: ModelPricingPluginVariant[]
  model_name: string
  version: string
  configured: PricingValues
  usage_schema?: BillingUsageSchema
}
```

### ModelPricingIssue — src/features/system-settings/models/pricing-issues.ts:30

```ts
export type ModelPricingIssue = {
  model_name: string
  plugin_key: string
  plugin_name: string
  reason: 'unconfigured' | 'incompatible' | 'stale'
}
```

### ModelPricingPluginVariant — src/features/model-pricing/api.ts:52

```ts
export type ModelPricingPluginVariant = {
  plugin_key: string
  plugin_name: string
  icon?: string
  usage_schema: BillingUsageSchema
  usage_examples?: BillingUsageExample[]
  configured: string
  effective: string
  compatible: boolean
  // The plugin also relays the model: a model-level price prices its tasks
  // only per call or with u().
  relay?: boolean
  stale?: boolean
}
```

### ModelRanking — src/features/rankings/types.ts:41

```ts
export type ModelRanking = {
  rank: number
  /** Previous rank in the same period; undefined means "new". */
  previous_rank?: number
  model_name: string
  vendor: string
  vendor_icon?: string
  category: RankingCategoryId
  /** Total tokens routed through this model in the period. */
  total_tokens: number
  /** Share of all tokens served (0..1). */
  share: number
  /** Period-over-period change in token volume (%). */
  growth_pct: number
}
```

### ModelSquareState — src/features/models/types.ts:36

```ts
export type ModelSquareState = 'visible' | 'unavailable' | 'hidden' | 'partial'
```

### ModelSquareUsage — src/features/models/types.ts:270

```ts
export type ModelSquareUsage = {
  model_name: string
  icon?: string
  vendor_name?: string
  vendor_icon?: string
  requests: number
  tokens: number
}
```

### ModelSquareUsageResponse — src/features/models/types.ts:279

```ts
export interface ModelSquareUsageResponse {
  success: boolean
  message?: string
  data?: ModelSquareUsage[]
}
```

### MultiKeyManageParams — src/features/channels/types.ts:355

```ts
export interface MultiKeyManageParams {
  channel_id: number
  action:
    | 'get_key_status'
    | 'disable_key'
    | 'enable_key'
    | 'enable_all_keys'
    | 'disable_all_keys'
    | 'delete_key'
    | 'delete_disabled_keys'
  key_index?: number
  page?: number
  page_size?: number
  status?: number // 1=enabled, 2=manual_disabled, 3=auto_disabled
}
```

### MultiKeyStatusResponse — src/features/channels/types.ts:291

```ts
export interface MultiKeyStatusResponse {
  success: boolean
  message?: string
  data?: {
    keys: KeyStatus[]
    total: number
    page: number
    page_size: number
    total_pages: number
    enabled_count: number
    manual_disabled_count: number
    auto_disabled_count: number
  }
}
```

### NodeSync — src/features/system-info/types.ts:113

```ts
export type NodeSync = {
  topics: Array<{
    topic: string
    revision: number
    updated_at: number
    updated_by: string
  }>
  nodes: NodeSyncNode[]
}
```

### NodeSyncNode — src/features/system-info/types.ts:107

```ts
export type NodeSyncNode = {
  node_name: string
  online: boolean
  topics: Record<string, NodeSyncTopicState>
}
```

### NodeSyncResponse — src/features/system-info/types.ts:123

```ts
export type NodeSyncResponse = {
  success: boolean
  message: string
  data?: Partial<NodeSync>
}
```

### NodeSyncTopicState — src/features/system-info/types.ts:99

```ts
export type NodeSyncTopicState = {
  synced: boolean
  applied_at: number
  error: string
  /** Per-item load failures, such as plugins, by item key. */
  errors: Record<string, string>
}
```

### PairResponse — src/features/system-settings/integrations/waffo-pancake-api.ts:60

```ts
export type PairResponse = BackendBody<PairResult>
```

### PairResult — src/features/system-settings/integrations/waffo-pancake-api.ts:40

```ts
export interface PairResult {
  store_id: string
  store_name: string
  product_id: string
  product_name: string
}
```

### PasskeyDomainChange — src/features/system-settings/types.ts:42

```ts
export interface PasskeyDomainChange {
  rp_id: string
  legacy_rp_ids: string
  origins: string
  previous_rp_id: string
  effective_rp_id: string
  removed_rp_ids: string[]
  affected_credentials: number
  unknown_credentials: number
  confirmation_required: boolean
  removal_confirmation: string
}
```

### PasskeyDomains — src/features/auth/passkey/assertion.ts:29

```ts
export interface PasskeyDomains {
  rpID?: string
  rpIDs: string[]
}
```

### PasskeyOptionsPayload — src/features/auth/passkey/types.ts:33

```ts
export interface PasskeyOptionsPayload {
  rp_ids?: string[]
  options?: unknown
  flow_token?: string
  expires_at?: number
  publicKey?: unknown
  response?: unknown
  Response?: unknown
}
```

### PasskeyStatus — src/features/auth/passkey/types.ts:25

```ts
export interface PasskeyStatus {
  enabled: boolean
  last_used_at?: string | null
  backup_eligible?: boolean
  backup_state?: boolean
  [key: string]: unknown
}
```

### PasswordEncryptionKey — src/features/auth/lib/password-encryption.ts:23

```ts
interface PasswordEncryptionKey {
  kid: string
  public_key: string
}
```

### PaymentMethod — src/features/subscriptions/components/dialogs/subscription-purchase-dialog.tsx:45

```ts
interface PaymentMethod {
  type: string
  name?: string
}
```

### PaymentMethod — src/features/wallet/types.ts:92

```ts
export interface PaymentMethod {
  /** Display name of payment method */
  name: string
  /** Payment method type identifier */
  type: string
  /** Legacy optional color for UI display */
  color?: string
  /** Minimum topup amount for this payment method */
  min_topup?: number
  /** Optional react-icons component name or safe icon URL */
  icon?: string
}
```

### PaymentRequest — src/features/wallet/types.ts:182

```ts
export interface PaymentRequest {
  /** Topup amount */
  amount: number
  /** Payment method identifier */
  payment_method: string
}
```

### PaymentResponse — src/features/wallet/types.ts:38

```ts
export type PaymentResponse = ApiResponse<Record<string, unknown>> & {
  url?: string
}
```

### PerfModelSummary — src/features/performance-metrics/types.ts:58

```ts
export type PerfModelSummary = {
  model_name: string
  avg_latency_ms: number
  success_rate: number
  avg_tps: number
  recent_success_series?: SuccessRatePoint[]
  request_count?: number
}
```

### PerfSummaryAllData — src/features/performance-metrics/types.ts:67

```ts
export type PerfSummaryAllData = {
  success: boolean
  message?: string
  data: {
    summary?: PerformanceSummary | null
    window_start?: number
    window_end?: number
    models: PerfModelSummary[]
    recent_success_series?: Record<string, SuccessRatePoint[]>
  }
}
```

### PerformanceGroup — src/features/performance-metrics/types.ts:33

```ts
export type PerformanceGroup = {
  group: string
  avg_ttft_ms: number
  avg_latency_ms: number
  success_rate: number
  avg_tps: number
  series: PerformanceSeriesPoint[]
}
```

### PerformanceMetricsData — src/features/performance-metrics/types.ts:42

```ts
export type PerformanceMetricsData = {
  success: boolean
  message?: string
  data: {
    summary?: PerformanceSummary | null
    series?: PerformanceSeriesPoint[]
    window_start?: number
    window_end?: number
    model_name: string
    series_schema?: string
    groups: PerformanceGroup[]
  }
}
```

### PerformanceSeriesPoint — src/features/performance-metrics/types.ts:25

```ts
export type PerformanceSeriesPoint = {
  ts: number
  avg_ttft_ms: number
  avg_latency_ms: number
  success_rate: number
  avg_tps: number
}
```

### PerformanceSummary — src/features/performance-metrics/types.ts:19

```ts
export type PerformanceSummary = {
  avg_latency_ms: number
  success_rate: number
  avg_tps: number
}
```

### PermissionActionDef — src/lib/admin-permissions.ts:48

```ts
export interface PermissionActionDef {
  action: string
  label_key: string
  description_key: string
}
```

### PermissionCatalog — src/lib/admin-permissions.ts:68

```ts
export interface PermissionCatalog {
  resources: PermissionResourceDef[]
  roles: PermissionRoleDef[]
}
```

### PermissionResourceDef — src/lib/admin-permissions.ts:54

```ts
export interface PermissionResourceDef {
  resource: string
  label_key: string
  actions: PermissionActionDef[]
}
```

### PermissionRoleDef — src/lib/admin-permissions.ts:60

```ts
export interface PermissionRoleDef {
  key: string
  name: string
  built_in: boolean
  superuser: boolean
  grants: AdminPermissionMatrix
}
```

### PlanPayload — src/features/subscriptions/types.ts:88

```ts
export interface PlanPayload {
  plan: Partial<SubscriptionPlan>
}
```

### PlanRecord — src/features/subscriptions/types.ts:51

```ts
export interface PlanRecord {
  plan: SubscriptionPlan
}
```

### PluginCredentialSummary — src/features/channels/lib/plugin-login.ts:41

```ts
export type PluginCredentialSummary = {
  index: number
  label?: string
  account_id?: string
  expires_at?: number
  needs_login?: boolean
}
```

### PluginLoginField — src/features/channels/lib/plugin-login.ts:31

```ts
export type PluginLoginField = {
  name: string
  label?: LocalizedTextValue | null
  type: 'text' | 'password' | 'textarea'
  required?: boolean
  placeholder?: LocalizedTextValue | null
  description?: LocalizedTextValue | null
}
```

### PluginLoginInput — src/features/channels/lib/plugin-login.ts:65

```ts
export type PluginLoginInput =
  | { callback_url: string }
  | { fields: Record<string, string> }
  | { poll: true }
```

### PluginLoginStep — src/features/channels/lib/plugin-login.ts:50

```ts
export type PluginLoginStep =
  | { type: 'redirect'; url: string }
  | { type: 'paste'; url: string; hint?: LocalizedTextValue | null }
  | {
      type: 'device'
      user_code: string
      verification_uri: string
      verification_uri_complete?: string
      interval?: number
      expires_at?: number
    }
  | { type: 'pending'; interval?: number }
  | { type: 'fields'; fields: PluginLoginField[] }
  | { type: 'done'; credential?: PluginCredentialSummary }
```

### PluginRelayRoute — src/features/channels/api.ts:143

```ts
export type PluginRelayRoute = {
  /** Its name in the channel's plugin_routes. */
  key: string
  incoming_path: string
  upstream_path: string
  converter?: string
  models?: string[] | null
  /** Whether a channel that has not switched it serves it. */
  default_enabled: boolean
}
```

### PolicyConfig — src/features/system-settings/request-policies/api.ts:4

```ts
export type PolicyConfig = {
  options: Record<string, string>
}
```

### PrefillGroup — src/features/models/types.ts:97

```ts
export interface PrefillGroup {
  id: number
  name: string
  type: 'model' | 'tag' | 'endpoint'
  items: string | string[]
  description?: string
}
```

### PrefillGroupsResponse — src/features/models/types.ts:288

```ts
export interface PrefillGroupsResponse {
  success: boolean
  message?: string
  data?: PrefillGroup[]
}
```

### Preset — src/features/system-settings/models/tiered-pricing-editor.tsx:113

```ts
type Preset = {
  key: string
  label: string
  expr: string
  requestRules?: RequestRuleGroup[]
}
```

### PreviewUpstreamDiffResponse — src/features/models/types.ts:255

```ts
export interface PreviewUpstreamDiffResponse {
  success: boolean
  message?: string
  data?: MetadataSyncPreview
}
```

### PricingData — src/features/pricing/types.ts:116

```ts
export type PricingData = {
  success: boolean
  message?: string
  data: PricingModel[]
  vendors: PricingVendor[]
  group_ratio: Record<string, number>
  usable_group: Record<string, { desc: string; ratio: number }>
  supported_endpoint: Record<string, string>
  auto_groups: string[]
  model_order?: ModelOrder
}
```

### PricingKey — src/features/model-pricing/pricing.ts:50

```ts
export type PricingKey = (typeof PRICING_KEYS)[number]
```

### PricingModel — src/features/pricing/types.ts:60

```ts
export type PricingModel = {
  billing_plugin_variants?: BillingPluginVariant[]
  // Requests outside the plugin variants still pay the model-level price.
  ordinary_pricing?: boolean
  id: number
  model_name: string
  description?: string
  icon?: string
  vendor_id?: number
  vendor_name?: string
  vendor_icon?: string
  vendor_description?: string
  quota_type: number
  model_ratio: number
  completion_ratio: number
  model_price?: number
  cache_ratio?: number | null
  create_cache_ratio?: number | null
  image_ratio?: number | null
  audio_ratio?: number | null
  audio_completion_ratio?: number | null
  enable_groups: string[]
  tags?: string
  supported_endpoint_types?: string[]
  key?: string
  group_ratio?: Record<string, number>
  /** Billing mode (e.g. "tiered_expr") used to flag dynamic pricing */
  billing_mode?: string
  /** Raw expression describing dynamic / tiered billing */
  billing_expr?: string
  /** Task-plugin usage facts and their billing units. */
  billing_usage_schema?: BillingUsageSchema
  /** Display-only labeled usage vectors for pricing examples. */
  billing_usage_examples?: BillingUsageExample[]
  /** Pricing version returned by backend, useful for cache busting */
  pricing_version?: string
  /**
   * Optional model metadata fields reserved for backend-provided catalog data.
   * Keep them data-driven; do not synthesize display values on the client.
   */
  context_length?: number
  max_output_tokens?: number
  knowledge_cutoff?: string
  release_date?: string
  parameter_count?: string
  input_modalities?: Modality[]
  output_modalities?: Modality[]
  capabilities?: ModelCapability[]
}
```

### PricingOptions — src/features/model-pricing/pricing.ts:59

```ts
export type PricingOptions = Record<PricingKey, string>
```

### PricingSyncModels — src/features/system-settings/types.ts:452

```ts
export type PricingSyncModels = Record<
  string,
  { current: PricingSyncValues; upstreams: Record<string, PricingSyncValues> }
>
```

### PricingSyncValues — src/features/system-settings/types.ts:451

```ts
export type PricingSyncValues = Partial<Record<RatioType, number | string>>
```

### PricingValues — src/features/model-pricing/pricing.ts:51

```ts
export type PricingValues = Partial<
  Record<
    Exclude<PricingKey, 'billing_setting.plugin_billing_expr'>,
    number | string
  >
> & {
  'billing_setting.plugin_billing_expr'?: Record<string, string>
}
```

### PricingVendor — src/features/pricing/types.ts:25

```ts
export type PricingVendor = {
  id: number
  name: string
  icon?: string
  description?: string
}
```

### PriorityChange — src/features/channels/lib/channel-priority-order.ts:27

```ts
export type PriorityChange = {
  id: number
  previous: number | null
  priority: number | null
}
```

### PriorityDrop — src/features/channels/lib/channel-priority-order.ts:22

```ts
export type PriorityDrop = {
  id: number
  target_id: number
  position: PriorityPosition
}
```

### PriorityMove — src/features/channels/lib/channel-priority-order.ts:37

```ts
export type PriorityMove = Partial<PriorityDrop> & {
  revision: string
  preview?: boolean
  restore?: PriorityChange[]
}
```

### PriorityOrder — src/features/channels/lib/channel-priority-order.ts:32

```ts
export type PriorityOrder = {
  revision: string
  items: { id: number; priority: number | null }[]
  changes: PriorityChange[]
}
```

### PriorityPosition — src/features/channels/lib/channel-priority-order.ts:21

```ts
export type PriorityPosition = 'before' | 'after' | 'same'
```

### QuotaAdjustMode — src/features/users/types.ts:139

```ts
export type QuotaAdjustMode = 'add' | 'subtract' | 'override'
```

### QuotaDataItem — src/features/dashboard/types.ts:25

```ts
export interface QuotaDataItem {
  id?: number
  user_id?: number
  username?: string
  model_name?: string
  created_at: number
  cache_read_tokens?: number
  cache_creation_tokens?: number
  token_used?: number
  count?: number
  quota?: number
}
```

### RankingCategoryId — src/features/rankings/types.ts:27

```ts
export type RankingCategoryId =
  | 'all'
  | 'programming'
  | 'roleplay'
  | 'marketing'
  | 'translation'
  | 'science'
  | 'finance'
  | 'health'
  | 'legal'
  | 'education'
  | 'productivity'
  | 'multimodal'
```

### RankingMover — src/features/rankings/types.ts:70

```ts
export type RankingMover = {
  model_name: string
  vendor: string
  vendor_icon?: string
  /** Positive = climbed, negative = dropped. */
  rank_delta: number
  current_rank: number
  /** Token-volume change percent. */
  growth_pct: number
}
```

### RankingPeriod — src/features/rankings/types.ts:25

```ts
export type RankingPeriod = 'today' | 'week' | 'month' | 'year'
```

### RankingsResponse — src/features/rankings/api.ts:23

```ts
type RankingsResponse = {
  success: boolean
  message?: string
  data: RankingsSnapshot
}
```

### RankingsSnapshot — src/features/rankings/types.ts:126

```ts
export type RankingsSnapshot = {
  // Overall (all categories) ------------------------------------------------
  models: ModelRanking[]
  vendors: VendorRanking[]
  /** Largest rank gainers in this period. */
  top_movers: RankingMover[]
  /** Largest rank losers in this period. */
  top_droppers: RankingMover[]
  /** Stacked-bar history of token usage by model over the period. */
  models_history: ModelHistorySeries
  /** 100%-stacked area history of token share by vendor over the period. */
  vendor_share_history: VendorShareSeries
}
```

### RatioDifference — src/features/system-settings/types.ts:440

```ts
export type RatioDifference = {
  current: number | string | null
  upstreams: Record<string, number | string | 'same'>
  confidence: Record<string, boolean>
}
```

### RatioType — src/features/system-settings/types.ts:428

```ts
export type RatioType =
  | 'model_ratio'
  | 'completion_ratio'
  | 'cache_ratio'
  | 'create_cache_ratio'
  | 'image_ratio'
  | 'audio_ratio'
  | 'audio_completion_ratio'
  | 'model_price'
  | 'billing_mode'
  | 'billing_expr'
```

### Redemption — src/features/redemption-codes/types.ts:38

```ts
export type Redemption = z.infer<typeof redemptionSchema>
```

### RedemptionFormData — src/features/redemption-codes/types.ts:73

```ts
export interface RedemptionFormData {
  id?: number
  name: string
  quota: number
  expired_time: number
  count?: number // Only for create
  status?: number // Only for status update
}
```

### RedemptionRequest — src/features/wallet/types.ts:174

```ts
export interface RedemptionRequest {
  /** Redemption code key */
  key: string
}
```

### RedemptionResponse — src/features/wallet/types.ts:36

```ts
export type RedemptionResponse = ApiResponse<number>
```

### RegisterPayload — src/features/auth/types.ts:39

```ts
export interface RegisterPayload {
  username: string
  password: string
  email?: string
  verification_code?: string
  aff_code?: string
  turnstile?: string
}
```

### RequestPluginConfigField — src/features/task-plugins/types.ts:93

```ts
export type RequestPluginConfigField = {
  type: 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object'
  title: LocalizedTextValue
  description?: LocalizedTextValue
  default?: unknown
  examples?: unknown[]
  enum?: (string | number)[]
  enumTitles?: LocalizedTextValue[]
  minimum?: number
  maximum?: number
  /** Display unit of a number; byte values are entered in B, KB or MB. */
  unit?: 'byte' | 'pixel' | 'character' | 'second'
  /**
   * The field shows only while every listed sibling holds one of its
   * values. A hidden field keeps its value.
   */
  visibleWhen?: Record<string, (string | number | boolean)[]>
  minLength?: number
  maxLength?: number
  pattern?: string
  /** keywords is a keyword list, one per line, edited like textarea. */
  format?: 'textarea' | 'keywords' | 'regex' | 'json' | 'url' | 'password'
  items?: RequestPluginConfigField
  minItems?: number
  maxItems?: number
  uniqueItems?: boolean
  properties?: Record<string, RequestPluginConfigField>
  required?: string[]
  /**
   * A value per model: an object without `properties` whose keys are model
   * names and whose values all follow this scalar field.
   */
  additionalProperties?: RequestPluginConfigField
}
```

### RequestPluginConfigSchema — src/features/task-plugins/types.ts:128

```ts
export type RequestPluginConfigSchema = {
  type: 'object'
  properties: Record<string, RequestPluginConfigField>
  required?: string[]
}
```

### RequestPluginDryRunRequest — src/features/task-plugins/types.ts:173

```ts
export type RequestPluginDryRunRequest = {
  format: string
  path?: string
  model: string
  group?: string
  channel_id?: number
  body: unknown
  /** An unsaved instance to run alone instead of the saved ones. */
  instance?: RequestPluginInstance
  /** An answer from the model for the reply checks to read. */
  reply?: string
}
```

### RequestPluginDryRunResult — src/features/task-plugins/types.ts:198

```ts
export type RequestPluginDryRunResult = {
  rejected: { code: string; message: string; instance: string } | null
  failed: { instance: string; error: string } | null
  steps: RequestPluginDryRunStep[] | null
  body: unknown
  headers?: { set?: Record<string, string> | null; remove?: string[] | null }
  reasoning_effort?: string
  /** The effort the request had before any plugin ran; empty when none. */
  reasoning_effort_before?: string
  /** The reply checks' result, when the run had a reply; `text` is masked. */
  reply?: {
    text: string
    stopped: { instance: string; code: string; message: string } | null
  } | null
  /** What the log owner would see about this request in their logs. */
  record?: RequestPluginRecordItem[] | null
}
```

### RequestPluginDryRunStep — src/features/task-plugins/types.ts:186

```ts
export type RequestPluginDryRunStep = {
  instance: string
  name: string
  plugin: string
  stage: string
  action: string
  effects: number
  findings?: Array<{ rule: string; category?: string; count: number }> | null
  duration_ms: number
  error?: string
}
```

### RequestPluginInstance — src/features/task-plugins/types.ts:145

```ts
export type RequestPluginInstance = {
  id: string
  name: string
  plugin: string
  enabled: boolean
  global: boolean
  groups: string[]
  models: string[]
  config: Record<string, unknown>
  /** Set when the instance runs where its plugin's scope says. */
  plugin_scope?: RequestPluginScope | null
}
```

### RequestPluginRecordAttachment — src/features/usage-logs/types.ts:137

```ts
export type RequestPluginRecordAttachment = {
  kind: string
  mime: string
  /** checked, truncated (only the first part was read) or unchecked. */
  status: string
  /** Why an unchecked attachment was left out, when known. */
  reason?: string
  /** The plugin replaced the attachment's text. */
  rewritten?: boolean
}
```

### RequestPluginRecordChange — src/features/usage-logs/types.ts:119

```ts
export type RequestPluginRecordChange = {
  op: string
  path: string
  /** Set for move and copy: where the value came from. */
  from?: string
  /** The new value, when it is safe to show. */
  value?: unknown
  /** Otherwise the kind of value and its length. */
  type?: string
  length?: number
  /** The channel's own settings ran later and replaced this change. */
  overridden?: boolean
}
```

### RequestPluginRecordEntry — src/features/usage-logs/types.ts:149

```ts
export type RequestPluginRecordEntry = {
  plugin: string
  name?: LocalizedTextValue
  stage: string
  changes?: RequestPluginRecordChange[]
  more_changes?: number
  headers?: {
    set?: string[]
    remove?: string[]
    /** Header names the channel's own settings replaced afterwards. */
    overridden?: string[]
  }
  reasoning_effort?: string
  media?: {
    index: number
    from: { mime: string; bytes: number }
    to: { mime: string; bytes: number }
    lossless?: boolean
  }[]
  findings?: { category: string; count: number }[]
  notice?: LocalizedTextValue
  rejected?: { code: string }
  /** How many parts of the answer a reply check masked. */
  masked?: number
  /** The plugin could not read the request body or the answer, so it did not run. */
  unchecked?: boolean
  /** With unchecked: the audio input of a Realtime session went unchecked. */
  audio?: boolean
  /** The attachments the plugin looked at, in request order. */
  attachments?: RequestPluginRecordAttachment[]
  more_attachments?: number
}
```

### RequestPluginRecordItem — src/features/usage-logs/types.ts:183

```ts
export type RequestPluginRecordItem =
  | RequestPluginRecordEntry
  | { truncated: number }
```

### RequestPluginSample — src/features/task-plugins/types.ts:163

```ts
export type RequestPluginSample = {
  name: LocalizedTextValue
  /** The base language of its text, such as "en" or "zh"; absent fits any. */
  lang?: string
  format: 'openai' | 'openai_responses' | 'claude' | 'gemini'
  body: Record<string, unknown>
  /** An answer from the model, for plugins that check replies. */
  reply?: string
}
```

### RequestPluginScope — src/features/task-plugins/types.ts:140

```ts
export type RequestPluginScope = {
  models: string[]
  channel_types: number[]
}
```

### RequestRuleGroup — src/features/pricing/lib/billing-expr.ts:255

```ts
export type RequestRuleGroup = {
  conditions: RequestCondition[]
  multiplier: string
  conditionText?: string
  matched?: boolean
}
```

### ResetPlanSubscriptionsRequest — src/features/subscriptions/types.ts:125

```ts
export interface ResetPlanSubscriptionsRequest {
  advance_reset_time: boolean
}
```

### ResetUserSubscriptionsRequest — src/features/subscriptions/types.ts:120

```ts
export interface ResetUserSubscriptionsRequest {
  plan_id: number
  advance_reset_time: boolean
}
```

### Response — src/features/system-settings/request-policies/api.ts:20

```ts
type Response<T> = { success: boolean; message?: string; data: T }
```

### SaveResponse — src/features/system-settings/integrations/waffo-pancake-api.ts:61

```ts
export type SaveResponse = BackendBody<{ product_id: string; store_id: string }>
```

### SearchApiKeysParams — src/features/keys/types.ts:83

```ts
export interface SearchApiKeysParams {
  keyword?: string
  token?: string
  p?: number
  size?: number
}
```

### SearchChannelsParams — src/features/channels/types.ts:332

```ts
export interface SearchChannelsParams {
  keyword?: string
  group?: string
  model?: string
  status?: string
  type?: number
  id_sort?: boolean
  tag_mode?: boolean
  sort_by?: ChannelSortBy
  sort_order?: ChannelSortOrder
  p?: number
  page_size?: number
}
```

### SearchChannelsResponse — src/features/channels/types.ts:206

```ts
export interface SearchChannelsResponse {
  success: boolean
  message?: string
  data?: {
    items: Channel[]
    total: number
    type_counts?: Record<string, number>
  }
}
```

### SearchModelsParams — src/features/models/types.ts:126

```ts
export interface SearchModelsParams {
  square_state?: ModelSquareState
  capabilities?: string // Comma-separated capability IDs
  include_channel_models?: boolean
  keyword?: string
  vendor?: string // vendor ID to filter by
  status?: string // filter by status
  sync_official?: string // filter by sync_official status
  p?: number
  page_size?: number
}
```

### SearchRedemptionsParams — src/features/redemption-codes/types.ts:66

```ts
export interface SearchRedemptionsParams {
  keyword?: string
  status?: string
  p?: number
  page_size?: number
}
```

### SearchUsersParams — src/features/users/types.ts:109

```ts
export interface SearchUsersParams {
  keyword?: string
  group?: string
  role?: string
  status?: string
  p?: number
  page_size?: number
  sort_by?: UserSortBy
  sort_order?: UserSortOrder
}
```

### SecurityProof — src/features/auth/secure-verification/types.ts:105

```ts
export interface SecurityProof {
  proof_token: string
  expires_at: number
  method: VerificationMethod
  scope: SecurityProofScope
}
```

### SecurityProofScope — src/features/auth/secure-verification/types.ts:27

```ts
export type SecurityProofScope =
  | 'channel.key.read'
  | 'passkey.register'
  | 'passkey.delete'
  | '2fa.setup'
  | '2fa.disable'
  | '2fa.backup_codes.regenerate'
  | 'access_token.generate'
  | 'access_token.update'
  | 'access_token.revoke'
  | 'account.binding.bind'
  | 'account.binding.unbind'
  | 'account.password.set'
  | 'account.password.change'
  | 'account.delete'
  | 'admin.user.create'
  | 'admin.user.update'
  | 'admin.user.delete'
  | 'admin.user.manage'
  | 'admin.user.passkey.reset'
  | 'admin.user.2fa.disable'
  | 'admin.user.binding.clear'
```

### SelfSubscriptionData — src/features/subscriptions/types.ts:141

```ts
export interface SelfSubscriptionData {
  billing_preference: string
  subscriptions: UserSubscriptionRecord[]
  all_subscriptions: UserSubscriptionRecord[]
}
```

### SetupResponse — src/features/setup/types.ts:37

```ts
export interface SetupResponse {
  success: boolean
  message?: string
  data?: SetupStatus
}
```

### SetupStatus — src/features/setup/types.ts:21

```ts
export interface SetupStatus {
  status: boolean
  root_init: boolean
  database_type: string
  // Some backends also echo mode flags; they are optional here.
  SelfUseModeEnabled?: boolean
  DemoSiteEnabled?: boolean
}
```

### StripePaymentResponse — src/features/wallet/types.ts:41

```ts
export type StripePaymentResponse = ApiResponse<{ pay_link: string }>
```

### SubscriptionPayRequest — src/features/subscriptions/types.ts:92

```ts
export interface SubscriptionPayRequest {
  plan_id: number
  payment_method?: string
}
```

### SubscriptionPayResponse — src/features/subscriptions/types.ts:97

```ts
export interface SubscriptionPayResponse {
  success: boolean
  message?: string
  data?: {
    // Stripe-style hosted checkout link.
    pay_link?: string
    // Waffo Pancake / Creem hosted checkout URL.
    checkout_url?: string
    // Pancake-only: order metadata + self-service buyer session token,
    // surfaced for future flows (refund / cancel from new-api's own UI).
    session_id?: string
    expires_at?: number | string
    order_id?: string
    token?: string
    token_expires_at?: number | string
  }
  url?: string
}
```

### SubscriptionPlan — src/features/subscriptions/types.ts:49

```ts
export type SubscriptionPlan = z.infer<typeof subscriptionPlanSchema>
```

### SubscriptionResetResult — src/features/subscriptions/types.ts:129

```ts
export interface SubscriptionResetResult {
  plan_id: number
  matched_count: number
  reset_count: number
  user_count: number
  advance_reset_time: boolean
}
```

### SuccessRatePoint — src/features/performance-metrics/types.ts:56

```ts
export type SuccessRatePoint = { ts: number; success_rate: number }
```

### SyncLocale — src/features/models/types.ts:371

```ts
export type SyncLocale = 'zh' | 'zh-CN' | 'en' | 'ja'
```

### SyncSource — src/features/models/types.ts:376

```ts
export type SyncSource = 'official'
```

### SyncUpstreamResponse — src/features/models/types.ts:250

```ts
export interface SyncUpstreamResponse {
  success: boolean
  message?: string
  data?: MetadataSyncResult
}
```

### SystemInstance — src/features/system-info/types.ts:76

```ts
export type SystemInstance = {
  node_name: string
  status: SystemInstanceStatus
  stale_after_seconds: number
  started_at: number
  last_seen_at: number
  info?: SystemInstanceInfo
}
```

### SystemInstanceDeleteResponse — src/features/system-info/types.ts:91

```ts
export type SystemInstanceDeleteResponse = {
  success: boolean
  message: string
  data?: {
    deleted_count: number
  }
}
```

### SystemInstanceInfo — src/features/system-info/types.ts:21

```ts
export type SystemInstanceInfo = {
  schema_version?: number
  node?: {
    name?: string
    source?: string
    manually_configured?: boolean
    should_configure_manually?: boolean
    [key: string]: unknown
  }
  role?: {
    is_master?: boolean
    [key: string]: unknown
  }
  runtime?: {
    version?: string
    goos?: string
    goarch?: string
    started_at?: number
    [key: string]: unknown
  }
  host?: {
    hostname?: string
    [key: string]: unknown
  }
  resources?: {
    cpu?: {
      usage_percent?: number
      [key: string]: unknown
    }
    memory?: {
      usage_percent?: number
      [key: string]: unknown
    }
    storage?: {
      total_bytes?: number
      used_bytes?: number
      free_bytes?: number
      used_percent?: number
      [key: string]: unknown
    }
    [key: string]: unknown
  }
  /** What this node last loaded, per sync topic. */
  sync?: Record<
    string,
    {
      revision: number
      applied_at: number
      error?: string
      errors?: Record<string, string>
    }
  >
  [key: string]: unknown
}
```

### SystemInstanceListResponse — src/features/system-info/types.ts:85

```ts
export type SystemInstanceListResponse = {
  success: boolean
  message: string
  data?: SystemInstance[]
}
```

### SystemInstanceStatus — src/features/system-info/types.ts:19

```ts
export type SystemInstanceStatus = 'online' | 'stale'
```

### SystemOption — src/features/system-settings/types.ts:19

```ts
export type SystemOption = {
  key: string
  value: string
}
```

### SystemOptionsResponse — src/features/system-settings/types.ts:26

```ts
export type SystemOptionsResponse = {
  success: boolean
  message: string
  data: SystemOption[]
}
```

### SystemTask — src/features/system-settings/types.ts:81

```ts
export type SystemTask<
  TPayload = Record<string, unknown>,
  TState = Record<string, unknown>,
  TResult = Record<string, unknown>,
> = {
  id: number
  task_id: string
  type: string
  status: SystemTaskStatus
  active_key?: string
  payload?: TPayload
  state?: TState
  result?: TResult
  error?: string
  locked_by?: string
  locked_until?: number
  created_at: number
  updated_at: number
}
```

### SystemTaskFilters — src/features/system-settings/types.ts:136

```ts
export type SystemTaskFilters = {
  type?: string
  status?: SystemTaskStatus | ''
  scope?: 'active' | 'history'
  offset?: number
}
```

### SystemTaskHistoryDeleteResponse — src/features/system-info/types.ts:129

```ts
export type SystemTaskHistoryDeleteResponse = {
  success: boolean
  message: string
  data?: { deleted_count: number }
}
```

### SystemTaskListResponse — src/features/system-settings/types.ts:129

```ts
export type SystemTaskListResponse = {
  success: boolean
  message: string
  data?: SystemTask[]
  total: number
}
```

### SystemTaskResponse — src/features/system-settings/types.ts:123

```ts
export type SystemTaskResponse<TTask = SystemTask | null> = {
  success: boolean
  message: string
  data?: TTask
}
```

### SystemTaskStatus — src/features/system-settings/types.ts:79

```ts
export type SystemTaskStatus = 'pending' | 'running' | 'succeeded' | 'failed'
```

### TagOperationParams — src/features/channels/types.ts:380

```ts
export interface TagOperationParams {
  tag: string
  new_tag?: string
  priority?: number
  weight?: number
  model_mapping?: string
  models?: string
  groups?: string
}
```

### TaskArtifactsResponse — src/features/usage-logs/types.ts:501

```ts
export interface TaskArtifactsResponse {
  success: boolean
  message?: string
  code?: string
  data?: {
    artifacts?: unknown
    legacy_content_url?: unknown
    legacy_audio_clips?: unknown
  }
}
```

### TaskLog — src/features/usage-logs/types.ts:411

```ts
export interface TaskLog {
  id: number
  user_id: number
  username?: string
  platform: string // suno, kling, runway, etc.
  task_id: string
  action: string // MUSIC, LYRICS, GENERATE, TEXT_GENERATE, etc.
  channel_id: number
  group: string
  quota: number
  submit_time: number // seconds
  start_time?: number // seconds
  finish_time?: number // seconds
  progress?: string
  progress_message_en?: string
  data?: unknown
  properties?: {
    input?: string
    upstream_model_name?: string
    origin_model_name?: string
  }
  legacy_video_available?: boolean
  // A synchronous result returned inline and never persisted; artifact
  // retrieval is not offered for it.
  result_discarded?: boolean
  fail_reason?: string
  status: string // NOT_START, SUBMITTED, IN_PROGRESS, SUCCESS, FAILURE, QUEUED, UNKNOWN
  admin_info?: {
    request_id?: string
    request_path?: string
    task_plugin?: TaskPluginInfo
  }
  root_info?: {
    task_plugin?: TaskPluginRuntimeInfo
    upstream_task_id?: string
    node_name?: string
  }
  created_at?: number
  updated_at?: number
}
```

### TaskPluginAuthor — src/features/usage-logs/types.ts:459

```ts
export interface TaskPluginAuthor {
  name: string
  url?: string
}
```

### TaskPluginDetail — src/features/task-plugins/types.ts:272

```ts
export type TaskPluginDetail = TaskPluginParts & {
  plugin?: TaskPluginRecord
  meta: TaskPluginMeta
  source: string
  layer: 'factory' | 'override'
  has_icon?: boolean
  /** Declared routes the gateway serves only under /{key}, as "METHOD /path". */
  skipped_routes?: string[]
  /** Set when the upload put this version into service. */
  pricing_issues?: ModelPricingIssue[]
  /** The request processing stage hooks, in request order. */
  transform_hooks?: string[] | null
}
```

### TaskPluginDryRunRequest — src/features/task-plugins/types.ts:300

```ts
export type TaskPluginDryRunRequest = {
  hook: string
  member?: string
  args: unknown[]
}
```

### TaskPluginInfo — src/features/usage-logs/types.ts:452

```ts
export interface TaskPluginInfo {
  key: string
  name: string
  version?: string
  author?: TaskPluginAuthor
}
```

### TaskPluginListItem — src/features/task-plugins/types.ts:243

```ts
export type TaskPluginListItem = TaskPluginParts & {
  meta: TaskPluginMeta
  source: 'factory' | 'override' | 'override_over_factory'
  enabled: boolean
  active: boolean
  source_hash: string
  has_icon?: boolean
  remark: string
  runtime_status:
    | 'registered'
    | 'compile_failed'
    | 'disabled'
    | 'disabled_fallback'
    | 'not_registered'
  runtime_error?: string
  factory_meta?: TaskPluginMeta
  channel_count: number
  in_flight_count: number
  /** Declared routes the gateway serves only under /{key}, as "METHOD /path". */
  skipped_routes?: string[]
  /** The request processing stage hooks, in request order. */
  transform_hooks?: string[] | null
}
```

### TaskPluginMeta — src/features/task-plugins/types.ts:58

```ts
export type TaskPluginMeta = {
  sortPriority?: number
  website?: string
  apiVersion: number
  key: string
  name: string
  /** The name in other languages; `name` is the fallback. */
  name_i18n?: LocalizedTextValue
  icon?: string
  description?: Record<string, string>
  version: string
  author: {
    name: string
    url?: string
  }
  baseUrl?: string
  channelTypes?: number[] | null
  models: string[] | null
  fetchMode: string
  routes?: TaskPluginRoute[]
  protocols?: TaskPluginProtocolClaim[]
  relay?: TaskPluginRelayRoute[]
  usageSchema?: BillingUsageSchema
  usageProfiles?: {
    models: string[]
    schema: BillingUsageSchema
    examples?: BillingUsageExample[]
  }[]
  /** The schema of a request processing instance's config. */
  configSchema?: RequestPluginConfigSchema
  /** The models and channel types a request processing plugin is made for. */
  scope?: { models?: string[] | null; channelTypes?: number[] | null } | null
}
```

### TaskPluginOption — src/features/channels/api.ts:94

```ts
export type TaskPluginOption = {
  sortPriority?: number
  website?: string
  key: string
  name: string
  /** The name in other languages; `name` is the fallback. */
  name_i18n?: LocalizedTextValue | null
  description?: Record<string, string> | null
  icon?: string
  hasIcon?: boolean
  baseUrl?: string
  models: string[]
  channelTypes?: number[] | null
  upstreams?: string[] | null
  /** The plugin can submit tasks. */
  task?: boolean
  /** The plugin serves relay routes. */
  provider?: boolean
  /** The plugin logs in to get its credentials; task-only plugins can too. */
  login?: boolean
  refresh?: boolean
  /** The plugin processes requests; a plugin with only this part has no channel. */
  transform?: boolean
  /** A failure of the plugin is skipped instead of refusing the request. */
  optional?: boolean
  /** The request processing stages the plugin runs at. */
  transform_hooks?: string[] | null
  /** The models and channel types the plugin is made for, if it names them. */
  scope?: { models?: string[] | null; channelTypes?: number[] | null } | null
  configSchema?: RequestPluginConfigSchema
  /** Requests the plugin offers for trying it out. */
  samples?: RequestPluginSample[] | null
  /** The settings a channel of the plugin takes, kept in its settings. */
  channelConfig?: RequestPluginConfigSchema | null
  /** The format of a channel key line, shown on the key field. */
  keyHint?: LocalizedTextValue | null
  /** The plugin checks typed-in keys when the channel is saved. */
  checkKey?: boolean
  /** The plugin can query the channel balance. */
  balance?: boolean
  /** The client paths of the plugin's relay routes. */
  relayPaths?: string[] | null
  /** The relay routes a channel of the plugin can switch on or off. */
  relayRoutes?: PluginRelayRoute[] | null
  /** A channel of the plugin can serve the Responses WebSocket. */
  responsesWebsocket?: boolean
}
```

### TaskPluginParts — src/features/task-plugins/types.ts:234

```ts
export type TaskPluginParts = {
  task?: boolean
  provider?: boolean
  login?: boolean
  refresh?: boolean
  /** The plugin exports request processing stage hooks. */
  transform?: boolean
}
```

### TaskPluginPricingNotice — src/features/task-plugins/types.ts:290

```ts
export type TaskPluginPricingNotice = {
  pricing_issues?: ModelPricingIssue[] | null
} | null
```

### TaskPluginProtocolClaim — src/features/task-plugins/types.ts:27

```ts
export type TaskPluginProtocolClaim =
  | string
  | {
      name: string
      models?: string[]
      supports?: ('stream' | 'sync' | 'background')[]
    }
```

### TaskPluginRecord — src/features/task-plugins/types.ts:216

```ts
export type TaskPluginRecord = {
  id: number
  key: string
  api_version: number
  version: string
  source: string
  source_hash: string
  enabled: boolean
  active: boolean
  created_at: number
  remark: string
}
```

### TaskPluginRelayRoute — src/features/task-plugins/types.ts:51

```ts
export type TaskPluginRelayRoute = {
  incoming_path: string
  upstream_path: string
  converter?: string
  models?: string[]
}
```

### TaskPluginRoute — src/features/task-plugins/types.ts:40

```ts
export type TaskPluginRoute = {
  method: string
  path: string
  type: 'submit' | 'query' | 'dynamic'
  models?: string[]
}
```

### TaskPluginRuntimeInfo — src/features/usage-logs/types.ts:464

```ts
export interface TaskPluginRuntimeInfo {
  key: string
  version: string
  api_version: number
  generation: number
}
```

### TelegramAuthorization — src/features/auth/lib/telegram-login.ts:19

```ts
export type TelegramAuthorization = {
  id: string | number
  auth_date: string | number
  hash: string
  first_name?: string
  last_name?: string
  username?: string
  photo_url?: string
  lang?: string
}
```

### TelegramBindFlow — src/features/profile/api.ts:218

```ts
export interface TelegramBindFlow {
  flow_token: string
  callback_url: string
  expires_at: number
}
```

### TestResult — src/features/channels/components/dialogs/channel-test-dialog.tsx:115

```ts
type TestResult = {
  status: TestStatus
  responseTime?: number
  completedAt?: number
  error?: string
  errorCode?: string
}
```

### TestResult — src/features/system-settings/types.ts:476

```ts
export type TestResult = {
  name: string
  status: 'success' | 'error'
  error?: string
}
```

### TestStatus — src/features/channels/components/dialogs/channel-test-dialog.tsx:113

```ts
type TestStatus = 'idle' | 'testing' | 'success' | 'error'
```

### TokenAutoGroupsConfig — src/features/keys/types.ts:105

```ts
export interface TokenAutoGroupsConfig {
  groups: string[]
  max_count: number
}
```

### TopupInfo — src/features/wallet/types.ts:122

```ts
export interface TopupInfo {
  /** Whether online topup is enabled */
  enable_online_topup: boolean
  /** Whether Stripe topup is enabled */
  enable_stripe_topup: boolean
  /** Available payment methods */
  pay_methods: PaymentMethod[]
  /** Minimum topup amount for online topup */
  min_topup: number
  /** Minimum topup amount for Stripe */
  stripe_min_topup: number
  /** Preset amount options */
  amount_options: number[]
  /** Discount rates by amount */
  discount: Record<number, number>
  /** Optional topup link for purchasing codes */
  topup_link?: string
  /** Whether Creem topup is enabled */
  enable_creem_topup?: boolean
  /** Available Creem products */
  creem_products?: CreemProduct[]
  /** Whether Waffo topup is enabled */
  enable_waffo_topup?: boolean
  /** Available Waffo payment methods */
  waffo_pay_methods?: WaffoPayMethod[]
  /** Minimum topup amount for Waffo */
  waffo_min_topup?: number
  /** Whether Waffo Pancake topup is enabled */
  enable_waffo_pancake_topup?: boolean
  /** Minimum topup amount for Waffo Pancake */
  waffo_pancake_min_topup?: number
  /** Whether redemption code usage is enabled */
  enable_redemption?: boolean
  /** Whether compliance confirmation has been completed */
  payment_compliance_confirmed?: boolean
  /** Current compliance terms version */
  payment_compliance_terms_version?: string
}
```

### TopupInfoResponse — src/features/wallet/types.ts:35

```ts
export type TopupInfoResponse = ApiResponse<TopupInfo>
```

### TopupRecord — src/features/wallet/types.ts:255

```ts
export interface TopupRecord {
  /** Record ID */
  id: number
  /** User ID */
  user_id: number
  /** Topup amount (quota) */
  amount: number
  /** Payment amount (actual money paid) */
  money: number
  /** Trade/order number */
  trade_no: string
  /** Payment method type */
  payment_method: string
  /** Creation timestamp */
  create_time: number
  /** Completion timestamp */
  complete_time?: number
  /** Payment status */
  status: TopupStatus
}
```

### TopupStatus — src/features/wallet/types.ts:250

```ts
export type TopupStatus = 'success' | 'pending' | 'expired'
```

### TwoFAPayload — src/features/auth/types.ts:34

```ts
export interface TwoFAPayload {
  code: string
  flow_token: string
}
```

### TwoFASetupData — src/features/security/api.ts:177

```ts
export interface TwoFASetupData {
  secret: string
  qr_code_data: string
  backup_codes: string[]
  flow_token: string
  expires_at: number
}
```

### TwoFAStatus — src/features/profile/types.ts:189

```ts
export interface TwoFAStatus {
  enabled: boolean
  locked: boolean
  backup_codes_remaining: number
}
```

### UpdateOptionRequest — src/features/system-settings/types.ts:32

```ts
export type UpdateOptionRequest = {
  key: string
  value: string | boolean | number
}
```

### UpdateOptionResponse — src/features/system-settings/types.ts:37

```ts
export type UpdateOptionResponse = {
  success: boolean
  message: string
}
```

### UpdatePasskeyDomainsRequest — src/features/system-settings/types.ts:55

```ts
export interface UpdatePasskeyDomainsRequest {
  rp_id: string
  legacy_rp_ids: string
  origins: string
  preview: boolean
  removal_confirmation?: string
}
```

### UpdatePasskeyDomainsResponse — src/features/system-settings/types.ts:63

```ts
export interface UpdatePasskeyDomainsResponse extends UpdateOptionResponse {
  code?: string
  data: PasskeyDomainChange
}
```

### UpdateUserRequest — src/features/profile/types.ts:134

```ts
export interface UpdateUserRequest {
  display_name?: string
  password?: string
  original_password?: string
}
```

### UpdateUserSettingsRequest — src/features/profile/types.ts:156

```ts
export interface UpdateUserSettingsRequest {
  notify_type?: string
  quota_warning_threshold?: number
  quota_warning_enabled?: boolean
  webhook_url?: string
  webhook_secret?: string
  notification_email?: string
  bark_url?: string
  gotify_url?: string
  gotify_token?: string
  gotify_priority?: number
  accept_unset_model_ratio_model?: boolean
  record_ip_log?: boolean
  upstream_model_update_notify_enabled?: boolean
  channel_notify_enabled?: boolean
}
```

### UpstreamChannel — src/features/system-settings/types.ts:420

```ts
export type UpstreamChannel = {
  id: number
  name: string
  base_url: string
  status: number
  type?: number
}
```

### UpstreamChannelsResponse — src/features/system-settings/types.ts:457

```ts
export type UpstreamChannelsResponse = {
  success: boolean
  message: string
  data: UpstreamChannel[]
}
```

### UpstreamConfig — src/features/system-settings/types.ts:463

```ts
export type UpstreamConfig = {
  id: number
  name: string
  base_url: string
  endpoint: string
}
```

### UpstreamRatiosResponse — src/features/system-settings/types.ts:482

```ts
export type UpstreamRatiosResponse = {
  success: boolean
  message: string
  data: {
    differences: DifferencesMap
    prices: PricingSyncModels
    test_results: TestResult[]
  }
}
```

### UpstreamUpdateChannel — src/features/channels/hooks/use-channel-upstream-updates.ts:37

```ts
type UpstreamUpdateChannel = { id: number; name?: string }
```

### UpstreamUpdateResponse — src/features/channels/hooks/use-channel-upstream-updates.ts:46

```ts
type UpstreamUpdateResponse<T> = {
  success: boolean
  message?: string
  data?: T
}
```

### UptimeGroupResult — src/features/dashboard/types.ts:180

```ts
export interface UptimeGroupResult {
  categoryName: string
  monitors: UptimeMonitor[]
}
```

### UptimeMonitor — src/features/dashboard/types.ts:173

```ts
export interface UptimeMonitor {
  name: string
  uptime: number
  status: number
  group?: string
}
```

### UsageLog — src/features/usage-logs/data/schema.ts:50

```ts
export type UsageLog = z.infer<typeof usageLogSchema>
```

### User — src/features/users/types.ts:66

```ts
export type User = z.infer<typeof userSchema>
```

### UserFormData — src/features/users/types.ts:120

```ts
export interface UserFormData {
  username: string
  display_name: string
  password?: string
  role?: number // Only used when creating user
  quota?: number // Only used when updating user
  group?: string // Only used when updating user
  remark?: string // Only used when updating user
  admin_permissions?: AdminPermissionMatrix
}
```

### UserInfo — src/features/usage-logs/types.ts:607

```ts
export interface UserInfo {
  id: number
  username: string
  display_name?: string
  quota: number
  used_quota: number
  request_count: number
  group?: string
  aff_code?: string
  aff_count?: number
  aff_quota?: number
  remark?: string
}
```

### UserPermissions — src/stores/auth-store.ts:24

```ts
export type UserPermissions = {
  sidebar_settings?: boolean
  sidebar_modules?: Record<string, unknown>
  admin_permissions?: AdminCapabilities
}
```

### UserProfile — src/features/profile/types.ts:37

```ts
export interface UserProfile {
  has_password?: boolean
  permissions?: UserPermissions
  /** User ID */
  id: number
  /** Username */
  username: string
  /** Display name */
  display_name: string
  /** User role (1=普通用户, 10=管理员, 100=超级管理员) */
  role: number
  /** Email address */
  email?: string
  /** User group */
  group: string
  /** Current quota balance */
  quota: number
  /** Total used quota */
  used_quota: number
  /** Total request count */
  request_count: number
  /** Account status (1=启用, 2=禁用, 3=待审核, 4=已删除) */
  status: number
  /** Access token (system token) */
  access_token?: string
  /** Affiliate code */
  aff_code?: string
  /** Number of successful affiliate invites */
  aff_count: number
  /** Affiliate quota (pending rewards) */
  aff_quota: number
  /** Total affiliate quota earned (historical) */
  aff_history_quota: number
  /** Invite user ID */
  invite_user_id?: number
  /** Account creation timestamp */
  created_time: number
  /** User settings (JSON string) */
  setting?: string
  /** WeChat ID (OAuth) */
  wechat_id?: string
  /** GitHub ID (OAuth) */
  github_id?: string
  /** Discord ID (OAuth) */
  discord_id?: string
  /** OIDC ID (OAuth) */
  oidc_id?: string
  /** Telegram ID (OAuth) */
  telegram_id?: string
  /** LinuxDO ID (OAuth) */
  linux_do_id?: string
}
```

### UserSortBy — src/features/users/types.ts:81

```ts
export type UserSortBy =
  | 'id'
  | 'username'
  | 'quota'
  | 'group'
  | 'created_at'
  | 'last_login_at'
```

### UserSortOrder — src/features/users/types.ts:89

```ts
export type UserSortOrder = 'asc' | 'desc'
```

### UserSubscription — src/features/subscriptions/types.ts:72

```ts
export type UserSubscription = z.infer<typeof userSubscriptionSchema>
```

### UserSubscriptionRecord — src/features/subscriptions/types.ts:74

```ts
export interface UserSubscriptionRecord {
  subscription: UserSubscription
}
```

### Vendor — src/features/models/types.ts:82

```ts
export interface Vendor {
  model_count?: number
  version?: string
  id: number
  name: string
  description?: string
  icon?: string
  status: number
  created_time: number
  updated_time: number
}
```

### VendorOperation — src/features/models/vendor-api.ts:28

```ts
export type VendorOperation = {
  action: 'assign' | 'merge' | 'delete'
  vendor_ids?: number[]
  model_ids?: number[]
  target_vendor_id?: number
  expected_version?: string
}
```

### VendorOperationPreview — src/features/models/vendor-api.ts:35

```ts
export type VendorOperationPreview = {
  action: VendorOperation['action']
  sources: Vendor[]
  target: Vendor | null
  models: Array<
    Pick<
      Model,
      'id' | 'model_name' | 'name_rule' | 'vendor_id' | 'updated_time'
    > & { vendor_name: string }
  >
  version: string
}
```

### VendorOperationResult — src/features/models/vendor-api.ts:47

```ts
export type VendorOperationResult = {
  updated_models: number[]
  deleted_vendors: number[]
}
```

### VendorRanking — src/features/rankings/types.ts:57

```ts
export type VendorRanking = {
  rank: number
  vendor: string
  vendor_icon?: string
  total_tokens: number
  share: number
  growth_pct: number
  /** Number of distinct models from this vendor with traffic. */
  models_count: number
  /** Top model from this vendor in the period. */
  top_model: string
}
```

### VendorSharePoint — src/features/rankings/types.ts:110

```ts
export type VendorSharePoint = {
  ts: string
  label: string
  vendor: string
  share: number
  tokens: number
}
```

### VendorShareSeries — src/features/rankings/types.ts:118

```ts
export type VendorShareSeries = {
  /** Flat points ready for VChart, ordered oldest → newest. */
  points: VendorSharePoint[]
  /** Vendors that appear in the series, sorted by aggregate tokens desc. */
  vendors: Array<{ name: string; total: number; share: number }>
  buckets: number
}
```

### VerificationInput — src/features/auth/secure-verification/types.ts:119

```ts
export type VerificationInput =
  | { method: '2fa'; code: string }
  | { method: 'password'; password: string }
  | { method: 'passkey'; rpID?: string }
  | { method: 'oauth'; provider: string }
  | { method: 'session' }
```

### VerificationMethod — src/features/auth/secure-verification/types.ts:21

```ts
export type VerificationMethod =
  | '2fa'
  | 'passkey'
  | 'password'
  | 'oauth'
  | 'session'
```

### VerificationOperation — src/features/auth/secure-verification/types.ts:53

```ts
export type VerificationOperation =
  | { scope: 'channel.key.read'; context: { channel_id: number } }
  | {
      scope: 'account.binding.bind'
      context: { provider: string; email?: string; code?: string }
    }
  | { scope: 'account.binding.unbind'; context: { provider_id: number } }
  | { scope: 'admin.user.create'; context: { role: number } }
  | {
      scope:
        | 'admin.user.update'
        | 'admin.user.delete'
        | 'admin.user.passkey.reset'
        | 'admin.user.2fa.disable'
      context: { user_id: number }
    }
  | {
      scope: 'admin.user.manage'
      context: { user_id: number; action: AdminUserManageAction }
    }
  | {
      scope: 'admin.user.binding.clear'
      context:
        | { user_id: number; binding_type: string }
        | { user_id: number; provider_id: number }
    }
  | {
      scope: 'access_token.generate'
      context: { scopes: string[]; expires_at: number }
    }
  | {
      scope: 'access_token.update'
      context: { token_id: number; scopes: string[] }
    }
  | {
      scope: 'access_token.revoke'
      context: { token_id: number } | { legacy: true }
    }
  | {
      scope: Exclude<
        SecurityProofScope,
        | 'channel.key.read'
        | 'account.binding.bind'
        | 'account.binding.unbind'
        | 'access_token.generate'
        | 'access_token.update'
        | 'access_token.revoke'
        | `admin.user.${string}`
      >
      context?: Record<string, never>
    }
```

### VerificationRequirements — src/features/auth/secure-verification/types.ts:112

```ts
export interface VerificationRequirements {
  scope: SecurityProofScope | 'auth.login'
  methods: { method: VerificationMethod; available: boolean; reason?: string }[]
  oauth_providers: { slug: string; name: string }[]
  password_encryption_enabled: boolean
}
```

### WaffoPancakePaymentRequest — src/features/wallet/types.ts:202

```ts
export interface WaffoPancakePaymentRequest {
  /** Topup amount */
  amount: number
}
```

### WaffoPancakePaymentResponse — src/features/wallet/types.ts:48

```ts
export type WaffoPancakePaymentResponse = ApiResponse<
  | {
      checkout_url?: string
      session_id?: string
      expires_at?: number | string
      order_id?: string
      // Self-service session token + expiry — surfaced by the backend so
      // future flows (refund / cancel from new-api's own UI) can use them
      // without re-issuing checkout. Not consumed by the current handler.
      token?: string
      token_expires_at?: number | string
    }
  | string
>
```

### WaffoPayMethod — src/features/wallet/types.ts:108

```ts
export interface WaffoPayMethod {
  /** Display name of payment method */
  name: string
  /** Optional icon path */
  icon?: string
  /** Waffo pay method type */
  payMethodType?: string
  /** Waffo pay method name */
  payMethodName?: string
}
```

### WaffoPaymentRequest — src/features/wallet/types.ts:192

```ts
export interface WaffoPaymentRequest {
  /** Topup amount */
  amount: number
  /** Optional server-side Waffo payment method index */
  pay_method_index?: number
}
```

### WaffoPaymentResponse — src/features/wallet/types.ts:45

```ts
export type WaffoPaymentResponse = ApiResponse<
  { payment_url?: string } | string
>
```

### apiKeySchema — src/features/keys/types.ts:25

```ts
apiKeySchema = z.object({
  id: z.number(),
  name: z.string(),
  key: z.string(),
  status: z.number(), // 1: enabled, 2: disabled, 3: expired, 4: exhausted
  remain_quota: z.number(),
  used_quota: z.number(),
  unlimited_quota: z.boolean(),
  expired_time: z.number(), // -1 for never expires
  created_time: z.number(),
  accessed_time: z.number(),
  group: z.string().nullish().default(''),
  auto_groups: z.array(z.string()).nullish().default(null),
  cross_group_retry: z
    .preprocess((v) => {
      if (v === 1) return true
      if (v === 0) return false
      return v
    }, z.boolean())
    .optional()
    .default(false),
  default_model: z.string().optional(),
  last_used_model: z.string().optional(),
  last_model_used_at: z.number().optional(),
  model_limits_enabled: z.boolean(),
  model_limits: z.string().nullish().default(''),
  allow_ips: z.string().nullish().default(''),
  allow_user_quota_query: z.boolean().optional().default(false),
})
```

### channelBalanceDetailSchema — src/features/channels/types.ts:57

```ts
channelBalanceDetailSchema = channelBalanceResultSchema.extend({
  /** The balance of each key of a multi-key channel, by key index. */
  keys: z.record(z.string(), channelBalanceResultSchema).nullish(),
})
```

### channelBalanceResultSchema — src/features/channels/types.ts:47

```ts
channelBalanceResultSchema = z.object({
  /** In `currency`; null when the upstream reports only windows. */
  amount: z.number().nullish(),
  currency: z.string().nullish(),
  unlimited: z.boolean().nullish(),
  windows: z.array(channelBalanceWindowSchema).nullish(),
  /** The last failed query, kept beside the last good result. */
  error: z.string().nullish(),
})
```

### channelInfoSchema — src/features/channels/types.ts:25

```ts
channelInfoSchema = z.object({
  is_multi_key: z.boolean().default(false),
  multi_key_size: z.number().default(0),
  multi_key_status_list: z.record(z.string(), z.number()).optional(),
  multi_key_disabled_reason: z.record(z.string(), z.string()).optional(),
  multi_key_disabled_time: z.record(z.string(), z.number()).optional(),
  multi_key_polling_index: z.number().default(0),
  multi_key_mode: z.enum(['random', 'polling']).default('random'),
})
```

### channelSchema — src/features/channels/types.ts:66

```ts
channelSchema = z.object({
  id: z.number(),
  type: z.number(),
  key: z.string(),
  openai_organization: z.string().nullish(),
  test_model: z.string().nullish(),
  status: z.number(), // 1: enabled, 0: manual disabled, 2: auto disabled
  name: z.string(),
  weight: z.number().nullish(),
  created_time: z.number(),
  test_time: z.number(),
  response_time: z.number(), // in milliseconds
  base_url: z.string().nullish(),
  other: z.string().default(''),
  balance: z.number().default(0), // in USD
  balance_updated_time: z.number(),
  balance_detail: channelBalanceDetailSchema.nullish(),
  models: z.string().default(''),
  group: z.string().default('default'),
  used_quota: z.number().default(0),
  model_mapping: z.string().nullish(),
  status_code_mapping: z.string().nullish(),
  priority: z.number().nullish(),
  auto_ban: z.number().nullish(),
  other_info: z.string().default(''),
  tag: z.string().nullish(),
  setting: z.string().nullish(),
  param_override: z.string().nullish(),
  header_override: z.string().nullish(),
  remark: z.string().default(''),
  max_input_tokens: z.number().default(0),
  channel_info: channelInfoSchema.default({
    is_multi_key: false,
    multi_key_size: 0,
    multi_key_polling_index: 0,
    multi_key_mode: 'random',
  }),
  settings: z.string().default('{}'), // other_settings JSON
})
```

### modelCapabilitySchema — src/features/models/types.ts:38

```ts
modelCapabilitySchema = z.enum(
  [
    'text_generation',
    'image_understanding',
    'image_generation',
    'video_understanding',
    'video_generation',
    'speech_recognition',
    'speech_generation',
  ],
  { error: 'Invalid model capabilities' }
)
```

### redemptionSchema — src/features/redemption-codes/types.ts:25

```ts
redemptionSchema = z.object({
  id: z.number(),
  user_id: z.number(),
  name: z.string(),
  key: z.string(),
  status: z.number(), // 1: enabled, 2: disabled, 3: used
  quota: z.number(),
  created_time: z.number(),
  redeemed_time: z.number(),
  expired_time: z.number(), // 0 for never expires
  used_user_id: z.number(),
})
```

### schema — src/features/keys/components/api-keys-mutate-drawer.tsx:206

```ts
schema = useMemo(
    () => getApiKeyFormSchema(t, maxAutoGroups),
    [t, maxAutoGroups]
  )
```

### schema — src/features/models/components/dialogs/create-deployment-drawer.tsx:79

```ts
schema = z.object({
  resource_private_name: z.string().min(1),
  image_url: z.string().min(1),
  traffic_port: z.coerce.number().int().min(1).max(65535),
  hardware_id: z.string().min(1),
  gpus_per_container: z.coerce.number().int().min(1),
  location_ids: z.array(z.string()).min(1),
  replica_count: z.coerce.number().int().min(1),
  duration_hours: z.coerce.number().int().min(1),
  // Advanced
  env_json: z.string().optional(),
  secret_env_json: z.string().optional(),
  entrypoint: z.string().optional(),
  args: z.string().optional(),
  registry_username: z.string().optional(),
  registry_secret: z.string().optional(),
  currency: z.string().optional(),
})
```

### schema — src/features/models/components/dialogs/update-config-dialog.tsx:51

```ts
schema = z.object({
  image_url: z.string().optional(),
  traffic_port: z.coerce.number().int().min(1).max(65535).optional(),
  entrypoint: z.string().optional(),
  args: z.string().optional(),
  command: z.string().optional(),
  registry_username: z.string().optional(),
  registry_secret: z.string().optional(),
  env_json: z.string().optional(),
  secret_env_json: z.string().optional(),
})
```

### schema — src/features/pricing/lib/dynamic-price.ts:620

```ts
schema = model.billing_usage_schema
```

### schema — src/features/subscriptions/components/subscriptions-mutate-drawer.tsx:111

```ts
schema = getPlanFormSchema(t)
```

### schema — src/features/system-settings/general/checkin-settings-section.tsx:46

```ts
schema = z.object({
  enabled: z.boolean(),
  minQuota: z.coerce.number().int().min(0),
  maxQuota: z.coerce.number().int().min(0),
})
```

### schema — src/features/system-settings/integrations/ionet-deployment-settings-section.tsx:51

```ts
schema = z.object({
  enabled: z.boolean(),
  apiKey: z.string().optional(),
})
```

### schema — src/features/system-settings/models/claude-settings-card.tsx:54

```ts
schema = z.object({
  claude: z.object({
    model_headers_settings: z.string().superRefine((value, ctx) => {
      const result = validateJsonString(value)
      if (!result.valid) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: result.message || 'Invalid JSON',
        })
      }
    }),
    default_max_tokens: z.string().superRefine((value, ctx) => {
      const result = validateJsonString(value)
      if (!result.valid) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: result.message || 'Invalid JSON',
        })
      }
    }),
    thinking_adapter_enabled: z.boolean(),
    thinking_adapter_budget_tokens_percentage: z.coerce
      .number()
      .min(0.1, { message: 'Must be at least 0.1' })
      .max(1, { message: 'Must be 1 or less' }),
  }),
})
```

### schema — src/features/system-settings/models/gemini-settings-card.tsx:54

```ts
schema = z.object({
  gemini: z.object({
    safety_settings: z.string().superRefine((value, ctx) => {
      const result = validateJsonString(value)
      if (!result.valid) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: result.message || 'Invalid JSON',
        })
      }
    }),
    version_settings: z.string().superRefine((value, ctx) => {
      const result = validateJsonString(value)
      if (!result.valid) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: result.message || 'Invalid JSON',
        })
      }
    }),
    supported_imagine_models: z.string().superRefine((value, ctx) => {
      const result = validateJsonString(value, {
        predicate: (parsed) =>
          Array.isArray(parsed) &&
          parsed.every((item) => typeof item === 'string'),
        predicateMessage: 'Expected a JSON array of model identifiers',
      })
      if (!result.valid) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: result.message || 'Invalid JSON array',
        })
      }
    }),
    thinking_adapter_enabled: z.boolean(),
    thinking_adapter_budget_tokens_percentage: z.coerce
      .number()
      .min(0.002, { message: 'Must be at least 0.002' })
      .max(1, { message: 'Must be 1 or less' }),
    function_call_thought_signature_enabled: z.boolean(),
    remove_function_response_id_enabled: z.boolean(),
  }),
})
```

### schema — src/features/system-settings/models/global-settings-card.tsx:90

```ts
schema = z.object({
  global: z.object({
    pass_through_request_enabled: z.boolean(),
    thinking_model_blacklist: jsonString,
    chat_completions_to_responses_policy: jsonString,
  }),
  general_setting: z.object({
    ping_interval_enabled: z.boolean(),
    ping_interval_seconds: z.coerce.number().min(1),
  }),
})
```

### schema — src/features/system-settings/models/model-pricing-sheet.tsx:413

```ts
schema = taskUsageSchema
```

### schema — src/features/system-settings/request-policies/routing-section.tsx:68

```ts
schema = useMemo(() => createRoutingPolicySchema(t), [t])
```

### subscriptionPlanSchema — src/features/subscriptions/types.ts:25

```ts
subscriptionPlanSchema = z.object({
  id: z.number(),
  title: z.string(),
  subtitle: z.string().optional(),
  price_amount: z.number(),
  currency: z.string().default('USD'),
  duration_unit: z.enum(['year', 'month', 'day', 'hour', 'custom']),
  duration_value: z.number(),
  custom_seconds: z.number().optional(),
  quota_reset_period: z.enum(['never', 'daily', 'weekly', 'monthly', 'custom']),
  quota_reset_custom_seconds: z.number().optional(),
  enabled: z.boolean(),
  sort_order: z.number(),
  allow_balance_pay: z.boolean().optional().default(true),
  allow_wallet_overflow: z.boolean().optional().default(true),
  max_purchase_per_user: z.number(),
  total_amount: z.number(),
  upgrade_group: z.string().optional(),
  downgrade_group: z.string().optional(),
  stripe_price_id: z.string().optional(),
  creem_product_id: z.string().optional(),
  waffo_pancake_product_id: z.string().optional(),
})
```

### taskUsageSchema — src/features/system-settings/models/model-pricing-sheet.tsx:333

```ts
taskUsageSchema =
    usageSchema ??
    pluginVariants?.find((variant) => !variant.stale)?.usage_schema ??
    usageSchemaByModel.get(watchedValues.name.trim())
```

### usageLogSchema — src/features/usage-logs/data/schema.ts:26

```ts
usageLogSchema = z.object({
  id: z.number(),
  user_id: z.number(),
  created_at: z.number(),
  type: z.number(),
  content: z.string(),
  username: z.string().default(''),
  token_name: z.string().default(''),
  model_name: z.string().default(''),
  quota: z.number().default(0),
  prompt_tokens: z.number().default(0),
  completion_tokens: z.number().default(0),
  use_time: z.number().default(0),
  is_stream: z.boolean().default(false),
  channel: z.number().default(0),
  channel_name: z.string().nullish().default(''),
  token_id: z.number().default(0),
  group: z.string().default(''),
  ip: z.string().default(''),
  other: z.string().default(''),
  request_id: z.string().default(''),
  upstream_request_id: z.string().default(''),
})
```

### usageSchema — src/features/system-settings/models/task-pricing-matrix.tsx:189

```ts
usageSchema = Object.fromEntries([
    ...props.enumFields,
    ...props.numberFields,
  ])
```

### usageSchema — src/features/usage-logs/components/columns/common-logs-columns.tsx:833

```ts
usageSchema = pluginUsageSchema(
            pricingData.models.find(
              (model) => model.model_name === log.model_name
            ),
            other?.admin_info?.task_plugin?.key
          )
```

### userRoleSchema — src/features/users/types.ts:32

```ts
userRoleSchema = z.number()
```

### userSchema — src/features/users/types.ts:35

```ts
userSchema = z.object({
  id: z.number(),
  username: z.string(),
  display_name: z.string(),
  password: z.string().optional(),
  github_id: z.string().optional(),
  oidc_id: z.string().optional(),
  wechat_id: z.string().optional(),
  telegram_id: z.string().optional(),
  email: z.string().optional(),
  quota: z.number(),
  used_quota: z.number(),
  request_count: z.number(),
  group: z.string(),
  aff_code: z.string().optional(),
  aff_count: z.number().optional(),
  aff_quota: z.number().optional(),
  aff_history_quota: z.number().optional(),
  inviter_id: z.number().optional(),
  linux_do_id: z.string().optional(),
  status: userStatusSchema,
  role: userRoleSchema,
  created_at: z.number().optional(),
  updated_at: z.number().optional(),
  last_login_at: z.number().optional(),
  DeletedAt: z.any().nullable().optional(),
  remark: z.string().optional(),
  admin_permissions: z
    .record(z.string(), z.record(z.string(), z.boolean()))
    .optional(),
})
```

### userStatusSchema — src/features/users/types.ts:28

```ts
userStatusSchema = z.number()
```

### userSubscriptionSchema — src/features/subscriptions/types.ts:59

```ts
userSubscriptionSchema = z.object({
  id: z.number(),
  user_id: z.number(),
  plan_id: z.number(),
  status: z.string(),
  source: z.string().optional(),
  start_time: z.number(),
  end_time: z.number(),
  amount_total: z.number(),
  amount_used: z.number(),
  next_reset_time: z.number().optional(),
})
```
