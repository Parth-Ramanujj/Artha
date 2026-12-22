# Review 004: Import old WhatsApp phone chats and read them like WhatsApp

| | |
|---|---|
| Plan | `docs/pipeline/plans/004-old-chat-archive.md` |
| Report | `docs/pipeline/reports/004-impl.md`: **missing** (Antigravity wrote none) |
| Diff reviewed | uncommitted working tree of `D:/testing/Artha-004-old-chat-archive` against `84475486` (nothing was committed), as of 2026-12-22 18:09 |
| Round | 1 (first review) |
| Reviewed by | Claude, 2026-12-22 |

## 1. Verdict

**APPROVE**

Every task of the plan is in the code, the tests cover the cases the plan asked for, and no
Blocker or Major was found. The owner asked to review and ship without waiting for the report,
so this review was done on the working tree, against the pipeline rule (see m1).

## 2. Findings

| ID | Severity | File:line | What is wrong | Why it matters | Exact fix |
|---|---|---|---|---|---|
| m1 | Minor (process) | `docs/pipeline/reports/` | No implementation report, and the work was left uncommitted on `feature/004-old-chat-archive` | The reviewer cannot tell what the implementer ran or skipped; uncommitted files can change under review | Next plan: commit on the feature branch and write `reports/NNN-impl.md` before asking for review |
| m2 | Minor | `src/modules/chat-archive/chat-archive.service.ts:120` | The whole file (up to 50 MB of text, 200,000 messages) is parsed and inserted inside one request | A very large import holds one request for seconds | Accepted by the plan (section 6); move to the queue if imports become common |
| m3 | Minor (not this diff) | `src/modules/username-lookup/username-lookup.controller.ts` | Prefix `username-lookup` is in neither list of `src/modules/auth/features.ts`, so `features.spec.ts` fails on the base `84475486` too | Feature-limited keys are denied the route (fail closed), and the test stays red | Owner of commit `fe012a9f` adds `'username-lookup'` to the right feature in `FEATURE_CONTROLLER_PATHS` |

Found outside this diff and fixed by Claude: `global-route-fence-coverage.spec.ts` failed on
`whatsapp-logs.controller.ts :: register` (added earlier by Claude, commit `55e6b604`). It is
now in the allowlist (commit `cf10dd9c`, the route checks ownership with `assertSession`).

## 3. Fix instructions for Antigravity

None. No Blockers or Majors.

## 4. What was verified, and how

| Check | Command or method | Result |
|---|---|---|
| Lint (backend, touched files) | `npx eslint src/modules/chat-archive src/modules/privacy <migration> <spec> plugin-installer.ts features.ts app.module.ts data-source.ts` | 0 problems |
| Typecheck (backend) | `npx tsc --noEmit -p tsconfig.json` | only the known `response-compression.ts` TS2883 caused by the linked `node_modules` folder |
| Tests | `npx jest src/modules/chat-archive src/modules/privacy src/modules/auth src/database --maxWorkers=4` | 347 passed, 2 failed: m3 and the `register` allowlist (both outside this diff; `register` now fixed) |
| Dashboard | `npx tsc -b`, `npx eslint` on `OldChats.tsx`, `App.tsx`, `Layout.tsx`, `vite build`, `locales.test.ts` | all pass (13/13 locale tests) |
| Business deletion | `npx jest src/modules/business` (Antigravity also added both tables to `ERASED_TABLES` in `business-erasure.ts`, not in the plan but right) | 45 passed |
| Plan compliance | read each task against the files | Tasks 1-6 present: parser, entities and migration, service, controller with `@RequireUnscopedKey` and core path, erase-person step, page with route, menu item and 14 labels |
| Security | read controller and service | every query filters `businessId`; another business's id gives 404; writes need OPERATOR; zip read is size-capped through `readEntryData`; no `dangerouslySetInnerHTML`; logs carry only ids and counts |

**Not verified**: the page was not opened in a browser; the migration was not run on
PostgreSQL (only on in-memory SQLite in its spec); real phone exports were not tried, only the
three made-up fixtures; the full backend test suite was not run.

## 5. Coach note for the owner

Ask Antigravity for the report and commits before calling a review: without them the review
trusts a working folder that can still change. Before deleting the phone account, import one
real exported chat and check it reads right.
