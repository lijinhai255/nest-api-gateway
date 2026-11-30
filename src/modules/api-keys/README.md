# API keys

本模块实现独立 New API 前端令牌管理和 Relay API Key 鉴权。管理端请求由 AuthModule 校验会话；每次数据库操作均以当前 user_id 限定 owner，root 也不能读、改、删或 reveal 其他用户的令牌。

- `GET /api/token/`、`GET /api/token/search`：keyword/token 片段搜索，p/size 分页，完整前端字段，key 只返回掩码。单用户最多1000把，分页最多100项。
- `GET /api/token/:id`：掩码详情；`POST /api/token/` 创建；`PUT /api/token/` 修改策略；`?status_only=true` 仅接受 id/status，普通表单省略 status 时保留原启停状态；`DELETE /api/token/:id` 删除。
- `POST /api/token/:id/key` 返回 `{key}`；`POST /api/token/batch/keys` 返回 `{keys:{id:key}}`。新key是43字符裸base64url，也可读取导入的48字符Go字母数字key；前端添加 `sk-`，模型端只接受这两种明确长度/字符集的Bearer。掩码遵循Go的前4字符+10个星号+后4字符。
- `POST /api/token/batch` 接受1–100个不重复的 IDs，返回删除数量；混入不存在/不属于自己的 ID 时整批回滚。reveal 同样原子校验全部 owner。
- `GET /api/token/auto-groups`：`{groups:['default'],max_count:1}`；`GET /api/token/policy-models?group=default`：读取经用户组授权的显式分组下启用渠道模型并去重排序，不提供渠道凭证。

数据库 api_keys 同时保存完整 sk- Key 的 SHA256 查找索引和独立 AES-256-GCM 密文，密文依赖部署 ENCRYPTION_KEY。新令牌使用32随机字节，明文不写日志/数据库列。HTTP 成功响应设置 no-store；普通 GET 不返回秘密。会话 Bearer 和 API Key 不可互换。

`ApiKeysService.authenticate(req, model)` 检查用户启用、令牌启用、有效期、来源IP、组和模型限制，返回固定的非秘密入场身份 `{user,keyId,keyName,group,allowedModels?,defaultModel?}`。非空 `default_model` 沿用Go模型锁定：新推理/提交必须精确使用该模型，其他模型403；不补全空model。模型列表与既有任务读取使用空model跳过推理pin，但仍执行IP、状态、期限和所有权检查；模型列表另按allowedModels过滤。任务先认证身份/IP，再对原始插件decoder解析的真实模型调用 `assertModel`，不相信未经解码的客户端模型。authenticate/assertModel不扣额度、不改消费计数，这些由Billing在其事务中处理。

支持 name(1–256字符)、status(1/2)、非负安全整数 remain_quota、expired_time(-1永久或安全整数秒)、unlimited_quota、明确模型CSV限制和显式分组。显式组按实时UserUsableGroups、特殊增删、用户所属组与倍率策略授权，root角色不绕过。前端默认 auto_groups=[]/null、cross_group_retry=false、default_model=''、allow_ips=''、allow_user_quota_query=false 兼容；IP限制支持读写；显式Auto分组、跨组重试、新增/改变非空默认模型与启用用户余额查询仍501。导入的default_model/allow_user_quota_query会按原值展示，可编辑名称时原样保留或关闭；默认模型的非空新增/改变仍需下一片可用组、启用渠道与可计费模型完整校验，不能据此宣称项目策略编辑器已实现。类型非法和只读字段（user_id、used_quota、key_hash 等）400，不能借表单批量赋值修改。

OpenAPI 声明请求/响应字段及 session Bearer。安全边界参考 [OWASP REST Security](https://cheatsheetseries.owasp.org/cheatsheets/REST_Security_Cheat_Sheet.html)（管理端与 API Key 区分、秘密不暴露）、[Authorization Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html)（逐请求 owner 校验、默认拒绝）。验证使用 `test/integration/api-keys.test.mjs` 的随机 PostgreSQL schema 与隔离构建目录，绝不使用 public 表作 fixtures。

006增量保留来源deleted_at、allow_ips、default_model、auto_groups、cross_group_retry、allow_user_quota_query与1–4状态。模型认证排除软删Key/用户；1是唯一可用状态；导入的非空IP策略实际执行；Auto策略仍明确501，不放宽来源限制。删除Key改为设置deleted_at，账务历史保留。Go tokens.key导入需调用keyHash('sk-'+裸key)与SecretsService.encrypt(裸key)，绝不把明文作为新表列；Go tokens.group→group_name，空组认证时继承用户组。

IP清洗/匹配复现Go `model/token.go:GetIpLimits` 与 `common/ip.go:IsIpInCIDRList`：按换行而非CSV分割，去ASCII空格、行首尾Unicode空白及逗号。空结果不限IP；无效规则可保存但不能匹配，非空全部无效时403。只使用既有Express可信代理配置计算的 `req.ip`，不自行信任XFF。Node IPv6全网段对IPv4的匹配与Go不同，helper在CIDR匹配前保留Go的To4/地址族语义；IPv4映射IPv6则等价匹配。使用[Node 24.21官方网络API](https://nodejs.org/download/release/v24.21.0/docs/api/net.html)，不引入新依赖。

专属验证：`test/unit/api-key-network-policy.test.mjs` 与 `test/integration/api-key-network-policy.test.mjs`；后者以真实HTTP、随机PG schema、原始Seed3D decoder及合成上游验证IP/代理边界、模型pin、拒绝前无账务/上游副作用，以及既有任务读取语义。
