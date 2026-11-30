# Go billing request origin correction

Root与C确认源码依据：Go controller/relay.go先early ingress→parse→GenRelayInfo→PrepareRequestBilling，然后才选择渠道与执行request/late/outbound；price.go读取BodyStorage并冻结BillingRequestInput。只有early ingress回写BodyStorage。模型映射/native转换与出站业务头不能反过来改变价格表达式的原请求事实。

- 校验支持范围后，首个await之前克隆raw req.body，并冻结原HTTP头首值/trim；原字段缺省与group存在性保留。
- early ingress以validated raw JSON执行；结果再次校验，并独立冻结为pricing.request.body。
- 映射、系统提示、request/late/outbound/root参数覆盖仍作用最终wire。它用于主机/模态/字节/输出上界检查和token预算，不能因表达式改回原请求而降低安全预留。
- PricingService保持privacy binding与安全快照；param来自early body，header来自原始头，不合并出站patch，字段原文不持久化。
- 初始parseChat支持范围仍在hook之前检查；此修复不允许插件修复原本非法或尚未支持的输入模态。

TDD：真实Relay→PricingService.quote/charge的三个场景先红，旧reserve5001/settled5000而Go分支应reserve10001/settled10000。新增用例覆盖映射模型、Gemini原生无model字段、缺省stream/max_tokens、raw group、early vs late/outbound、incoming首头值和异步冻结。现有完整wire预算与原生模态拒绝回归须保持通过。

本修复单独提交，暂排IPC生命周期hunks；IPC共享槽P2由后续独立性能批修复。之前relay-request-plugins计划中“wire同时作为价格param输入”的条目以本已核实Go来源规则为准。
