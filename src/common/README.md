# 通用设施

只放与业务无关的错误类型、请求上下文、装饰器、过滤器和中间件。用户、渠道、计费规则保留在各自业务模块。

账号默认偏好协议由`account-preferences.ts`提供两个无参纯函数供创建宿主复用：`ordinaryAccountPreferencesJSON()`仅用于已决定新建role1；`administratorAccountPreferencesJSON()`仅用于服务器已决定新建role10。它们不决定角色、不认证/授予权限，不接受客户端role，没有Root100入口，也不回填历史/导入账号。管理员菜单只是偏好，不能代替当前有效权限或真实宿主能力过滤。

新函数逐字对应固定Go `f7561205e2b0da1ce72b885cd917b8baf07ffac0`真实`InsertWithTx→FinishInsert→DB读回`的Admin10最终setting：保留`gotify_priority:0`，内层`sidebar_modules`为JSON字符串，admin块排首，`setting:false`，其余admin菜单true；普通函数的原签名和输出字节保持不变。两函数每次只返回字符串，中间对象不逃逸，没有跨角色共享可变默认对象。

Go样本通过官方Go1.26.10、禁网/env-i、合成内存SQLite取得，显式编译生产model.GoFiles与独立单测试，排除原TestMain；role1/10/100对照全部通过。运行使用`-vet=off`，不宣称完整Go vet/业务测试通过。来源fixture为`test/fixtures/go-admin-user-setting.json`与既有ordinary fixture；专属`test/unit/account-preferences.test.mjs`验证双层字符串顺序/原ordinary输出/交错调用独立性。此纯helper交付不包含Users/Auth创建Admin接线、proof或存储写入。
