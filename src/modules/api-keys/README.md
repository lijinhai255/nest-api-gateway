# API keys

本模块实现独立 New API 前端令牌管理和 Relay API Key 鉴权。管理端请求由 AuthModule 校验会话；每次数据库操作均以当前 user_id 限定 owner，root 也不能读、改、删或 reveal 其他用户的令牌。

- `GET /api/token/`、`GET /api/token/search`：keyword/token 片段搜索，p/size 分页，完整前端字段，key 只返回掩码。单用户最多1000把，分页最多100项。
- `GET /api/token/:id`：掩码详情；`POST /api/token/` 创建；`PUT /api/token/` 修改策略；`?status_only=true` 仅接受 id/status，普通表单省略 status 时保留原启停状态；`DELETE /api/token/:id` 删除。
- `POST /api/token/:id/key` 返回 `{key}`；`POST /api/token/batch/keys` 返回 `{keys:{id:key}}`。新key是43字符裸base64url，也可读取导入的48字符Go字母数字key；前端添加 `sk-`，模型端只接受这两种明确长度/字符集的Bearer。掩码遵循Go的前4字符+10个星号+后4字符。
- `POST /api/token/batch` 接受1–100个不重复的 IDs，返回删除数量；混入不存在/不属于自己的 ID 时整批回滚。reveal 同样原子校验全部 owner。
- `GET /api/token/auto-groups`：`{groups:['default'],max_count:1}`；`GET /api/token/policy-models?group=default`：空组继承当前用户组，具体组按实时权限取启用渠道模型，并按Go计费配置存在性、重复`model_limit`查询的模型限制筛选、去重及UTF-8字节排序；无权具体组返回空数组，不提供渠道凭证。显式0价格/倍率有效，SelfUseMode允许缺省倍率，有限价格别名与非空tiered表达式按Go存在性处理，选择器不执行表达式也不保证配置本身可结算。

数据库 api_keys 同时保存完整 sk- Key 的 SHA256 查找索引和独立 AES-256-GCM 密文，密文依赖部署 ENCRYPTION_KEY。新令牌使用32随机字节，明文不写日志/数据库列。HTTP 成功响应设置 no-store；普通 GET 不返回秘密。会话 Bearer 和 API Key 不可互换。

`ApiKeysService.authenticate(req, model)` 检查用户启用、令牌启用、有效期、来源IP、组和模型限制，返回固定的非秘密入场身份 `{user,keyId,keyName,group,allowedModels?,defaultModel?}`。非空 `default_model` 沿用Go模型锁定：新推理/提交必须精确使用该模型，其他模型403；不补全空model。模型列表与既有任务读取使用空model跳过推理pin，但仍执行IP、状态、期限和所有权检查；模型列表另按Go项目模型matcher过滤allowedModels；推理matcher额外允许Go有限价格通配别名，二者保留来源差异。身份只携带四项非秘密模型归一设置，不携带整份站点配置。任务先认证身份/IP，再对原始插件decoder解析的真实模型调用 `assertModel`，不相信未经解码的客户端模型。authenticate/assertModel不扣额度、不改消费计数，这些由Billing在其事务中处理。

支持 name(1–256字符)、status(1/2)、非负安全整数 remain_quota、expired_time(-1永久或安全整数秒)、unlimited_quota、CSV模型限制和具体组。省略/空组继承当前用户组；具体组按实时UserUsableGroups、特殊增删、用户所属组与倍率策略授权，root角色不绕过。前端默认 auto_groups=[]/null、cross_group_retry=false、default_model=''、allow_ips=''、allow_user_quota_query=false 兼容。IP限制和可计费default_model支持CRUD：非空pin必须属于当前具体组、启用渠道、Go计费配置和模型限制的交集；更新遗漏pin保留、空串清除，改变组或模型限制时重验保留pin。不合法pin沿用Go HTTP200/`success:false`业务失败，不能只看HTTP状态。写入按设置锁→当前actor/用户锁→本人Key→渠道共享锁重验，禁用用户/撤销会话、改组或并发禁用渠道不得沿用入场旧快照；不改用户钱包或消费计数。

