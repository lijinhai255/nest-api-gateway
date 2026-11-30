# User Account Lifecycle Core Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. This is A's exclusive low-level U4 slice; no new subagents. Steps use checkbox syntax. All commits remain held until Root grants the exact manifest window.

**Goal:** Deliver source-aligned repeated soft deletion and irreversible live-credential shredding with retained financial parent rows, without importing Auth/Users into the lifecycle core.

**Architecture:** AccountLifecycleService owns one same-pool transaction and receives a frozen minimal credential plus the host's original Auth actor recheck callback. Namespace/policy/user/credential locks precede mutations; all expected user/credential/key/rule/financial facts are checked again after all side effects. Hosts own proof/HTTP/audit/cookies; Root owns Entity/read/worker/Billing assembly.

**Tech Stack:** Node24/Nest12 ESM TypeScript, PostgreSQL/TypeORM single DataSource, node:test; no new dependency, no Go runtime dependency.

## Global Constraints

- Base `7ebbb38ef2c993bbba1e317de6339918313af24b`; fixed Go `f7561205e2b0da1ce72b885cd917b8baf07ffac0` read-only.
- Root-approved requirements: `work/user-delete-u4/implementation-contract.md`; interface/schema: `work/user-delete-u4/core-contract.md`.
- Only 13 owned paths in that contract. No existing Auth/Users/OAuth/Recovery/Entity/App/index/Usage/TaskJob/Billing edits, no other SQL or applied-migration edits.
- All money writes remain Billing-only; no refund/credit/receipt replay during deletion. Preserve every user/key financial counter and immutable reference.
- Synthetic random PG schemas only; no actual accounts, business/comparison DB, external provider, email/payment call or Go main/listener.
- Chinese function/field/local comments, `.js` imports. Live hash/cipher must be NULL after purge; recoverable softdelete is insufficient.
- Root/soft identities/financial history/source archive are not erased or reassigned. No restore or new root lifecycle.
- Hold stage/commit/push/deploy until exact frozen manifest independently reviewed and Root authorizes.

## Task 1: freeze contracts, source evidence and first RED

**Files:** own core-contract/work report, plan; test/fixtures/go-user-delete-golden.json + user-delete-go-golden_test.go.txt; new test/unit/account-lifecycle-policy.test.mjs and test/integration/account-lifecycle-core.test.mjs.

**Consumes:** approved core signatures and actual source golden: repeated model/Manage soft returns success/version2→3/firstDeletedAt preserved, hard HTTP soft-target scoped error before proof.
**Produces:** real schema/module absence RED and direct core expectations, not fake proof/HTTP success.

- [x] Read Root formal decision, lock exact base and existing namespace SQL, confirm minimal callback shape with B.
- [x] Preserve actual Go4-leaf provenance and copied fixture; no source test execution against business DB.
- [x] Write schema/core test that starts real Auth/Database in random schema, asserts private columns and partial unique behavior; before030 the missing columns/module must fail explicitly, not setup SQL/type bugs.
- [x] Write pure source-policy matrix for role/proof order, repeated soft and hard Scoped restrictions, including self pure preflight returning only proof operation before Root method gate.
- [x] Run fresh archive(base)+tests only using Node24 in own synthetic verification container; save RED log and correct unrelated harness mistakes before product implementation.

Test shape:
```js
await suite.test('030 retains strict live credentials while allowing only fully shredded financial keys', async () => {
  const columns = await db.query("SELECT column_name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='api_keys'");
  assert.ok(columns.rows.some(row=>row.column_name==='purged_at'));
});
await suite.test('repeated soft preserves first deleted_at, all Key bytes and every money fact', async () => {
  const before = await snapshot(target.id);
  const first = await core.execute(input, recheck);
  const second = await core.execute(newProofInput, recheck);
  assert.equal(second.action,'soft_delete');
  assert.equal(await deletedAt(target.id), firstDeletedAt);
  assert.deepEqual(await keyRows(target.id), before.keys);
});
```

## Task 2: 030 + pure policy/namespaces/integrity

