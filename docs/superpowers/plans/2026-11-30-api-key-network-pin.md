# API Key 网络限制与模型锁定实施计划

> 本片由 Root 明确授权，保留并发工作，不修改根装配、设置、部署、前端或账务。

## 来源合同与边界

- Go `model/token.go:GetIpLimits` 去除 ASCII 空格，按换行分割、每行 TrimSpace 后移除逗号；空结果无 IP 限制。`common/ip.go:IsIpInCIDRList` 匹配单 IP/CIDR，忽略无效项；非空列表没有匹配则 403。只读取 Express 已按可信代理配置计算的 `req.ip`，不自行相信 XFF。
- Go `middleware/distributor.go:53` 的 `default_model` 是严格模型锁定，不是补全缺省模型。仅新推理/任务提交匹配，现有任务读取和模型列表不做 pin；这些请求仍执行 IP、所有者、状态与期限检查。
- 任务提交先认证身份/IP，插件解码得到真实路由模型，再执行同一模型授权；避免用客户端伪造模型通过 pin 后让解码切换到其他模型。
- 开放 `allow_ips` CRUD，保留原始文本。非空默认模型新建/改变仍 501；导入 pin 保留/清空沿用现有行为。Auto 路由/默认注册令牌生成留到后续。

## 文件与步骤

1. 新增专属 unit 与 HTTP/PG 回归，先确认未实现网络 helper、IP CRUD501及导入 pin 被忽略的红灯；使用随机 schema 与合成上游，不调用付费厂商。
2. `src/modules/api-keys/key-network-policy.ts`：纯清洗/IPv4/IPv6/CIDR 匹配，利用 Node 内置 IP 边界，不增加依赖。
3. `api-keys.input.ts/service.ts/controller.ts`：白名单保存原 IP 文本，所有 Key 认证执行 IP，只有确切非空模型执行默认 pin；复用显式模型授权方法供任务解码后验证。
4. 仅必要 `task-runtime.controller.ts` admission：IP/身份先验，真实 decoded.model 再验，不修改任务资金或提交流程。Relay 已传确切模型，无需改变回复域。
5. 文档记录 Go 边界、请求类型与尚未开放功能。独立编译、unit/PG 与既有 Key/identity/task 回归绿后精确提交，不 push。

## 必须覆盖

- IPv4/IPv6 单地址、CIDR 边界、IPv4-mapped IPv6、混合有效/无效项、所有项非法、仅空白/逗号、超长/类型非法表单。
- 可信代理默认/none/custom，伪造 XFF 无法绕过；客户端无法解析且列表非空拒绝。
- pin 同名通过、其他模型403、空 pin兼容、列表/已有任务不强制pin、这些请求仍受IP约束；允许列表同时包含两个模型也不得绕过pin。
- 通用/Seed3D 原生任务以解码后模型授权；拒绝发生在 enqueue/预算/真实上游之前。

## 实施与验证结果

- 旧实现红灯：专属真实HTTP发现IP CRUD/导入IP认证为501，导入default_model仍允许其他模型200，任务也能越过pin；随后新增helper/保存/认证/解码后模型检查转绿。IP异常另先红后补Go英文安全分类：无法解析客户端403；有效地址未命中403/access_denied。
- `keyIpAllowed`补Go To4地址族：Node本身会让`::/0`匹配IPv4，Go不会；IPv4-mapped IPv6正常等价，映射地址的CIDR前缀小于96则按掩码后的IPv6网络处理。默认空限制仍允许没有req.ip的内部合成调用。
- Node24独立编译至`work/key-network-policy/dist`通过。直接`tsc`不会复制插件资产；运行HTTP fixture前将`src/modules/plugins/builtin`复制到对应dist目录，不改共享dist。
- 独立unit10/10通过（IP/原Go异常3、任务路由2、任务HTTP/生命周期5）。专属HTTP/PG8/8、旧Keys13/13、原任务队列13/13通过；身份迁移6/6在正确`IDENTITY_TEST_DIST`下重跑通过。首次合批身份测试误省该环境变量而加载镜像旧dist，已定位纠正，不以减少断言解决。
- HTTP测试使用服务端自有`key-network-policy-verify`容器、`verification-pg`的随机schema，finally删除schema；无Go/public/比较数据库或付费上游访问。新测试同时断言拒绝前账本行数及上游请求数未变。
- 没有新增依赖/迁移/根装配。新增或改变非空default_model仍501；Auto路由、默认注册令牌生成、项目可计费模型选择器及Go模型通配符语义不在本片声明完成范围。
