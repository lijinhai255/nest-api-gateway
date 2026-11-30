# Go Router Inventory Implementation Plan

> **For agentic workers:** Execute the following checked steps with test-driven-development; this slice does not change business code.

**Goal:** 固定Go源码的全部路由声明形成可重算清单，区分前端模板未直接涉及的入口与未解析动态注册。

**Architecture:** Node词法扫描和平衡分隔符，有限解释SetRouter调用链、Group/Use快照、作用域与静态权限表；不执行Go/插件，不推断运行态业务实现。每条保留源码、条件、注册链、完整中间件证据及前端形状对照。未知单列。

**Tech Stack:** Node24内置fs/crypto/child_process/path；node:test，合成Go路由fixture。

- [x] 先写Use时序、helper/shadowing、静态表与动态注册边界fixture并观察RED。
- [x] 实现scripts/audit-go-router.mjs，可传Go目录、期望commit、输出/检查路径，不写Go。
- [x] 扫描固定f7561205e2b0da1ce72b885cd917b8baf07ffac0生产router文件，核对登记点全有resolved或unknown去向。
- [x] 保存go-router-routes.json和README，展示验收样例与所有未知边界；重复计算校验确定性，不计完成率。

## Verification evidence

2026-11-30：缺失解释器先RED；新增条件Use/helper文字位置/动态frontend候选/TokenAuthReadOnly/输出保护分别观察RED后修复，最终8/8通过。固定来源11生产文件，408模板声明、346独立注册点（341resolved+5unknown），生成后--check逐字节一致。手工核对权限表49行、MJ两次挂载、Responses Use时序、命名参数/2catch-all、NoRoute/NoMethod与运行期registry未知。原Go router工作树保持clean；没有数据库或外部请求、没有业务文件修改。
