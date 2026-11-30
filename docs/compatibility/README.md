# Go 路由声明基线

固定来源 commit：`f7561205e2b0da1ce72b885cd917b8baf07ffac0`。机器清单见 [go-router-routes.json](go-router-routes.json)，词法解释器见 [audit-go-router.mjs](../../scripts/audit-go-router.mjs)，边界回归见 [audit-go-router.test.mjs](audit-go-router.test.mjs)。这是一份路由**注册声明**盘点，不证明 Go 当前运行态可访问、处理器已实现、Nest 行为兼容或业务完成；不提供完成率。

扫描 `router/` 的全部 11 个生产 `.go` 文件，排除 `_test.go`，逐文件记录 SHA256；不执行 Go、初始化插件、访问数据库或发送业务请求。按 `SetRouter` 调用顺序解释 Group/Use、局部 helper 和静态权限表；子组复制创建时的中间件链，后续 Use 只影响后续注册。词法子块隔离变量 shadowing。条件分支保留原条件及位置；条件 Use 对后续组状态造成歧义时单列 unknown，不冒充无条件鉴权。它是有边界的静态解释器，并非完整 Go AST/编译器或控制流证明。

## 可重算命令

在 Nest 仓库根目录，使用 Node24，将 `/path/to/new-api` 替换为固定 Go checkout：

```sh
node --test docs/compatibility/audit-go-router.test.mjs
node scripts/audit-go-router.mjs --go-source /path/to/new-api --expect-commit f7561205e2b0da1ce72b885cd917b8baf07ffac0 --out docs/compatibility/go-router-routes.json
node scripts/audit-go-router.mjs --go-source /path/to/new-api --expect-commit f7561205e2b0da1ce72b885cd917b8baf07ffac0 --out docs/compatibility/go-router-routes.json --check
```

脚本按realpath拒绝将输出写入Go源码树（包括符号链接目标）。生成结果没有时间戳或机器绝对路径；同源码/前端基线可逐字节复算。`--expect-commit` 不符立即失败；`router_dirty` 单独标记工作树偏移，文件 hash 给出实际输入证据。源码更新后需要重新人工审阅未知项和本文样例；不能只换 hash 宣称兼容。

## 清单字段与静态范围

- `routes`：408 条静态声明实例；同一 MJ helper 双挂载、权限表多行会产生多个实例，不能拿源码调用点数量替代它。
- `source`：实际路径文字/权限表行来源；`registration` 是最终 Gin 调用位置；`call_chain` 连接 helper 定义与调用位置。
- `middleware`：注册时有证据的完整 router 链；`auth_evidence` 只是命名鉴权/权限/安全验证中间件筛选，空列表不等于无认证。`inline_middleware_review_required` 提醒检查内联逻辑。
- `path_kind` 保留 literal、命名参数模板、catch-all 模板；`:id`、`:mode`、`*path` 从不展开成实际 URL。`handler_behavior_hint` 对 11 条明确 `RelayNotImplemented` 只作错误处理器标记，其余均未检查实现。
- `conditions` 保留条件/动态循环；不是对条件真假的推断。`unknown` 中 method/path 为 null，保留原表达式、位置、已知外层链和可继续检查的 resolver 位置。
- `registration_sites`：346 个独立 Gin 注册调用点，每个都落到 resolved 或 unknown；该校验只防止解释器静默漏点，不证明所有 Go 注册机制都已理解。

11 个文件的静态声明实例数如下（不含动态展开/兜底）：

| 生产文件 | 声明实例 |
|---|---:|
| `router/api-router.go` | 277 |
| `router/authz-router.go` | 1 |
| `router/channel-router.go` | 50 |
| `router/dashboard.go` | 4 |
| `router/main.go` | 0 |
| `router/plugin-router.go` | 0 |
| `router/relay-router.go` | 68 |
| `router/task-plugin-protocol-router.go` | 0 |
| `router/task-router.go` | 5 |
| `router/video-router.go` | 3 |
| `router/web-router.go` | 0 |

## 与前端 303 模板的关系

