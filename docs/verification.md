# 验证记录：2026-11-30

## 后端

- Node.js24：类型检查、Nest构建通过；npm依赖审计0 vulnerabilities。
- 单元测试11/11：上游协议、主机白名单、模型映射、SSE、重定向、响应上限、取消/超时、文本预算和Relay生命周期。
- 真实PostgreSQL隔离集成47/47：认证、用户、API Key、渠道、账务和完整App调用链。随后新增的状态能力回归1/1通过。
- 冒烟5项通过：启动/健康、Swagger/OpenAPI、匿名模型调用拒绝、Worker关闭和非法端口。
- 完整链路：root初始化→普通用户→分配额度→渠道→Key→普通调用→Playground SSE→用量/仪表盘→费率配置→错误退额/未知用量保留→删除Key即时失效。
- 独立审查发现的路由冲突、预留期间取消、中途usage误结算、退额整数溢出、定价endpoint形状均补回归后关闭；复核无新增P1/P2。

自动测试的上游为本地HTTP协议样本，**没有调用真实付费模型**，因此没有真实厂商效果/费用验收结论。

## 前端

独立提取、冻结安装、类型检查、生产构建、迁移fixture83/83通过；新增导航兼容回归25/25通过。全量lint继承上游147 errors/66 warnings，涉及的87文件提取时字节一致；本次修改文件lint通过，完整说明保存在前端 `docs/VERIFICATION.md`。

真实浏览器已通过5173同源代理登录Nest3100并显示控制台；模型/费用/日志/渠道/Key的HTTP完整行为由后端契约测试验证。没有宣称所有原版前端菜单都已支持。

本次导航修改搜索并阅读 Modern Web Guidance `navbar`；只补既有能力映射，没有新增响应式布局或Popover模式。

## 部署

服务器43.135.178.253上真实构建Node24多阶段镜像，并以非root用户运行独立API容器；专用PostgreSQL保持独立数据卷。API只发布宿主回环3310，数据库只发布回环35439，Caddy通过Docker网络代理。

`https://api-docs.allstack.me/docs` 与 `/docs-json` HTTPS200；文档包含53路径/63操作。证书校验正常。现有Go网关 `https://ai.allstack.me/api/status` 在新增代理后仍200。新增域名之前保留Caddy配置备份，验证通过后重载。

文档之外的真实厂商、异步任务和商业生产能力仍需按 README 范围继续实现与验收。

## 2026-11-30 TypeORM 持久化升级（本地验证）

- Node.js 24.21.0、TypeORM 1.1.3、pg 8.23.1；官方 npm registry 安装，无 force/legacy-peer-deps，npm audit 0 vulnerabilities。
- 先在原 pg 实现运行新用例，确认 `DatabaseService must own the real TypeORM DataSource` 断言失败，再实现。
- `npm run typecheck`、`npm run build` 通过；独立 `work/typeorm-dist` 编译及新 ORM 套件首轮通过。
- 最终 `npm run test:unit` **11/11**、`npm run test:integration` **57/57**（原 47 + ORM 10）、`npm run smoke` **5/5**。
- ORM 新集成在随机 `typeorm_test_*` schema 先按旧 SQL 建表并登记原文，再写入用户/渠道/Key/账务/日志；切换 DataSource 后验证数据和表集合未变。包括真实关系、历史 ID 无新增 FK/cascade、URL search_path、BIGINT、安全结构化 RETURNING、事务 Repository/SQL 回滚、并发行锁、迁移校验失败清理/重试、销毁重启。
- 原四个历史 `.sql` 内容没有变化。生产源码不再创建独立 pg.Pool；TypeORM 是唯一连接池所有者。
- 本次未运行真实付费模型请求、未部署或重启现有服务、未修改 Go 数据库；该记录不表示新版本已经上线。Go/Nest/未来 Python 各自维护独立数据库。
