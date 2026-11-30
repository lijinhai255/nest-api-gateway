# Password registration default token

## Fixed source and scope

Go baseline `f7561205e2b0da1ce72b885cd917b8baf07ffac0`：`controller/user.go:302–330`、`common/utils.go:203–232`、`common/init.go:205–206`、`setting/auto_group.go:18`、`i18n/i18n.go:96–216`、`i18n/locales/{en,zh-CN,zh-TW}.yaml:49–50`。

本批只实现密码注册默认Key，独立recovery helper，不修改C持有的ApiKeys/Relay、不修改Root Settings/status/index/README。Root setup由另一独立024切片负责，不混入。Root022当前固定4971bf6部署，023暂不提交，待Root通知后精准提交。

## Exact behavior

- `GENERATE_DEFAULT_TOKEN`缺省false，仅password_signup调用。admin/OAuth/WeChat/setup不调用；已有账户登录/绑定不补发。
- 48位`0-9a-zA-Z`，crypto.randomInt无偏采样；带sk-的SHA256供现有认证查询，AES-GCM保存bare文本，任何注册响应均不含密钥/会话。
- status1、remain500000、used0、unlimited=true、expire-1、created/accessed当前Unix秒、limits=false/空、group空继承、auto_groups空、cross_group_retry=false、default_model空、allow_ips空、allow_user_quota_query=true。500000是Key字段，不增加用户钱包。
- Go真实支持en/zh-CN/zh-TW；匿名注册取HTTP首个Accept-Language，不按q重排；header空或*才取DEFAULT_LANGUAGE；未知回退英文。中/繁体名称均`用户名的初始令牌`，英文`用户名's initial token`。客户端language/Key名/组/权限不能覆盖。
- 默认auto=false。ENV=false不受auto偏好影响；ENV=true且DefaultUseAutoGroup=true/损坏值时在INSERT前501。auto组字段保留兼容，不宣称auto宿主已实现，不偷偷降级default。`allow_user_quota_query`仅是权限元数据；GET/api/usage/token/当前尚未实现，不能据此宣称该路由可用。

## Transaction and one-time link

023仅给account_creation_receipts增加nullable、UNIQUE、FK api_keys的default_key_id。Receipt Entity同步列与defaultKey NO ACTION关系，不在金融policy快照内混入凭证或Key字段。软删Key仍保留关联；硬删被FK保护；内部重试返回原ID，不补发。

固定顺序：已存在GO shared→email/verification→inviter→INSERT新user quota0→Billing原收据/奖励→user→其receipt局部锁→新Key→CAS链接→验证码消费→commit。helper只检查已持设置锁，不在身份锁后新取全局锁，不另开事务/池。

helper校验活动同池QueryRunner、真实user状态、匹配password_signup收据。先检查default_key_id，已链接只返回ID。无链接才签发；hash偶然碰撞用ON CONFLICT DO NOTHING，避免PG事务中止后伪重试，最多4个候选。链接UPDATE必须影响一行，即使DB触发器抑制更新也要失败整笔回滚。随机、加密、插Key、链接、验证码消费任一步失败，用户、受邀者钱包、邀请人推广/计数、日志、收据与Key全部回滚。

## Root integration interface

纯函数`defaultRegistrationTokenSupported(options,enabled)`供后续Root能力发现：ENV=false始终true；ENV=true只在DefaultUseAutoGroup缺省/false时true。该函数不代表auto或余额查询路由能力。Root下一片解除status对所有GENERATE_DEFAULT_TOKEN=true的旧全局阻断时，应按此组合计算真实register_enabled。

`registrationPolicy`第四个allowDefaultToken默认false，未装配直接调用继续501；只有真实接入的Recovery.register传true。Root的022 account-creation-root测试旧default=true一律501断言，应在023整合时改为auto=true场景；本方旧account-creation-http已在本批改为此真实拒绝条件。Root当前固定022版本测试不纳该WIP。

## Owned files

1. database/migrations/023-default-registration-token.sql
2. src/modules/billing/account-creation.entity.ts
3. src/modules/recovery/default-registration-token.ts
4. src/modules/recovery/recovery-policy.ts
5. src/modules/recovery/recovery.service.ts
6. test/integration/default-registration-token.test.mjs
7. test/integration/account-creation-http.test.mjs
8. 本计划文件

## Verification

- [x] helper缺失RED：纯能力与PG父套件均明确缺失函数断言失败。
- [x] 首轮真实HTTP/PG：格式/Go全部字段、AES-GCM/hash、无注册明文/会话、GET掩码/owner reveal、真实48位认证、HTTP重复、并发issuer/软删一次性、无效owner/非活动事务、ENV/auto组合、admin无Key、RNG/密文/插Key失败及后段验证码失败回滚通过。
- [x] receipt链接静默更新0行额外RED：旧实现返回success；补rowCount/CAS后GREEN。
- [x] hash第一次碰撞后第二次成功、四次碰撞耗尽409且创建回滚；只模拟合成测试随机边界，生产不可注入随机源。
- [x] 本批首个合并回归18/18：新default10与旧creation HTTP8，远程独立typecheck/compile0。
- [x] 最终兼容回归80/80：新default、creation、recovery、zero奖励、当前C ApiKeys、Users与纯policy；含真实48位Key认证兼容。远程独立typecheck/compile0、本地共享typecheck0、diff检查通过。
- [x] Root022已固定4971bf6、C片6e8aa2c已释放索引，已获准只提交本批8文件，不纳B024/根装配。

验证只用专属Node24容器与临时verification-pg随机schema；不接Go库、不发邮件/支付/模型请求。邮件投递边界捕获在测试内，验证码生成/HMAC/消费真实执行。

提交前额外用git archive的6e8aa2c加仅023自有覆盖构建全新验证容器，不混入B024/Root WIP：default+原TypeORM集成20/20通过，独立typecheck/compile0。默认Key真实根gatewayEntities元数据/Repository与PG列nullable bigint、UNIQUE、FK约束及defaultKey NO ACTION关系均验证通过。

## Root setup evidence, separate 024

Go `controller/setup.go:46–140`直接创建root，quota固定100000000、display_name='Root User'，不走signup/referral/defaultToken。Go保存两种mode在创建root后执行，可部分失败；Nest当前setup quota0且mode写legacy usage_mode，但现Settings/定价读go.option.*，需独立同事务修复。

`model/main.go:93–117` CheckSetup在main.go:360启动调用：已有root无marker只补marker，不补100M。`model/main.go:70`旧自动建默认root函数全仓只有声明，无实际调用证据，不能据此创建默认凭证。Nest空users安全guard比源Go只查root更强，不应在未审查时把已有普通用户库开放为匿名setup；源Go用户名仅byte len<=12，Nest3..64格式也应明确记录差异。

最小后续：GO exclusive→setup锁→空库检查→root quota0→独立Billing bootstrap固定100M事件→同Tx encrypted两mode/marker→commit。不能套用signup收据、不能为已有/导入root补钱；已有root无marker仅补状态。Root源status是setup marker，与root_init不同，现Nest二者等同亦需独立验收。该片不在本次默认Key实现范围。
