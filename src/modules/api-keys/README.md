# API keys

本模块实现独立 New API 前端令牌管理和 Relay API Key 鉴权。管理端请求由 AuthModule 校验会话；每次数据库操作均以当前 user_id 限定 owner，root 也不能读、改、删或 reveal 其他用户的令牌。

- `GET /api/token/`、`GET /api/token/search`：keyword/token 片段搜索，p/size 分页，完整前端字段，key 只返回掩码。单用户最多1000把，分页最多100项。
- `GET /api/token/:id`：掩码详情；`POST /api/token/` 创建；`PUT /api/token/` 修改策略；`?status_only=true` 仅接受 id/status，普通表单省略 status 时保留原启停状态；`DELETE /api/token/:id` 删除。
- `POST /api/token/:id/key` 返回 `{key}`；`POST /api/token/batch/keys` 返回 `{keys:{id:key}}`。key 是43字符裸 base64url，前端添加 `sk-`；模型端只接受 `Authorization: Bearer sk-<43字符>`。
- `POST /api/token/batch` 接受1–100个不重复的 IDs，返回删除数量；混入不存在/不属于自己的 ID 时整批回滚。reveal 同样原子校验全部 owner。
- `GET /api/token/auto-groups`：`{groups:['default'],max_count:1}`；`GET /api/token/policy-models?group=default`：只读取启用 default 渠道的模型数组并去重排序，不提供渠道凭证。

数据库 api_keys 同时保存完整 sk- Key 的 SHA256 查找索引和独立 AES-256-GCM 密文，密文依赖部署 ENCRYPTION_KEY。新令牌使用32随机字节，明文不写日志/数据库列。HTTP 成功响应设置 no-store；普通 GET 不返回秘密。会话 Bearer 和 API Key 不可互换。

`ApiKeysService.authenticate(req, model)` 检查用户启用、令牌启用、有效期和精确模型限制；返回 `{user,keyId,group,allowedModels?}`。仅内部 GET /v1/models 可传空 model，并必须用 allowedModels 过滤列表；公开聊天入口应先验证非空 model。authenticate 不扣额度、不更新 used_quota/accessed_time，这些由 Billing 在其事务中统一处理。

支持 name(1–256字符)、status(1/2)、非负安全整数 remain_quota、expired_time(-1永久或安全整数秒)、unlimited_quota、明确模型 CSV 限制和 default 组。前端默认 auto_groups=[]/null、cross_group_retry=false、default_model=''、allow_ips=''、allow_user_quota_query=false 兼容；其他组、显式 Auto 分组、IP限制、跨组重试、默认模型、用户余额查询均501。类型非法和只读字段（user_id、used_quota、key_hash 等）400，不能借表单批量赋值修改。

OpenAPI 声明请求/响应字段及 session Bearer。安全边界参考 [OWASP REST Security](https://cheatsheetseries.owasp.org/cheatsheets/REST_Security_Cheat_Sheet.html)（管理端与 API Key 区分、秘密不暴露）、[Authorization Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html)（逐请求 owner 校验、默认拒绝）。验证使用 `test/integration/api-keys.test.mjs` 的随机 PostgreSQL schema 与隔离构建目录，绝不使用 public 表作 fixtures。
