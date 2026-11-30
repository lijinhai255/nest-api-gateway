# Admin10 默认偏好纯合同计划

目标：提供无参`administratorAccountPreferencesJSON():string`，只供服务器已决定创建role10的新账号宿主；不接线Users/Auth，不改变Root/历史/导入账号。ordinary原签名与输出逐字保持。

精确路径：

1. `src/common/account-preferences.ts`：只新增Admin10纯函数，保留ordinary函数原代码。
2. `test/fixtures/go-admin-user-setting.json`：复制固定Go f756真实InsertWithTx→FinishInsert→存储读回的role10setting。
3. `test/unit/account-preferences.test.mjs`：先验证缺导出RED；再双层JSON逐字golden、原ordinary输出与fixture不变、交错调用无共享可变状态。
4. `src/common/README.md`：新旧helper的服务器限定与无授权/回填副作用。
5. 本短计划。

步骤：先写真实黄金fixture与测试，独立编译纯入口并记录missing export RED；最小新增纯函数后同命令GREEN，同时运行旧ordinary相关unit。固定base4a6cd73+本5路径冻结，fresh编译/测试，逐blob核来源，hold review，不stage/commit。

来源：Go `model/user.go:225–283,701–751`与`relaykit/dto/user_settings.go`。只读Go黄金位于`work/users-u2-adminprefs/`：官方golang1.26.10、networknone/env-i、内存SQLite，显式生产model.GoFiles与单测试、排除原TestMain；role1/10/100三对照全PASS exit0/OOMfalse（-vet=off，不冒称Go全量vet）。role10admin块在sidebar字符串首，setting:false，其余admin菜单true；gotify_priority:0必须保留。