前端参考仍是 [frontend-routes.json](frontend-routes.json)。仅用 method 和命名参数归一形状对照，并忽略尾斜线以便发现候选；既不比字段，也不验证调用分支/权限/副作用。303 条 Go 声明有直接同形候选，100 条没有直接同形或参数可替换候选，3 条仅有动态模板候选，2 条 catch-all 不比较；这些都是声明/候选数量，不能当成功能力或缺失实现数量。

三条动态候选必须继续检查前端变量的真实取值：`GET /api/channel/:id/vllm/status`、`GET /api/channel/:id/sglang/status` 对应 `{provider}`；`GET /api/user/groups` 可在纯形状上对应 `{userId}`，但 ID 调用方可能只传数字。清单不把这些候选说成已引用，也不把它们说成前端绝无请求。

`frontend_shape_collisions` 特别保留 `GET /api/models` 与 `GET /api/models/`：Go 前者是 `UserAuth` 的模型列表，后者是 `AdminAuth` 的模型元数据列表。尾斜线归一不能抹去这两个声明、鉴权和语义差异。

## 少量人工验收样例

| 声明模板 | 必须保留的源码证据 |
|---|---|
| `POST /api/channel/:id/key` | channel-router.go:44；AdminAuth→RootAuth→SecureVerificationRequired，以及限流/no-cache；不只是普通渠道权限 |
| `GET /mj/image/:id` | relay-router.go:227 在该组 TokenAuth/Distribute Use 之前；不能把后加鉴权追溯附到它，handler 内部校验另审 |
| `POST /mj/submit/imagine` | 同 helper 的后续注册包含 TokenAuth/Distribute |
| `POST /:mode/mj/submit/imagine` | 保留 :mode 参数模板和第二个 helper 挂载调用链，不假定 mode 枚举 |
| `GET /v1/responses` | 在 ModelRequestRateLimit Use 之前，是 ResponsesWebSocket 处理器；不能拿 POST Responses 代替它 |
| `POST /v1/tasks/:key` | TokenAuth/PrepareTaskPluginSubmit/Distribute；GET 同形路由含不同处理器 |
| `POST /v1beta/models/*path` | catch-all 和两个内联分支（countTokens 拒绝、predictLongRunning 插件交接）原样保留；不声称任意 Gemini action 都实现 |
| channelPermissionRoutes 中任一路由 | 保留原表行 + handlePermissionRoute:24 + RequirePermission 的具体 authz 常量；不能丢掉 Casbin 条件 |

## 所有未解析注册入口

下列五项不是“五条具体接口”。任何一项都可能按运行期注册表生成多个入口，或接管任意未匹配请求。必须由后续注册表/插件元数据与运行态盘点补齐，不能用 fallback 的成功/错误响应替代实现。

| 位置 | API | 不确定性与下一步 |
|---|---|---|
| `router/task-plugin-protocol-router.go:21` | `router.Handle(method, operation.Path, handlers...)` | HostProtocols→Operations→Methods 三层动态展开；handler resolver 位于同文件:27，具体协议目录定义在 router 外，尚未求值 |
| `router/plugin-router.go:100` | `engine.Handle(group.Method, group.GinPath, routeHandlers...)` | 插件 RoutingGeneration/manifest 运行期路由；生产 handler resolver 同文件:108，需真实启用插件、method/path/bindings 才能确定 |
| `router/plugin-router.go:352` | `NoMethod` | 动态插件引擎的方法不允许分支；无单一 method/path，不能当功能端点 |
| `router/web-router.go:25` | `NoRoute` | frontendBaseUrl 为空分支；插件分发、前端静态资源与 SPA/RelayNotFound 处理，路径不可枚举 |
| `router/main.go:32` | `NoRoute` | frontendBaseUrl 非空分支；插件分发或重定向，不是确定 API 声明 |

尚未覆盖：router 外 bootstrap 全局中间件；动态 HostProtocols/插件清单及运行期启停；处理器内部鉴权/业务实现/错误状态/输入输出字段；后台 task/定时任务的非 HTTP 行为；Nest 当前注册路由与运行态 OpenAPI 的逐项合同验证。不存在成功能力的推断。

## 没有直接同形前端模板的声明，按协议分组

以下 105 条包括 100 条无候选、3 条动态候选与2条catch-all。只表示当前前端303模板不能直接同形说明这些注册入口；不是 Nest 待实现清单。真实支付 webhook、外部厂商协议、后台自动请求、WebSocket、任务与明确未实现的 Go 入口都在其中。

