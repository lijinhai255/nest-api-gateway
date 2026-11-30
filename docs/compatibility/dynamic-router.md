# Go 动态路由来源盘点

固定来源 `f7561205e2b0da1ce72b885cd917b8baf07ffac0`。原有 `go-router-routes.json` 的408项静态声明和5个未知注册点保持不变；本文件解释这些注册点的生成机制。新增候选、运行态注册和fallback规则分别记录，均不等于业务已完成。

## 五个注册点如何解析

| 注册点 | 已确定来源 | 输出及边界 |
| --- | --- | --- |
| `router/task-plugin-protocol-router.go:21` Handle | `pkg/jsplugin/aliases.go`转发`pluginkit.HostProtocols`；`pluginkit/routing.go:84–110`固定3协议/7operation/8method-path | 纯源展开8项；逐项保存protocol/operation、handler resolver中间件顺序、声明protocol的内置provider候选。注册不要求存在启用渠道或可用厂商凭证。 |
| `router/plugin-router.go:100` Handle | `plugins/embed.go:init`编译注册工厂；`controller/task_plugin.go:1051`同步启用上传版本；`Registry`合并并经generation preparer裁剪 | 21份内置JS源码生成109个declared/key-prefixed绑定候选。真正inner Gin注册还要经过主开关、disabled工厂、override、模型/路径冲突、host与key namespace跳过、shape合并。任意未来上传源码不能被有限内置清单穷举。 |
| `router/plugin-router.go:352` NoMethod | inner engine `HandleMethodNotAllowed=true`；全局dispatch/recovery/body cleanup之后的方法不匹配分支 | 是405规则，不新增接口；该分支不执行production路由的TokenAuth链。不能以405证明目标业务可用或已鉴权。 |
| `router/web-router.go:25` NoRoute | frontend URL为空，或master忽略非空URL | 先plugin dispatch；未命中才走前端文件、API前缀404或SPA。`AccessTokenAudit`是审计，不等于页面强制登录。 |
| `router/main.go:32` NoRoute | 非master且`FRONTEND_BASE_URL`非空 | 先plugin dispatch；未命中301到前端URL并保留RequestURI，不是可枚举API。 |

生产插件路由链来自`productionPluginRouteHandlers`：pin generation/route → `NativeRouteCredential(keys...)` → `TokenAuth` → `SystemPerformanceCheck` → `ModelRequestRateLimit` → `PrepareTaskPluginRoute` → `Distribute` → `RelayTask`。Google和Vidu原生凭证适配发生在TokenAuth之前，仍要通过TokenAuth。内层路由未命中时使用gated writer恢复外层上下文，已命中（包括NoMethod）则中止外层fallback；详见`pluginRouteDispatcher.dispatch`。渠道、用户、Key、IP、组、模型、余额和hook内部行为是后续请求合同，不由路由登记证明。

## 纯源复算

```sh
node scripts/audit-go-dynamic-routes.mjs \
  --go-source /absolute/path/to/new-api \
  --expect-commit f7561205e2b0da1ce72b885cd917b8baf07ffac0 \
  --out docs/compatibility/go-dynamic-route-inventory.json
node scripts/audit-go-dynamic-routes.mjs \
  --go-source /absolute/path/to/new-api \
  --expect-commit f7561205e2b0da1ce72b885cd917b8baf07ffac0 \
  --out docs/compatibility/go-dynamic-route-inventory.json --check
node --test docs/compatibility/audit-go-dynamic-routes.test.mjs docs/compatibility/audit-go-router.test.mjs
```

工具使用现有TypeScript开发依赖解析JS AST；不import/eval插件。只解释相关字段的字符串/数字/数组/对象、顶层const引用、字符串拼接、字面量数组concat和字面量Object.keys。未知函数/getter/computed表达式拒绝。它不是完整JS求值器，也不执行Go的CompilePlugin校验；源码在meta声明后修改对象等运行期行为只可能由隔离Go编译证实。Go表解析同样只支持当前复合字面量形式；结构变化应失败并人工复核。输出保护按realpath拒绝写入Go来源树，包括父目录符号链接。输出固定commit、相关文件SHA256、dirty状态，不带时间戳或机器路径。

