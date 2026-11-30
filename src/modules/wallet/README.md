# 钱包与兑换码

对照本地 Go `controller/redemption.go`、`controller/topup.go`、`controller/user.go`、`model/redemption.go`、`model/topup.go`、`model/user.go` 与前端 redemption-codes/wallet 调用，实现本批 14 个真实接口。

| 方法 | 路径 | 行为 |
|---|---|---|
| GET | `/api/redemption/` | 管理分页，完整授权兑换码字段 |
| GET | `/api/redemption/search` | 名称前缀/编号与 enabled/disabled/used/expired 过滤 |
| GET | `/api/redemption/:id` | 管理员读取单码 |
| POST | `/api/redemption/` | `{name,quota,count,expired_time}` 发行 1–100 个码 |
| POST | `/api/redemption/batch` | `{ids}` 批量软删除，返回实际数量 |
| PUT | `/api/redemption/` | `{id,name,quota,expired_time}` 更新；非空 `status_only` 只更新 `{id,status}` |
| DELETE | `/api/redemption/invalid` | 软删除已用/停用/过期码 |
| DELETE | `/api/redemption/:id` | 软删除单码 |
| GET | `/api/user/topup/info` | 白名单公开设置、兑换 gate、真实能力标记 |
| GET | `/api/user/topup/self` | 当前用户近 30 天充值订单，忽略外部 owner |
| GET | `/api/user/topup` | 管理员读取全量历史订单 |
| POST | `/api/user/topup` | `{key}` 本人原子兑换 |
| GET | `/api/user/aff` | 读取或生成稳定 4 字符推广码 |
| POST | `/api/user/aff_transfer` | `{quota}` 本人推广额度转入，最低 500000 |

管理接口要求真实 role>=10，普通钱包接口要求当前账号；沿用 Auth 的 dashboard session/PAT 路由 scope，模型 API Key 不获得管理权限。所有响应 `Cache-Control: no-store`。原版分页为 `p/page_size`，每页最多 100；订单搜索保留显式 `%`（最多两个，禁止 `%%`，有效模式至少两个字节），转义 `!/_`，不自动增加通配符。搜索总数上限 10000，普通列表精确计数。

`WalletModule` 组合 `RedemptionsModule`，在 App 的 `UsersModule` **之前**导入，避免 `/api/user/:id` 捕获 `topup`。021 建立三个钱包表；实体由全局索引注册，UsageLogEntity 的 `wallet_transaction_id` 与 importer 映射由主任务整合。历史 `top_ups/redemptions` 允许来源 user_id=0；导入只保留历史，绝不再发放额度。

额度单位沿用 500000=1 USD，使用正安全整数与 BigInt 中间计算。资金变更仅通过 Billing 的 `redeemWalletCode/transferAffiliateQuota`，共用唯一 PG/QueryRunner。兑换事务共享锁读取既有 Go gate（confirmed=true 且 terms_version=v1），随后依序锁码和用户，CAS 消耗当前 generation，再同时写余额、真实钱包事件和 type1 充值日志。日志按 Go `RecordLog(typeTopup)` 保留 quota=0，实际增加量在 `wallet_transactions.amount` 和 `other.credit_quota`；不创建聊天 reservation，不增加 used_quota/request_count/Key 额度。

同一兑换轮次最多一笔交易和一条日志。授权管理员显式重新启用已用码会增加 generation，允许原版的再次兑换分支，同时保留旧审计。余额溢出、审计失败、禁用/过期/重复领取均整笔回滚；兑换错误不暴露码状态或密钥。代码只保存 SHA256 查找值与 AES-GCM 密文，明文仅经授权管理响应返回。推广转入在同一用户锁下守恒更新 quota/aff_quota，aff_history_quota 不变，保留独立资金审计；原版该操作不产生消费日志。

与 Go 的明确差异：批量发行采用整批事务，数据库失败不返回部分发行成功；完整编辑也校验 1–20 Unicode 名称；status 限定 1/2/3；禁止提交服务器分配的密钥/owner/兑换审计字段。项目整数上限与交易约束持续生效。

本批未实现的源分支：`/api/user/pay`、`/amount`、Stripe/Creem/Waffo/Waffo-Pancake pay/amount、全部支付 webhook/notify、`POST /api/user/topup/complete` 手工补单、订阅支付/权益入账、Waffo-Pancake 商户配对/产品目录。即使导入商户设置，所有在线支付能力仍明确 false、支付方法/产品列表为空；不会创建支付订单或伪造付款成功。Root 的独立 payment_compliance 写接口负责原版确认，不由钱包通用请求篡改 gate。

验证使用隔离随机 schema 与真实 HTTP/PG：管理员/用户鉴权、条款 gate、CRUD/搜索/批删、密文、并发唯一兑换、重启轮次、额度溢出及审计故障回滚、推广并发守恒、订单 owner 与 30 天窗口；同时回归任务账务，未发送真实支付或厂商请求。

## 邀请码分配

注册与邀请奖励由022 Billing及注册入口独立实现，钱包GET aff本身不发奖励。

026为所有非空邀请码增加唯一索引，包括软删用户；历史重复使升级失败，不擅自重写归属。OAuth、密码注册和GET aff共同使用`common/account-affiliate.ts`：先分配namespace锁，再用户/邀请人行锁；懒分配在namespace内重验已有代码，避免与注册互相等待。旧钱包base64url替换`-`/`_`的字符偏差改为四位base62的CSPRNG拒绝采样，最多64轮；碰撞耗尽或UPDATE被抑制/改写整事务回滚，不返回未落盘代码，不改变额度。旧码原值保留，空码可并存。
