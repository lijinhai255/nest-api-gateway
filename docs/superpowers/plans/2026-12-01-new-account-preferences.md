# New ordinary account preferences implementation plan

> **For agentic workers:** Use executing-plans task by task. Parent authorized this narrow slice; do not delegate, stage the C-owned helper, or alter Users/Root/old data.

**Goal:** Password registration and new GitHub OAuth role1 accounts persist the same final default preferences as the fixed Go source.

**Architecture:** Reuse C's frozen pure `ordinaryAccountPreferencesJSON()` only inside the two branches that insert a new ordinary account. Write its deterministic JSON in the existing account/identity/credits transaction and verify actual persisted settings before success. Existing account login, binding, legacy migration, Root setup, imported/history rows and credential policy do not change.

**Tech Stack:** NestJS 12 / TypeScript / Node24, PostgreSQL through existing DatabaseService transaction, native node:test and local OAuth transport.

## Source and dependency boundary

- Fixed Go `f7561205e2b0da1ce72b885cd917b8baf07ffac0`: `controller/user.go:276-286` constructs role1 `cleanUser` without caller settings then `Insert`; `model/user.go:675-711` inserts zero-value `dto.UserSetting` and finishes the role sidebar; `controller/oauth.go:511-576` sets ordinary role and uses `InsertWithTx` + `FinalizeOAuthUserCreation`; `model/user.go:740-768` and `generateDefaultSidebarConfigForRole:225-280` define final values. `relaykit/dto/user_settings.go` keeps gotify_priority zero and omits other zero fields.
- Frozen external C dependency `src/common/account-preferences.ts`: export `ordinaryAccountPreferencesJSON():string`; git blob `16dffe25e51852f9287e4179fced13da27cbe85b`, SHA256 `ffc2f8cd1b38b4b88e29c4f9ce24bccd6813b40322d785889ebf47c5c8f75597`. No arguments/roles/SQL; only role1 newly created hosts may call. Do not edit/stage it.
- C Go runtime golden `test/fixtures/go-ordinary-user-setting.json`, SHA256 `267a4f43075518a74b58c5882de5090bb446f722a726b4357002093207e4d29d`. Exact final payload is gotify_priority:0 plus sidebar_modules JSON string containing chat/console/personal and no admin block. C owns that file and its independent Go evidence.
- Test tree is fixed parent commit `514ae4f51ec7fb4a55e6f5adc739c3ca168d2107` plus owned paths and those two hash-checked external files. Root chooses commit ordering so the helper exists before this slice is released.

## Owned paths

1. `src/modules/recovery/recovery.service.ts`: replace only newly inserted password user's `{}` setting with the helper result; verify sameTx persisted setting, keeping existing verification/credits/defaultKey order.
2. `src/modules/oauth/github-oauth.service.ts`: use helper only after existing/legacy identity branches return and only for new role1 INSERT; verify final persisted setting after Auth completes its last_login_at/session writes and before the host transaction returns.
3. `test/integration/new-account-preferences.test.mjs`: true local HTTP/PG contract and failure atomicity tests; only provider/mail delivery are synthetic.
4. `src/modules/recovery/README.md` and `src/modules/oauth/README.md`: explain new-account-only defaults and transaction boundary.
5. This plan.

No migrations, App/index/Settings/Auth serializer/Users edits, Root changes, imported-row backfill or server/business database mutations.

## One deliverable, TDD

- [x] Write actual password signup and first GitHub signup expectations against hash-checked Go golden; current `{}` setting must fail. Assert stored setting, safe auth `setting` and `sidebar_modules`, ordinary role/no admin preference, ignored client settings, and exact public sidebar string.
- [x] Run RED in a random synthetic PG schema with Node24 and dedicated output. Do not infer success from static code or C's tests.
- [x] Insert the pure helper string in each existing new-user transaction. Preserve raw existing/imported/root settings, all monetary calculations, affiliate allocation locks, defaultKey behavior and OAuth state lifecycle.
- [x] Validate actual new-user setting persistence; a trigger that rewrites it (including the final last_login_at update) must roll back user/identity/receipt/wallet/defaultKey/verification effects, with no successful response or reward claim.
- [x] GREEN signup and new OAuth values; repeated OAuth/login/refresh and existing legacy/custom preferences remain byte-identical. Root settings/bootstrap receipts remain unchanged; no defaults are backfilled.
- [x] Run related Recovery/defaultKey/022 signup/GitHub/Root setup and privacy tests as appropriate; compile fixed tree plus exact external dependency and current callers without shared output overwrites.
- [ ] Freeze exact owned paths and dependency hashes, independent review, hold commit for Root ordering. No push/deploy.

The Go finishing methods update sidebar settings after creation; this slice writes the same final happy-path value atomically with the Nest account/credit transaction. Sidebar preference flags do not grant HTTP permissions or advertise unsupported runtime capabilities.

## Fixed evidence

- Initial real HTTP RED: password/GitHub inserts stored `{}` instead of the hash-pinned Go golden; BEFORE/AFTER INSERT rewrites also falsely succeeded. Correct implementation passed the initial8 scenarios. Root actual stored setting is empty string and remains unchanged, rather than being initialized as an ordinary user.
- Parent identified the last Auth write boundary. The same HTTP host with AFTER UPDATE OF last_login_at rewriting new setting reproduced200 instead of500. A new-account-only private marker now requires a real read after completePrimaryLogin and before transaction return. User/claim/credit/defaultKey/session rollback and no refresh Cookie are verified. No Auth function was changed.
- Final fixed514+owned implementation+two exact external dependencies: fresh TypeScript compile and9/9 focused HTTP/PG scenarios passed. Repeated related8 suites passed89/89 (Recovery, defaultKey, creation credits, zero rewards, GitHub, self privacy and new prefs). Current combined working tree noEmit typecheck also passed. No shared output overwrite, real provider/mail request or business data access.
- C helper/golden are now committed unchanged in8a5cfe7b8b91d6d7f44b08db82431187ed025451. Root6074db147774845857334037f5e49c64d8727a71 is the intended integration parent. Exact owned six-path freeze and evidence live under work/new-account-preferences; commit stays held for independent Root review.