### console.status

| 方法 | Go模板 | 来源 | 标记 |
|---|---|---|---|
| GET | `/api/status/test` | `router/api-router.go:31` | 无直接候选 |

### identity.oauth

| 方法 | Go模板 | 来源 | 标记 |
|---|---|---|---|
| GET | `/api/oauth/telegram/bind/:flow_token` | `router/api-router.go:59` | 无直接候选 |

### console.ratio_config

| 方法 | Go模板 | 来源 | 标记 |
|---|---|---|---|
| GET | `/api/ratio_config` | `router/api-router.go:62` | 无直接候选 |

### payment.callback

| 方法 | Go模板 | 来源 | 标记 |
|---|---|---|---|
| POST | `/api/stripe/webhook` | `router/api-router.go:64` | 无直接候选 |
| POST | `/api/creem/webhook` | `router/api-router.go:65` | 无直接候选 |
| POST | `/api/waffo/webhook` | `router/api-router.go:66` | 无直接候选 |
| POST | `/api/waffo-pancake/webhook/:env` | `router/api-router.go:69` | 无直接候选 |
| POST | `/api/user/epay/notify` | `router/api-router.go:89` | 无直接候选 |
| GET | `/api/user/epay/notify` | `router/api-router.go:90` | 无直接候选 |
| POST | `/api/subscription/epay/notify` | `router/api-router.go:208` | 无直接候选 |
| GET | `/api/subscription/epay/notify` | `router/api-router.go:209` | 无直接候选 |
| GET | `/api/subscription/epay/return` | `router/api-router.go:210` | 无直接候选 |
| POST | `/api/subscription/epay/return` | `router/api-router.go:211` | 无直接候选 |

### console.user

| 方法 | Go模板 | 来源 | 标记 |
|---|---|---|---|
| GET | `/api/user/groups` | `router/api-router.go:91` | 动态候选，需查变量值 |
| GET | `/api/user/2fa/stats` | `router/api-router.go:171` | 无直接候选 |

### console.subscription

| 方法 | Go模板 | 来源 | 标记 |
|---|---|---|---|
| POST | `/api/subscription/admin/bind` | `router/api-router.go:196` | 无直接候选 |

### console.plugin

| 方法 | Go模板 | 来源 | 标记 |
|---|---|---|---|
| PUT | `/api/plugin/task` | `router/api-router.go:268` | 无直接候选 |
| GET | `/api/plugin/task/runtime/status` | `router/api-router.go:269` | 无直接候选 |

### console.channel

| 方法 | Go模板 | 来源 | 标记 |
|---|---|---|---|
| GET | `/api/channel/:id/vllm/status` | `router/channel-router.go:84` | 动态候选，需查变量值 |
| GET | `/api/channel/:id/sglang/status` | `router/channel-router.go:85` | 动态候选，需查变量值 |
| POST | `/api/channel/ollama/pull` | `router/channel-router.go:95` | 无直接候选 |

### console.usage

| 方法 | Go模板 | 来源 | 标记 |
|---|---|---|---|
| GET | `/api/usage/token/` | `router/api-router.go:315` | 无直接候选 |

### console.log

| 方法 | Go模板 | 来源 | 标记 |
|---|---|---|---|
| GET | `/api/log/search` | `router/api-router.go:338` | 无直接候选 |
| GET | `/api/log/self/search` | `router/api-router.go:342` | 无直接候选 |
| GET | `/api/log/token` | `router/api-router.go:372` | 无直接候选 |

### console.deployments

| 方法 | Go模板 | 来源 | 标记 |
|---|---|---|---|
| POST | `/api/deployments/test-connection` | `router/api-router.go:437` | 无直接候选 |

### legacy.openai.billing

| 方法 | Go模板 | 来源 | 标记 |
|---|---|---|---|
| GET | `/dashboard/billing/subscription` | `router/dashboard.go:18` | 无直接候选 |
| GET | `/v1/dashboard/billing/subscription` | `router/dashboard.go:19` | 无直接候选 |
| GET | `/dashboard/billing/usage` | `router/dashboard.go:20` | 无直接候选 |
| GET | `/v1/dashboard/billing/usage` | `router/dashboard.go:21` | 无直接候选 |