## 隔离Go验证的范围

模板`scripts/fixtures/go-runtime-inventory_test.go`**只复制**到`git archive HEAD`生成的work副本`router/runtime_inventory_audit_test.go`。不向原Go仓库写文件，不调用main、InitResources、SyncTaskPlugins、Listen/ServeHTTP或业务hook，也不初始化数据库。无需合成DB。源包`router`没有TestMain或init；model/service自己的TestMain不会由`go test ./router`执行。已检查本项目相关init的本地注册/默认配置/内置插件编译路径；main中的dotenv、数据库初始化、后台worker与服务启动不执行。运行阶段仍禁网，以防遗漏副作用。

工具链为官方`golang:1.26.10-bookworm`，本次解析digest为`sha256:5de7c99eb78ca5e515a4c340235d0955ec5964a5071c492c15503d7c267da473`。先在独立容器/自有目录、独立`GOCACHE`/`GOPATH`完成模块下载和`go test -c -vet=off -p 1 -buildvcs=false -o /audit/router-inventory.test ./router`；模块下载阶段允许公共依赖网络。通过`env -i`显式只传PATH、Go缓存/编译控制参数，不继承业务凭证，不重设HOME/CODEX_HOME。只挂archive副本及自有缓存，不挂Go生产目录、业务env、Docker socket或业务卷，无宿主端口。

编译完成后的测试二进制须在**新容器、`--network none`、`env -i`**下只执行`-test.run '^TestRuntimeRouteInventory$'`，设置`ROUTE_INVENTORY_OUT=/audit/runtime.json`和`ROUTE_INVENTORY_SOURCE_COMMIT`为archive的固定40位SHA。不要运行`./...`或整个router测试集：来源的其他测试会自行创建数据库fixtures，超出本片验证范围。模板中的合成hook若误执行立即抛错。

在有Docker daemon的隔离验证机上可按以下命令复算；`work/go-runtime-audit`必须是本次任务新建目录：

```sh
mkdir -p work/go-runtime-audit/source
git -C /absolute/path/to/new-api archive f7561205e2b0da1ce72b885cd917b8baf07ffac0 | tar -x -C work/go-runtime-audit/source
cp scripts/fixtures/go-runtime-inventory_test.go work/go-runtime-audit/source/router/runtime_inventory_audit_test.go
docker run --rm --memory=768m --memory-swap=768m --cpus=0.8 --network bridge \
  -v "$PWD/work/go-runtime-audit:/audit" -w /audit/source --entrypoint /usr/bin/env \
  golang:1.26.10-bookworm@sha256:5de7c99eb78ca5e515a4c340235d0955ec5964a5071c492c15503d7c267da473 \
  -i PATH=/usr/local/go/bin:/usr/bin:/bin GOPATH=/audit/gopath GOCACHE=/audit/gocache \
  GOTOOLCHAIN=local GOWORK=off GOMAXPROCS=1 GOGC=40 CGO_ENABLED=0 \
  go test -c -vet=off -p 1 -buildvcs=false -o /audit/router-inventory.test ./router
docker run --rm --read-only --tmpfs /tmp:rw,size=32m --memory=768m --memory-swap=768m --cpus=0.8 --network none \
  -v "$PWD/work/go-runtime-audit:/audit" -w /audit/source --entrypoint /usr/bin/env \
  golang:1.26.10-bookworm@sha256:5de7c99eb78ca5e515a4c340235d0955ec5964a5071c492c15503d7c267da473 \
  -i PATH=/usr/bin:/bin GOMAXPROCS=1 GOGC=40 ROUTE_INVENTORY_OUT=/audit/runtime.json \
  ROUTE_INVENTORY_SOURCE_COMMIT=f7561205e2b0da1ce72b885cd917b8baf07ffac0 \
  /audit/router-inventory.test -test.v -test.timeout=90s -test.run '^TestRuntimeRouteInventory$'
```

