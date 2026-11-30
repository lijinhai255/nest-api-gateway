# 通用设置与公开站点配置

目标：移植固定Go基线的GET/PUT /api/option及公开内容，使保存配置立即影响真实读路径；所有值继续使用统一加密go.option.*存储，不另建配置源。不将尚未完成的宿主/认证方式宣称已启用。

## 契约及边界

- GET /api/option：root或option:read PAT；返回原key/value数组，默认值来自Go常量/配置；Token/Secret/Key/secret/api_key/private_key等秘密只返回配置状态，不返回原值。返回可选SHA256版本用于CAS。
- PUT /api/option：root或option:write PAT；{key,value,expected_version?}，Go布尔/数字转字符串，受控类型/JSON/长度验证。GO_OPTIONS_LOCK下重新验证actor/角色与可选CAS，并与仅记录键名的审计同事务写入。
- shared价格图通过现有configuredPricing/validatePricing校验，全部受影响模型原子通过才可保存；实际PricingService及GroupPolicy每次读取同一加密配置，不能只更改表单展示。
- RequestPluginInstances、payment_setting.compliance_*、Passkey域名等具有专用变更协议的键不得绕过其专用API。未实现宿主的启用开关拒绝，不伪称已接入。
- POST /api/option/payment_compliance：严格复现Go现有站内浏览器会话专用入口与v1版本；通用PUT和PAT不可绕过；更新actor/id/time/IP及审计原子生效，不代表执行支付。
- /api/status动态读取公开白名单设置，真实模块能力与启用配置共同控制开关。仍固定500000额度单位/USD；未实现可变单位前拒绝修改计费单位。
- /api/notice、about、home_page_content、user-agreement、privacy-policy：读取持久配置，Go弱ETag与If-None-Match 304/no-cache/Vary一致，不发布私有配置。
- 已实现组、日志范围、显示与SMTP/邮箱策略配置共用原Go键；020 auth负责真实登录/注册/邮件读路径，root负责Status装配。
- 自动禁用：全局开关默认false、默认状态401，支持Go 100..599区间；仅已确认HTTP响应、auto_ban启用渠道，设置后立即影响真实recordFailure。重试/多密钥不在本批冒充完成。

## 文件

- src/modules/settings/{settings.types,settings.defaults,settings.validation,settings.service,settings.controller,settings.module,public-content}.ts
- src/modules/status/status.controller.ts（公开配置装配）
- src/modules/channels/channel.service.ts（全局策略读路径）
- src/modules/pricing已有纯校验函数复用，不改模型编辑CAS协议。
- test/unit/settings.test.mjs / test/integration/settings.test.mjs / 受影响原channel回归。
- 不需要015表：已有gateway_settings加密包装及security_audit_events可承载事务和审计，版本由实际值内容派生。

## 失败测试与验收

1. 缺少路由→真实鉴权/权限；普通用户不可读写；PAT scopes不足拒绝、专用会话操作拒绝PAT。
2. SMTPToken等密文不含原文，GET/status/审计均无秘密；非法类型/未知能力写入不生效。
3. 更新公开内容后重启仍在；ETag稳定，弱/强候选列表与*匹配304；修改后旧ETag返回新200。
4. 分组/价格/日志窗口设置影响现有服务；非法或过期CAS整批回滚，不破坏已有配置。
5. actor在入口鉴权后被撤销/降权时，锁内重验拒绝写入。
6. payment原有gate元数据原子保存、通用写拒绝；不新增外部消息或支付动作。
7. 全局自动禁用关闭/状态不匹配不更新渠道，开启并匹配后真实状态3；网络未知不可禁用。

全部只使用临时独立PG、合成HTTP/SMTP；真实Go库不写入，真实邮件/支付不发送。
