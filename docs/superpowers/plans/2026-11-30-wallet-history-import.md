# Wallet History Import Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use executing-plans task-by-task. Steps use checkbox (`- [x]`) tracking.

**Goal:** 原子导入Go非空兑换码和充值订单，完整核对字段且不重放任何信用额。

**Architecture:** 在既有独立库 GoSnapshotImporter 增加显式白名单行映射、密钥重加密、空库/锁/序列检查与统一compare。历史兑换轮次固定0，订单is_historical=true；没有钱包记账入口或外部支付调用。

**Tech Stack:** Node24、Nest/TypeORM唯一PG池、node:test、隔离Docker容器与随机schema。

## Constraints

- 仅 importer、test/integration/go-snapshot-wallet.test.mjs 与本域文档；不改App/index/settings/迁移。
- 不读取或修改Go数据库、真实compare库或私有快照；只用合成无真实秘密fixture。
- 旧快照未带redemptions/top_ups时兼容空数组；已有表行格式错误明确失败。
- 保留来源ID、0历史owner、软删和原始时刻；只存hash/密文，导入不生成wallet_transactions/ledger。

## Tasks

- [x] 先写非空历史导入、字段/密文/余额、空库/序列与回滚测试并观察RED。
- [x] 增加显式行映射、统一compare、空库/表锁与序列推进。
- [x] 验证每个映射字段篡改均可检测，失败不落部分来源记录，资金表为空。
- [x] 独立容器tsc +随机schema新旧导入回归，检查自有diff并独立提交。

## Verification evidence

2026-11-30：原导入器在已有top_ups目标上出现 Missing expected rejection，证明缺少空库检查和原生映射；完成后新旧套件14/14。追加NUMERIC低有效位回归再观察true!==false，改用规范十进制后最终新旧真实PG套件15/15。独立容器tsc和本地npm run typecheck均exit0。全部数据为合成fixture/随机schema，不读取或修改真实Go/compare库。