Auto分组、跨组重试、新项目发现端点仍未实现：前两者明确501。allow_user_quota_query支持strict boolean创建/修改；创建省略false，更新省略保留，仅由KeyUsageModule专用接口解释。模型限制复现Go有限别名/显式修饰符及legacy reasoning路由归一，default_model本身始终exact。自定义thinking blacklist中的`re:`条目目前缺少有界Go RE2执行器；只有需要归一fallback且触及该配置时明确501，exact命中不受影响，不在Node执行无界用户正则。类型非法和只读字段（user_id、used_quota、key_hash等）400，不能借表单批量赋值修改。

OpenAPI 声明请求/响应字段及 session Bearer。安全边界参考 [OWASP REST Security](https://cheatsheetseries.owasp.org/cheatsheets/REST_Security_Cheat_Sheet.html)（管理端与 API Key 区分、秘密不暴露）、[Authorization Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html)（逐请求 owner 校验、默认拒绝）。验证使用 `test/integration/api-keys.test.mjs` 的随机 PostgreSQL schema 与隔离构建目录，绝不使用 public 表作 fixtures。

006增量保留来源deleted_at、allow_ips、default_model、auto_groups、cross_group_retry、allow_user_quota_query与1–4状态。模型认证排除软删Key/用户；1是唯一可用状态；导入的非空IP策略实际执行；Auto策略仍明确501，不放宽来源限制。删除Key改为设置deleted_at，账务历史保留。Go tokens.key导入需调用keyHash('sk-'+裸key)与SecretsService.encrypt(裸key)，绝不把明文作为新表列；Go tokens.group→group_name，空组认证时继承用户组。

IP清洗/匹配复现Go `model/token.go:GetIpLimits` 与 `common/ip.go:IsIpInCIDRList`：按换行而非CSV分割，去ASCII空格、行首尾Unicode空白及逗号。空结果不限IP；无效规则可保存但不能匹配，非空全部无效时403。只使用既有Express可信代理配置计算的 `req.ip`，不自行信任XFF。Node IPv6全网段对IPv4的匹配与Go不同，helper在CIDR匹配前保留Go的To4/地址族语义；IPv4映射IPv6则等价匹配。使用[Node 24.21官方网络API](https://nodejs.org/download/release/v24.21.0/docs/api/net.html)，不引入新依赖。

专属验证：`test/unit/api-key-network-policy.test.mjs` 与 `test/integration/api-key-network-policy.test.mjs`；后者以真实HTTP、随机PG schema、原始Seed3D decoder及合成上游验证IP/代理边界、模型pin、拒绝前无账务/上游副作用，以及既有任务读取语义。

具体组/可计费pin专属验证：`test/unit/api-key-project-policy.test.mjs`、`test/integration/api-key-project-policy.test.mjs`。真实HTTP/PG覆盖价格存在性、组继承/撤权、选择器与SDK列表别名、精确pin、权限缩小、用户/组/渠道行锁竞态；所有上游均为样本，不发真实付费请求。


025补齐普通TokenAuth：模型列表、既有任务GET/native status及无签名产物请求同样要求status=1、expiry=-1或expiry>=当前整秒，以及unlimited或remain_quota>0。到期/耗尽普通认证采用条件UPDATE标记3/4，失败标记不放行；discovery同条件拒绝但不写状态。authenticate第三内部参数readonly仅供原Go专用只读合同，允许3/4和过期，但仍拒显式禁用、已删除或禁用owner及未授权IP；现有模型/任务路由全部保持默认normal，不将GET一概放宽。签名产物capability使用独立route/owner校验，不被Key额度规则误伤。KeyUsageModule提供/api/usage/token/及/api/log/token专用闭环，最终由根模块显式装配；普通模型/任务入口不使用readonly。
