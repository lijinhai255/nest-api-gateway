# New API 前端兼容范围

> 以下保留最初 d8f2b18 预览版的范围记录。最新实现与边界请以仓库 README、各业务模块 README、[迁移计划](superpowers/plans/2026-11-30-go-nest-full-parity.md)和[整合验证](verification.md)为准；全量迁移尚未完成。

调用方为独立仓库 ai-gateway-console，提取源为 `lijinhai255/new-api` 的 `f7561205e2b0da1ce72b885cd917b8baf07ffac0`。许可证和原始前端署名保留在前端仓库。这里描述当前 Nest 实现，不代表完整 Go New API。

## 协议

- 管理端 `/api` 返回 `{success,message?,data}`；分页 data 为 `{items,total,page,page_size}`。
- 登录返回前端严格 AuthBundle；access token 为随机不透明 Bearer，仅保存在客户端内存，刷新 Cookie 为 HttpOnly。
- `/v1` 使用 `Bearer sk-...` API Key；管理会话不能调用模型 API，API Key 不能调用管理接口。
- Key reveal 接口返回不带 `sk-` 的43字符随机部分，前端按原约定自行添加前缀。
- `/pg/chat/completions` 使用管理会话；返回原始 OpenAI JSON/SSE，不套管理信封。
- 价格接口 `vendors/group_ratio/usable_group/supported_endpoint/auto_groups` 位于顶层；endpoint 信息为 `{path,method}`。
- 前端和后端通过同源代理访问；`PUBLIC_ORIGIN` 是浏览器来源，不是代理上游地址。

## 已接通页面

登录/刷新、用户列表/普通用户创建/额度调整、渠道列表/单渠道创建编辑/诊断、API Key 管理、Playground、用量日志及仪表盘读取。当前角色为 root 与普通用户，渠道类型仅 OpenAI 兼容，分组仅 default。

前端导航按 `/api/status` 配置隐藏未实现入口。原版前端仍有少数通用概览/钱包引导内容；该内容不意味着此后端已实现充值、支付等能力。直接请求未实现接口返回501和 `FEATURE_NOT_SUPPORTED`，不会写入虚构记录。

## 尚未支持

委派管理员/权限矩阵、注册、OAuth/MFA/Passkey、钱包与支付、订阅、兑换码、插件/请求转换、多密钥批量渠道、跨组重试、按IP令牌策略、工具调用、视觉/音频/视频、FASHN异步换装、任务消费者和自动账务对账。

不把提交的安全策略静默丢弃：例如非空 allow_ips、跨组重试、TLS跳过验证、任意请求头/参数覆盖会明确拒绝。渠道自动禁用只针对开启 auto_ban 的401/403鉴权失败；暂时性5xx/429不会触发。

## PostgreSQL 与账务

迁移按编号执行并检查已应用文件内容，不能原地改写历史迁移。测试创建随机 schema，生产使用独立数据库。账务先预留，再按完整终态 usage 结算；未知/超预算/在途余额溢出的账务保留预留并在待对账接口列出。模型默认费率是测试规则，应由管理员明确配置正式费率。

## 后续 Python 后端

可导出 `/docs-json` 作为接口契约。Python 实现需同时满足管理信封、AuthBundle/Cookie/Origin、单次 proof、Key前缀、模型响应和SSE语义，以及账务事务规则。现有HTTP集成用例可作为行为验收依据；仅复制路径名不足以兼容此版前端。
