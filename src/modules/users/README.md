# 用户管理

当前只允许 root（role=100）管理普通用户（role=1）。普通用户可通过 AuthModule 的 GET `/api/user/self` 读取自己的资料，本模块 PUT `/api/user/self` 更新语言/侧栏与非敏感资料；除人工额度分支允许Go AdminAuth（role>=10）外，其余管理入口在服务端调用 `requireRoot`。

已实现：

- `GET /api/user/`、`GET /api/user/search`：分页、白名单排序和 keyword/group/role/status 过滤。
- `GET /api/user/:id`：白名单用户资料，BIGINT 输出转换为安全整数。
- `POST /api/user/`：创建真实可登录的普通用户，初始额度零，口令 15–128 字符且使用 AuthService 的 scrypt 派生。
- `PUT /api/user/`：更新登录名、显示名、邮箱、备注；非空新口令必须消费 `admin.user.update` / `{user_id}` 单次 proof，提交新口令时撤销该用户全部管理端会话。空口令表示保留旧口令。
- `POST /api/user/manage`：人工 add/subtract/override 额度，由Billing稳定锁顺序与BigInt运算维护有符号安全钱包，允许减到负数；enable/disable 必须消费 `admin.user.manage` / `{user_id,action}` proof，禁用时永久撤销全部会话，重新启用不会恢复旧会话。
- `GET /api/group/`：返回现有非软删用户与渠道中的显式分组。
- `GET /api/authz/catalog`：当前 root/user 角色基线，未声明委派资源。

明确不支持（501）：委派管理员创建/升降级、非空管理员权限矩阵、非 default 分组、硬删除财务账户。禁止禁用 root 或当前 root 自身。额度只能通过明确的 manage 动作调整，PUT 不会静默修改额度或角色。

AppModule 必须在 UsersModule 之前导入 AuthModule，让 `/api/user/self` 等认证静态路径先于 `/api/user/:id` 注册。独立测试使用相同导入顺序。

测试 `test/integration/users.test.mjs` 在操作者明确指定的 PostgreSQL 数据库中创建随机 `users_test_*` schema，测试结束只删除该 schema。覆盖普通用户创建/真实登录、匿名/普通用户越权、重复名、口令边界、拒绝角色提权、分页搜索与敏感字段白名单、修改口令 proof/会话撤销、额度并发及安全整数边界、禁用/重新启用永久撤销和拒绝硬删除。

## 来源身份偏好切片

PUT `/api/user/self` 仅接受language、sidebar_modules、display_name、username，以及兼容表单中的空password/original_password。非空密码字段进入Security切片A的原口令+单次proof轮换流程，角色/余额/外部ID等额外字段400。支持七种界面语言与Go中文别名；侧栏JSON校验为已知section下的布尔选项。事务行锁合并setting，保留其它来源偏好和通知凭证原文，不以表单覆盖全量JSON；响应过滤通知凭证。个人侧栏设置只收窄UI，不能改变服务端授权。

通知发送、PUT `/api/user/setting` 的完整通知/账务/IP偏好执行、注册仍未实现；自助敏感密码轮换和普通账号软注销已由Security切片A实现，需对应proof，root不能注销。来源deleted_at通过ORM deleteDate与原始SQL双层过滤；现有root管理密码修改仍需proof并撤销会话。

root更新导入的非default用户资料时可原样保留group；显式改组仍501，不静默忽略。新建用户的非default分组分配尚未放开。


025人工额度分支不要求step-up proof：root可修改自己或任意目标，其余管理员只能修改严格低于自己的角色。停用目标允许调整，软删目标不允许。add/subtract必须正数，override接受零、负数及相同值；业务失败沿用Go HTTP200 success=false，认证失败仍401/403。每次HTTP请求创建不同资金操作UUID；客户端重复提交不会被猜测为重试，内部同UUID只能精确重放原收据。只有users.quota改变，used/Key/affiliate计数不改。PUT资料接口不会直接写钱包。详见Billing的SIGNED_WALLET.md。
