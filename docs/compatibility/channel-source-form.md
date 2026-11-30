# 渠道私有 Go 原字符串 Core（029）

本Core只提供迁移、私有ORM字段和纯codec，尚未接入渠道写方法、权限放宽或生产backfill。Root统一装配U2后才可声明资源授权生效。

七项raw字段为base_url、openai_organization、header_override、param_override、setting（Go nullable pointer），other/settings（Go string）。它们只进入SecretsService认证加密后的channels.go_form_ciphertext，不保存渠道key、原body或任意未知字段。NULL列表示旧行未知，不推测为空串。HTTP `key`/type/key_mode和未知presence的权限分类仍由真实渠道writer独立负责。

helper位于src/common/channel-source-form.ts，无数据库、Auth、权限和网络副作用。capture只复制own字段，Go string显式JSON null解为''，Go pointer null保留。project只挑对应canonical配置；每字段的域分离指纹仅检测漂移，不能替代raw字节比较。指纹对象排序不改变原字符串：NULL、空串、不同JSON空白/键序始终按原值精确判断。状态、名称、优先级、模型/组、健康、额度和key旋转均不进入这些指纹。

decode接受NULL→unknown；合法信封某字段投影漂移→只该字段unknown。坏密文、身份/version/结构错误固定503并拒绝继续，不降级unknown。encode空知识返回NULL；已知字段信封包含kind/version/channelId/createdTime/raw/逐字段指纹，copy必须按新id重新seal。默认ORM select不加载私有列，完整SQL管理交易需显式读取它；实体不得作为公开DTO spread。

输入raw每字段最多32768个JS字符；配置最大递归深度32，单字段canonical前像及信封明文最多1MiB。非JSON、稀疏数组、getter/异常原型、循环等固定拒绝。超过本站资源边界的合法Go大配置不在此Core支持范围内，不静默截断。加密及错误绝不包含解密cause或敏感片段。

## 实际 Go 存储 golden

固定源码f7561205e2b0da1ce72b885cd917b8baf07ffac0，通过官方Go1.26.10、禁网、真实common.Unmarshal、model.Channel.Insert/Update与Gorm内存SQLite验证；test/fixtures/channel-source-form-go.json记录9向量。该golden只证明模型存储leaf，不冒称Controller校验、权限、所有厂商归一或运行态PG已对齐。

- Create省略/null：BaseURL受Gorm default:''影响保存非nil空串，其余四pointer保存NULL，other/settings保存空串。
- Create显式空串：五pointer均保存非nil空串。
- Update省略/null：五pointer及other/settings均保留旧值。
- Update空串：五pointer写空串；other/settings空串作为Gorm零值被跳过。
- Go common JSON解码将孤立UTF16 surrogate替换为U+FFFD，capture执行同样解码；普通Unicode及字符串中的字面反斜线转义不变。
- 非空string保持原空白、JSON键序及转义，不能以JSON语义相等替代原比较。

因此分类总用原capture；保存时用channelSourceUpdateWrites去除Go会skip的字段，resolveChannelSourceUpdate在同Tx实际readback之后核对expectedAfter/storedAfter和skip不变，再建立新known或继承旧known。不能将提交null直接记成已清空。Create使用独立resolveChannelSourceCreate，不能复用PUT skip规则。未来type61服务端重写raw/专用清空action必须增加独立来源证明，当前这些宿主仍501。

## 后续 writer / importer 的强制接线

真实writer必须在唯一池同Tx中按完整U2锁序执行decode→权限分类→功能校验→canonical写→RETURNING/完整readback→resolver→encode→私有列写及readback；任一步失败整笔回滚。Core不自行开交易、取锁或保存元数据，不能用测试中编排代替尚未实现的生产writer。尤其PG trigger可抑制或改写UPDATE，必须核affected及最终private ciphertext，不仅依赖无异常SQL。

Root独占从已授权加密archive做一次受控backfill：无可信元数据、渠道身份与原import转换后的七项当前投影匹配才可授信；来源缺列保持unknown，open_ai_organization映射为API openai_organization。不覆盖新写基线/当前配置、不重导或重放任何资金。Root importer必须复用这些exports，不复制另一套codec。

## GET 与秘密边界

固定Go普通渠道GET/list只省略key；clearChannelInfo不统一mask header_override/setting/param_override。源GetChannelKey另对插件credential做RedactCredentialLines。因此不能借“原Go可见”新增秘密回显。本站既有显式canonical serializer保持：GET/list/search/复制响应、插件ctx/Provider/日志/审计不decode私有raw、不输出密文，也不从raw补回历史setting/header；**不承诺历史GET原字节保真**。Root/proof key查看仍只涉及独立key列。

本Core不自动净化现有payload中任何秘密。未来凭证型header、proxy、插件配置的存储与可见性需独立设计；新增raw基线不是secret viewer，非空未支持header等仍501。

## 验证边界

专属unit覆盖presence/null、精确比较、逐字段漂移、域分离、坏密文/结构/移植、键安全/数组顺序、Go golden与实际私有ORM声明。专属合成PG覆盖旧行迁移、真实ORM元数据、canonical及private同Tx被trigger抑制/改写时回滚、实际readback漂移、健康/priority不失效、copy身份与既有GET不解码秘密。后续完整App授权、真实backfill/并发锁及全域回归由Root资源装配片验收，本Core不先开放任何路由。