### openai-compatible.relay

| 方法 | Go模板 | 来源 | 标记 |
|---|---|---|---|
| GET | `/v1/project-policy` | `router/relay-router.go:21` | 无直接候选 |
| GET | `/v1/models` | `router/relay-router.go:27` | 无直接候选 |
| GET | `/v1/models/:model` | `router/relay-router.go:38` | 无直接候选 |
| POST | `/v1/messages` | `router/relay-router.go:99` | 无直接候选 |
| POST | `/v1/completions` | `router/relay-router.go:104` | 无直接候选 |
| POST | `/v1/chat/completions` | `router/relay-router.go:107` | 无直接候选 |
| POST | `/v1/responses/compact` | `router/relay-router.go:112` | 无直接候选 |
| POST | `/v1/alpha/search` | `router/relay-router.go:117` | 无直接候选 |
| POST | `/v1/tools/search` | `router/relay-router.go:122` | 无直接候选 |
| POST | `/v1/tools/fetch` | `router/relay-router.go:125` | 无直接候选 |
| POST | `/v1/edits` | `router/relay-router.go:132` | 无直接候选 |
| POST | `/v1/embeddings` | `router/relay-router.go:137` | 无直接候选 |
| POST | `/v1/audio/transcriptions` | `router/relay-router.go:142` | 无直接候选 |
| POST | `/v1/audio/translations` | `router/relay-router.go:145` | 无直接候选 |
| POST | `/v1/audio/speech` | `router/relay-router.go:148` | 无直接候选 |
| POST | `/v1/rerank` | `router/relay-router.go:153` | 无直接候选 |
| POST | `/v1/engines/:model/embeddings` | `router/relay-router.go:158` | 无直接候选 |
| POST | `/v1/models/*path` | `router/relay-router.go:161` | catch-all，未比较 |
| POST | `/v1/moderations` | `router/relay-router.go:166` | 无直接候选 |
| POST | `/v1/images/variations` | `router/relay-router.go:171` | 无直接候选；Go显式NotImplemented |
| GET | `/v1/files` | `router/relay-router.go:172` | 无直接候选；Go显式NotImplemented |
| POST | `/v1/files` | `router/relay-router.go:173` | 无直接候选；Go显式NotImplemented |
| DELETE | `/v1/files/:id` | `router/relay-router.go:174` | 无直接候选；Go显式NotImplemented |
| GET | `/v1/files/:id/content` | `router/relay-router.go:175` | 无直接候选；Go显式NotImplemented |
| POST | `/v1/fine-tunes` | `router/relay-router.go:176` | 无直接候选；Go显式NotImplemented |
| GET | `/v1/fine-tunes` | `router/relay-router.go:177` | 无直接候选；Go显式NotImplemented |
| GET | `/v1/fine-tunes/:id` | `router/relay-router.go:178` | 无直接候选；Go显式NotImplemented |
| POST | `/v1/fine-tunes/:id/cancel` | `router/relay-router.go:179` | 无直接候选；Go显式NotImplemented |
| GET | `/v1/fine-tunes/:id/events` | `router/relay-router.go:180` | 无直接候选；Go显式NotImplemented |
| DELETE | `/v1/models/:model` | `router/relay-router.go:181` | 无直接候选；Go显式NotImplemented |
| POST | `/v1/video/generations` | `router/video-router.go:16` | 无直接候选 |
| GET | `/v1/video/generations/:task_id` | `router/video-router.go:30` | 无直接候选 |
| POST | `/v1/videos/:video_id/remix` | `router/video-router.go:31` | 无直接候选 |

### gemini

| 方法 | Go模板 | 来源 | 标记 |
|---|---|---|---|
| GET | `/v1beta/models` | `router/relay-router.go:52` | 无直接候选 |
| GET | `/v1beta/openai/models` | `router/relay-router.go:61` | 无直接候选 |
| POST | `/v1beta/models/*path` | `router/relay-router.go:220` | catch-all，未比较 |

### openai.http-or-websocket

