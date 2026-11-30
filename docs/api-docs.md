# 接口文档与调用

Nest 根据当前已装配的控制器和 Swagger 注解生成文档，描述这个后端已经实现的路由，不代表完整 New API 的全部接口。当前切片包括数据库支持的登录会话与敏感操作验证、用户/渠道/API Key 管理、OpenAI 兼容纯文本聊天和 SSE、额度预留与结算、用量查询。

| 入口 | 用途 |
| --- | --- |
| `/docs` | Swagger UI，可阅读字段、鉴权和响应，并执行真实请求 |
| `/docs-json` | 同一份 OpenAPI JSON，可导入接口工具或生成客户端 |
| `/health/live` | HTTP 进程存活；不检查数据库、厂商或业务可用性 |

Compose 默认文档入口为 `http://127.0.0.1:3310/docs`；域名部署目标为 `https://api-docs.allstack.me/docs`，公开可访问性仍取决于实际部署、DNS、证书和反向代理。

## Swagger 调试

1. 首次查看 `GET /api/setup`；只有空数据库允许 `POST /api/setup` 创建 root。这会操作当前连接的数据库。
2. 使用 `POST /api/user/login` 输入已有账户的用户名和口令，读取 `data.access_token`。
3. 点击 **Authorize**，在 `session` 方案粘贴 token 本身，无需手动加 `Bearer `。管理路由与 `/pg/chat/completions` 使用该短期会话。
4. SDK 路由 `/v1/models`、`/v1/chat/completions` 使用用户创建的网关 API Key，在 `api-key` 方案填写。两类凭证不能互换，上游厂商密钥也不能填入这些框。
5. 渠道密钥查看等敏感操作还需 `POST /api/verify` 签发的单次 proof，通过 `X-Security-Proof` 发送，scope、目标、用户和会话须匹配。

服务器地址使用相对路径 `/`，请求发往当前文档所在站点。刷新凭证依赖安全 Cookie 与精确匹配的 `PUBLIC_ORIGIN`；独立文档域名与控制台跨站刷新不是此模板支持的部署路径。Swagger UI 不持久保存授权，复制到外部工具的凭证应自行清理。

**Try it out 会执行真实业务。** 渠道测试会调用上游并可能消耗额度；创建、更新、启停、删除会改变数据库。仅查看 OpenAPI JSON 不会调用厂商。

## 导出 OpenAPI

从已经启动的本机服务导出，不需管理凭证：

```sh
curl --fail --silent --show-error \
  http://127.0.0.1:3310/docs-json \
  --output openapi.json
```

也可下载浏览器中的 `/docs-json`，再导入支持 OpenAPI 的接口工具。调整控制器或 DTO 后应重新构建、启动并导出。

## 聊天示例

以下全部是占位符。公开模型名须对应启用渠道；只在本机临时设置 API Key，不将真实凭证写入仓库、截图或工单。

```sh
export GATEWAY_API_KEY='REPLACE_WITH_GATEWAY_API_KEY'
curl --fail-with-body \
  https://api-docs.allstack.me/v1/chat/completions \
  --header "Authorization: Bearer ${GATEWAY_API_KEY}" \
  --header 'Content-Type: application/json' \
  --data '{"model":"REPLACE_WITH_PUBLIC_MODEL","messages":[{"role":"user","content":"Hello"}],"max_tokens":32,"stream":false}'
```

把 `stream` 改为 `true`，并为 curl 添加 `--no-buffer` 可观察 SSE。普通响应和 SSE 使用 OpenAI 协议，没有管理端 `{success,message,data}` 包装。当前仅支持纯文本聊天子集；图像、音频、工具调用、其他厂商类型和高级渠道覆盖等未实现能力明确拒绝，不能从前端控件推断已经可用。

## 额度与对账

默认输入和输出测试费率均为 **1 quota/token**，用于演示协议和账务流程，不代表厂商报价、美元价格或商业计价策略。出站前按最大预算预留用户/API Key 额度；完整有效的上游 usage 才用于最终结算，退回多预留部分。

缺失完整 usage、客户端断开、断流或网络结果不确定时保留预留预算，账务记录为 `pending` 等待按上游账单对账，不伪造零消耗或自动全退。明确 HTTP 失败按实现的失败路径退额。当前没有自动对账任务，部署者需检查流水并制定受审计的对账流程。

容器和反向代理见 [部署说明](../deploy/README.md)。文档与 API 由同一 Nest 进程提供，无需单独 Swagger 服务。数据库、加密主密钥、浏览器来源和上游主机白名单作为服务端配置管理，不写入静态 OpenAPI 示例。