**Files:** database/migrations/030-user-lifecycle.sql; account-lifecycle.types.ts/.policy.ts/.namespaces.ts/.integrity.ts.
**Consumes:** Root/B agreed contract, immutable original credential scopes, existing namespace domains.
**Produces:** same-client raw snapshots and expected transformations with no credential/financial leak.

- [x] Implement migration columns and constraints exactly as core-contract: users private purged timestamp/partial username; Keys nullable hash/cipher only for fully shredded private tombstones; preserve023 and every money FK.
- [x] Implement explicit domain business errors/preflight; self does not early-reject Root before host proof, core current actor does backstop. Never stringify invalid role/action aliases into permission.
- [x] Freeze minimum credential/input before first await. Reject malformed internal type/unsafe numbers; do not store GatewayUser money/settings/capability objects.
- [x] Namespace order GO shared→policy exclusive→email→GitHub sorted subjects→affiliate allocation→stable user rows. Read committed and same-pool QueryRunner only. Reject stale preview with fixed409.
- [x] Use private `to_jsonb(row)` snapshots to preserve timestamp microseconds; canonical multiset comparison preserves duplicate rule/credential facts. Never print snapshot/cipher/SQL inputs.
- [x] Red→green pure tests and fresh PG schema constraints, including normal nullable credential reject, two empty purged usernames, soft name occupancy, defaultKey FK retained.

## Task 3: transactional lifecycle vertical core

**Files:** account-lifecycle.service.ts/.module.ts, core PG test.
**Consumes:** callback `(client,frozenIdentity)=>auth.assertSecurityActor(client,frozenIdentity)`, preflight, same-client empty matrix permission plan.
**Produces:** frozen `{targetId,originalUsername,revokedAccessTokens,action}` after commit only.

- [x] Capture full actor/target and credential/key sets before first lifecycle DML; exact original user role/status/identity and finance protected.
- [x] Soft marks deleted_at only if first time, version+1 every successful delete; revoke browsers, DELETE PAT real count; preserve all Keys, factors, OAuth claims and non-PAT flows. Account for real FK cascades without restoring proof.
- [x] Hard FK-safe purge of OAuth/auth flows/proofs/verifications/factors/PAT/sessions/claims, shred all Keys including deleted ones, then scrub User. No ledger/job locks or financial DML.
- [x] Re-read every user/credential/key/permission-plan/selected financial fact after all effects. Admin actor callback at end; self checks expected destruction rather than authenticating its revoked token.
- [x] Test normal/repeat/self/hard/missing/soft/Root/actor gates, finance preservation, actual proof spent across rollback, actor/PAT expiry or revoke while waiting, input mutation after await, identity namespace stale rejection.
- [x] Trigger faults cover suppressed/rewritten User/Key/delete, insertion back into an earlier purged set, finance or actor/rules changed by late side effects. Every failure must fully rollback lifecycle while already-consumed proof stays unusable.

Expected invocation:
```ts
const result = await lifecycle.execute({entry:'admin_delete',targetId,identity},
 (client,frozen)=>auth.assertSecurityActor(client,frozen));
// Only the host may now emit Go success, clear cookies or call best-effort Writer.
```

## Task 4: freeze and integration handoff

**Files:** account-lifecycle/README.md, work/user-delete-u4/core-report.md and freeze artifacts; no Root/B products.
**Consumes:** all own RED/GREEN evidence; Root/B signatures and actual schema metadata.
**Produces:** exact base+owned manifest/archive and explicit unassembled-host boundary.

- [x] Run final fresh full typecheck/build and core pure/PG tests on archived base+owned; copy no unrelated worktree files. Related stable Users/U2/default-token regression and smoke are the final gate.
- [x] Give Root030 field/check metadata, Key financial preservation and no-money-DML guarantees; B gets error/preflight/callback/result contract, self proof-first and audit-after-commit boundaries.
- [ ] Freeze exact13 live/archived hashes, golden provenance and logs, review diff and source lineage. Ask Root independent review, do not stage/commit/push.
- [x] README states internal financial tombstones differ from Go physical storage; actual Auth/Users host, read/worker/financial settlement assembly not yet delivered by this standalone Module.