合成矩阵包括：默认工厂、主开关关闭、禁用Seed3D工厂、同key override、host静态路径冲突、内置key namespace冲突、模型大小写冲突逐插件拒收、重复override key整体拒绝、非master前端redirect分支、master忽略前端URL分支。每项记录实际outer/inner Gin登记、generation绑定、group的providers/真实handler符号、skipped原因和routing_errors。没有读取真实上传插件或options，因此输出不冒充线上实时registry；fallback分支只登记条件，没有发送HTTP验证其业务响应。

实际矩阵（outer均416条注册，包含固定host表8项；不与静态408声明实例直接相加或比较覆盖率）：

| 合成场景 | 生效插件 | generation绑定 | inner Gin注册 | 明确结果 |
| --- | ---: | ---: | ---: | --- |
| factory | 21 | 109 | 108 | Vidu与Vidu-image共享`GET /ent/v2/tasks/:s3/creations`，两个binding合为一个group |
| master_off | 0 | 0 | 0 | 固定host协议和外层路由仍存在，插件generation为空 |
| disabled_seed3d | 20 | 107 | 106 | Seed3D两个native地址移除 |
| override_seed3d | 21 | 108 | 107 | 同key 9.0.0合成版本替换工厂，旧Seed3D地址不存在 |
| host_collision | 22 | 111 | 109 | `/api/setup`原地址因`host_route`跳过，key-prefixed副本仍注册 |
| namespace_collision | 22 | 111 | 109 | `/seed3d/v1/tasks`原地址因`key_namespace`跳过，副本仍注册 |
| rejected_case_conflict | 22 | 110 | 109 | 按确定顺序保留audit-one，audit-two因模型大小写冲突进入routing_errors；ReplaceOverrides本身成功 |
| duplicate_override_key | 21 | 109 | 108 | 重复audit-dup key整体返回error，原generation保留 |
| frontend_redirect | 21 | 109 | 108 | 非master/非空前端URL条件，fallback未计入接口 |
| master_ignores_frontend | 21 | 109 | 108 | master忽略URL并选择本地前端fallback，未计入接口 |

## 当前验证记录

纯解析fixture首轮因工具缺失RED；来源出现的常量concat/Object.keys与路径拼接分别先RED，再加入有限字面量解释。来源清单已成功生成并逐字节`--check`。静态工具与原路由工具合计16项测试通过（含禁止代码执行、显式副本去重、方法展开、resolver证据与输出symlink保护）。隔离Go1.26.10串行编译成功；禁网运行10个合成场景全部通过（含父测试共11项），全过程断言主数据库/日志数据库句柄始终未初始化。首轮大小写冲突错误假设已按来源admission语义改正并复跑，不修改Go业务。最终运行日志为work/go-dynamic-audit/runtime-final.log。


运行矩阵原始投影保存在`go-runtime-route-inventory.json`，只含合成配置。用以下命令将它和源码清单交叉校验：

```sh
node scripts/audit-go-dynamic-routes.mjs \
  --go-source /absolute/path/to/new-api \
  --expect-commit f7561205e2b0da1ce72b885cd917b8baf07ffac0 \
  --out docs/compatibility/go-dynamic-route-inventory.json --check \
  --runtime docs/compatibility/go-runtime-route-inventory.json
```

该检查对照固定commit、8项host注册、默认工厂109项绑定（含尚未注册的skipped投影）及每场景inner登记/group数量；它不是对任意JSON文件的可信执行证明，运行成功仍需同时核对Go测试退出码和完整日志。线上上传插件、渠道/凭证、实际options及业务处理结果没有被读取或验证。
