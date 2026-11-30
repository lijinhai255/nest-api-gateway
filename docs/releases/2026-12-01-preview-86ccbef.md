# GitHub与锁等待到期修复预览发布

已发布后端`86ccbefaa3b345837cf4de837c54a925b2db8c78`，前端仍`4b59886b99f1beb0c7971c8253de887ed7cf14ff`。访问[预览](https://api-docs.allstack.me)和[Swagger](https://api-docs.allstack.me/docs)。范围为026 GitHub及邀请码三入口、027内部权限实体和a16f9d6凭证锁后真实到期重验；不含后续OpenAI tools、U1用户管理或私密备注修复候选。

- 固定Git源码 `/source/nest-api-gateway-86ccbef.tar.gz`，SHA256 `4abcba5b2e7744a6be4c2bdbb1a6dd43437e111d66f17f883119f096bfcf90c2`。前端源码SHA仍`e3c9e6a03841e7c689fde0fadff9eac233cf277bb11fa24c89b8a255df2545ac`。
- API loopback3317、前端3524、显式独立Worker；同一Go复制库、同一主密钥。升级前保留pg_dump/财务字段/Caddy；升级后quota/used/request/推广字段逐字不变，历史bootstrap0、marker1。没有重新导入、补钱或激活源会话。
- 真实库026/027迁移内容SHA逐字匹配Git；display_name为TEXT、非空邀请码唯一索引存在、内部权限仅3条seed、OAuth claims为0。027没有开放HTTP权限或加载私有Casbin。
- GitHub仍按复制配置关闭，未配置外部OAuth App/真实授权。HTTPS文档包含state/callback/Root绑定清理，错误state403、旧setup完成形状不变；当前两个公开GitHub开关为false。
- 页脚通过部署PUBLIC_FOOTER_HTML追加前后端精确源码链接，不改Go原Footer。两个下载SHA均验证；浏览器实际显示两个链接及原New API署名，后端href指向本版本包。
- 新API/前端/Worker运行无OOM、原Go200；原生任务未认证401、缺失源码/静态404通过。只切api-docs站点，旧2a400cb三个容器停止保留。
- 回退脚本已上传并保留025 signed历史保护；若存在GitHub claim/活跃会话或待完成仪式，不允许切回缺026的旧代码。脚本准备与编译通过，未在线演练回退/数据库恢复。

完整候选232unit/16contract/468PG及HTTP/5smoke和随后8项锁等待及149关联覆盖见[验证记录](../verification.md)。真实账号正向登录、第三方外部服务和全量Go替换仍待验收。