| 方法 | Go模板 | 来源 | 标记 |
|---|---|---|---|
| GET | `/v1/responses` | `router/relay-router.go:80` | 无直接候选 |
| GET | `/v1/realtime` | `router/relay-router.go:87` | 无直接候选 |

### midjourney

| 方法 | Go模板 | 来源 | 标记 |
|---|---|---|---|
| GET | `/mj/image/:id` | `router/relay-router.go:227` | 无直接候选 |
| POST | `/mj/submit/action` | `router/relay-router.go:230` | 无直接候选 |
| POST | `/mj/submit/shorten` | `router/relay-router.go:231` | 无直接候选 |
| POST | `/mj/submit/modal` | `router/relay-router.go:232` | 无直接候选 |
| POST | `/mj/submit/imagine` | `router/relay-router.go:233` | 无直接候选 |
| POST | `/mj/submit/change` | `router/relay-router.go:234` | 无直接候选 |
| POST | `/mj/submit/simple-change` | `router/relay-router.go:235` | 无直接候选 |
| POST | `/mj/submit/describe` | `router/relay-router.go:236` | 无直接候选 |
| POST | `/mj/submit/blend` | `router/relay-router.go:237` | 无直接候选 |
| POST | `/mj/submit/edits` | `router/relay-router.go:238` | 无直接候选 |
| POST | `/mj/submit/video` | `router/relay-router.go:239` | 无直接候选 |
| GET | `/mj/task/:id/fetch` | `router/relay-router.go:241` | 无直接候选 |
| GET | `/mj/task/:id/image-seed` | `router/relay-router.go:242` | 无直接候选 |
| POST | `/mj/task/list-by-condition` | `router/relay-router.go:243` | 无直接候选 |
| POST | `/mj/insight-face/swap` | `router/relay-router.go:244` | 无直接候选 |
| POST | `/mj/submit/upload-discord-images` | `router/relay-router.go:245` | 无直接候选 |
| GET | `/:mode/mj/image/:id` | `router/relay-router.go:227` | 无直接候选 |
| POST | `/:mode/mj/submit/action` | `router/relay-router.go:230` | 无直接候选 |
| POST | `/:mode/mj/submit/shorten` | `router/relay-router.go:231` | 无直接候选 |
| POST | `/:mode/mj/submit/modal` | `router/relay-router.go:232` | 无直接候选 |
| POST | `/:mode/mj/submit/imagine` | `router/relay-router.go:233` | 无直接候选 |
| POST | `/:mode/mj/submit/change` | `router/relay-router.go:234` | 无直接候选 |
| POST | `/:mode/mj/submit/simple-change` | `router/relay-router.go:235` | 无直接候选 |
| POST | `/:mode/mj/submit/describe` | `router/relay-router.go:236` | 无直接候选 |
| POST | `/:mode/mj/submit/blend` | `router/relay-router.go:237` | 无直接候选 |
| POST | `/:mode/mj/submit/edits` | `router/relay-router.go:238` | 无直接候选 |
| POST | `/:mode/mj/submit/video` | `router/relay-router.go:239` | 无直接候选 |
| GET | `/:mode/mj/task/:id/fetch` | `router/relay-router.go:241` | 无直接候选 |
| GET | `/:mode/mj/task/:id/image-seed` | `router/relay-router.go:242` | 无直接候选 |
| POST | `/:mode/mj/task/list-by-condition` | `router/relay-router.go:243` | 无直接候选 |
| POST | `/:mode/mj/insight-face/swap` | `router/relay-router.go:244` | 无直接候选 |
| POST | `/:mode/mj/submit/upload-discord-images` | `router/relay-router.go:245` | 无直接候选 |

### task.generic

| 方法 | Go模板 | 来源 | 标记 |
|---|---|---|---|
| POST | `/v1/tasks/:key` | `router/task-router.go:18` | 无直接候选 |
| GET | `/v1/tasks/:key` | `router/task-router.go:24` | 无直接候选 |
| GET | `/v1/tasks/:key/artifacts` | `router/task-router.go:25` | 无直接候选 |
| GET | `/v1/tasks/:key/artifacts/:artifact_key/content` | `router/task-router.go:34` | 无直接候选 |
| HEAD | `/v1/tasks/:key/artifacts/:artifact_key/content` | `router/task-router.go:35` | 无直接候选 |
