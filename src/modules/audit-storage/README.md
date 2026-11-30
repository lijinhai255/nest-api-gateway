# Audit 协议纯层

此包只负责Go兼容过滤、已知审计struct解码与Root/Admin/self投影。没有HTTP、身份认证、SQL、Writer或历史导入能力；完整Reader/Writer由Root同期独立装配，不能把这7个纯文件称为审计业务已上线。

`audit.protocol.ts`保留`AuditFilterError`、`parseAuditFilter`、`projectAuditOther`、`projectAuditRecord`四个公开签名。事件冻结的`actor_role`决定非Root可见性（仅1/10，unknown0仅Root），不查当前owner角色。self固定真实owner，并在完整已知字段校验之后剥除admin_info/audit_info/root_info，Root self也不例外。

`audit-json.ts`用有顺序的JSON语法树解码，不先把object交给一次JSON.parse丢掉重复项。Go已知struct tag按ASCII大小写与Unicode SimpleFold进ASCII的长ſ/Kelvin K匹配；任意map key不做casefold。pointer object重复时逐字段合并，pointer null清空；string/int/bool的null保留已有值。AuditFields自定义UnmarshalJSON每次替换map，普通map[string]string的object则合并。每个已知值在投影前验证，早期坏字段不能被后值覆盖而获得成功。

Go目标string及map外层key的孤立surrogate替换U+FFFD，有效代理对不变。AuditFields内RawMessage值不泛化为typed string，也不递归wellFormed；大数与小数/指数的原数字词法通过Node24 rawJSON保留，不转成浮点或JSON string。此API返回JSON数据对象，比较不要求字节、空白、对象键序或escape风格相同；RawMessage内部重复object键在JSON数据视图中为最后值，不能把它用于依赖原文字节的签名或参数计算。已知struct的重复字段则严格执行上述Go状态语义。

分页沿实际common.GetPageQuery两阶段Atoi：第一次忽略有error的返回值，兼容分支却使用range溢出的饱和值；故p溢出须业务错误，ps/size正溢出会cap100，负溢出须错误。时间是独立ParseInt严格校验，溢出始终错误，不套用分页兼容。

## 真实Go golden与再生成

`test/fixtures/go-audit-codec-golden.json`包含固定Go f7561205e2b0da1ce72b885cd917b8baf07ffac0的44输入×3view=132个观测；分页fixture有8个实际common.GetPageQuery观测。期待值来自官方golang:1.26.10-bookworm禁网二进制运行，不是按Node实现手写。fixture provenance内含完整独立harness源、原归档SHA和harness SHA；output_base64是actual common.Marshal字节。投影只执行GetAuditLogs末尾三个nil赋值，分页error只复制controller已有界限判断；未宣称运行整个DB查询/HTTP handler。

再生成时，在独立临时目录解压该commit的git archive（SHA见fixture），从provenance.harness_source提取`model/zz_audit_golden_test.go`；将cases的name/input导出`/audit/vectors.json`。不要改原Go checkout或编译原测试/TestMain。使用官方镜像、已有官方模块缓存、`--network none --memory 512m --cpus 0.8`，环境清空后仅设PATH/GOPATH/GOCACHE/GOTOOLCHAIN=local/GOWORK=off/GOMAXPROCS=1/GOGC=40/CGO_ENABLED=0：

```sh
go test -c -vet=off -p 1 -buildvcs=false -o /audit/output/audit-golden.test model/audit_other.go model/zz_audit_golden_test.go
/audit/output/audit-golden.test -test.run TestAudit -test.v
```

提取`AUDIT_GOLDEN`及`AUDIT_QUERY_GOLDEN`JSON记录回fixture。`-vet=off`仅为验证容器资源边界，不声称vet已通过；过程无main/listen/真实DB/邮件/厂商调用，Node生产运行不依赖Go。`audit-json-differential.test.mjs`逐观测比较类型、字段和原数字词法，另由原audit-protocol测试覆盖过滤与事件角色/owner边界。
