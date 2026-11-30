# 用户管理

当前只允许 root（role=100）管理普通用户（role=1）。普通用户只能通过 AuthModule 的 `/api/user/self` 读取自己的资料；本模块的所有管理入口都在服务端调用 `requireRoot`。

已实现：

- `GET /api/user/`、`GET /api/user/search`：分页、白名单排序和 keyword/group/role/status 过滤。
- `GET /api/user/:id`：白名单用户资料，BIGINT 输出转换为安全整数。
- `POST /api/user/`：创建真实可登录的普通用户，初始额度零，口令 15–128 字符且使用 AuthService 的 scrypt 派生。
- `PUT /api/user/`：更新登录名、显示名、邮箱、备注；非空新口令必须消费 `admin.user.update` / `{user_id}` 单次 proof，提交新口令时撤销该用户全部管理端会话。空口令表示保留旧口令。
- `POST /api/user/manage`：人工 add/subtract/override 额度，事务行锁与 BigInt 运算防止并发负数/溢出；enable/disable 必须消费 `admin.user.manage` / `{user_id,action}` proof，禁用时永久撤销全部会话，重新启用不会恢复旧会话。
- `GET /api/group/`：只返回 default 分组。
- `GET /api/authz/catalog`：当前 root/user 角色基线，未声明委派资源。

明确不支持（501）：委派管理员创建/升降级、非空管理员权限矩阵、非 default 分组、硬删除财务账户。禁止禁用 root 或当前 root 自身。额度只能通过明确的 manage 动作调整，PUT 不会静默修改额度或角色。

AppModule 必须在 UsersModule 之前导入 AuthModule，让 `/api/user/self` 等认证静态路径先于 `/api/user/:id` 注册。独立测试使用相同导入顺序。

测试 `test/integration/users.test.mjs` 在操作者明确指定的 PostgreSQL 数据库中创建随机 `users_test_*` schema，测试结束只删除该 schema。覆盖普通用户创建/真实登录、匿名/普通用户越权、重复名、口令边界、拒绝角色提权、分页搜索与敏感字段白名单、修改口令 proof/会话撤销、额度并发及安全整数边界、禁用/重新启用永久撤销和拒绝硬删除。
