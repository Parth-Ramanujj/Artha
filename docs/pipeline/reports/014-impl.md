# Implementation report 014: The agent Nidhi in AI Workforce

| | |
|---|---|
| Plan | `docs/pipeline/plans/014-seller-agent-workforce.md` |
| Branch | `feature/012-seller-hub-onboarding` (plans 012, 013, 014 and 020 are together on this one branch) |
| Base commit | `f6d92210` |
| Last commit | the commit that holds this file, on this branch; not pushed |
| Written by | Claude, 2026-12-29 (the owner asked Claude to build this, not Antigravity) |

> Report what happened, not what was intended. If a command was not run, it says so.

## 1. Tasks done and not done

| Task | Status | Note |
|---|---|---|
| 1. The agent on the server | DONE | `seller`, 999 a month; the team stays 9999 |
| 2. Renewal brings new features | DONE | |
| 2b. The expiry job stops with the plan | DONE | |
| 3. The agent in the dashboard | DONE | Agents, Hired, Partners, Price list, Brochure |
| 4. Docs | DONE | |
| 5. Report | DONE | This file |

## 2. Files changed

| File | New / Changed | What changed |
|---|---|---|
| `src/modules/ai-workforce/workforce-catalog.ts`, `ai-workforce.dto.ts` | Changed | The agent |
| `src/modules/ai-workforce/ai-workforce.service.ts` and its spec, `src/modules/auth/auth.service.ts` | Changed | Renewal adds missing features; the old end date is always put back when a renewal is refused |
| `src/modules/seller-hub/document-expiry.service.ts` | Changed | No warnings after the plan ended |
| `dashboard/src/components/ai-workforce/` (`agents.ts`, `costs.ts`, `agents.test.ts`, `Brochure.tsx`, `Brochure.css`) | Changed | The agent, its cost estimate, the brochure |
| `docs/partner-api.md`, `docs/ai-agents-api-guide.md`, `docs/ai-workforce-setup-steps.md` | Changed | The new agent |

## 3. Deviations from the plan, and why

- **Added, not in the plan**: `AuthService.restoreExpiry`, used when a renewal is refused. The older
  code could not put back an end date that had already passed. It has a test. The owner was told
  about it separately; it should not wait long for release.
- The plan accepted a third page in the printed brochure. Print rules were added instead, so it is
  2 pages again.
- Saving the warning stage moved into its own method, because it must also be saved when no warning
  is sent.

## 4. Commands run, with real output

9 places were broken on purpose, one at a time. Every one was caught by a test.

### Final checks, on the code of all four plans together

```
$ npx jest --maxWorkers=2 --shard=1/2
Test Suites: 1 failed, 1 skipped, 264 passed, 265 of 266 total
Tests:       2 failed, 9 skipped, 3933 passed, 3944 total
$ npx jest --maxWorkers=2 --shard=2/2
Test Suites: 1 skipped, 265 passed, 265 of 266 total
Tests:       1 skipped, 3253 passed, 3254 total
```

The 2 failures are in `src/config/feature-flags.spec.ts` (compose files, not touched here). They come
from the Windows line endings of `docker-compose*.yml` in this checkout: with LF endings the same
spec passed 10 of 10. The files were put back as they were.

```
$ npx jest --config ./test/jest-e2e.json test/tenant-isolation.e2e-spec.ts
Test Suites: 1 passed, 1 total
Tests:       7 passed, 7 total
$ eslint --quiet on all 1,414 .ts files of src and test, in six parts:
  7 errors, all in src/core/plugins/sandbox/capability-router.spec.ts (not touched here, already in the
  base commit; commit d35ff528 on the live branch fixes that file). No error in any other file.
  (In one run it ran out of memory on this 8 GB computer. Warnings were not listed.)
$ npx tsc -p tsconfig.build.json --declaration false --outDir dist      exit 0
$ (dashboard) npm run lint                   0 errors, 18 warnings, none in a new file
$ (dashboard) node tests                     491 pass, 0 fail
$ (dashboard) npx vitest run src/components/seller-hub      27 passed
$ (dashboard) typecheck, i18n:check, vite build             exit 0
```

`nest build` and `tsc -b` were NOT RUN as such: `node_modules` in this worktree is a link to the
owner's folder. `nest build` shows one false type error there (TS2883 in
`src/config/response-compression.ts`), and `tsc -b` would write into the shared folder. Their parts
ran separately, as above.

### In the browser, on a throwaway local server with an empty database

Real server and real dashboard build together, removed afterwards. Nidhi was hired for a test business; its key opens Seller Hub and gets 403 on Campaigns. As super
admin: Agents shows Nidhi at 999 and "All 7 agents" for the team; Hired lists the hire; Price list has
its row; the Partners edit window shows retail 999 and 599 for the partner; the Brochure says "7
trained specialists". A partner with an empty wallet could not hire (400), and after a refused
renewal of an ended hire the key stayed closed (401 before and after).

## 5. Open questions and known gaps

- **Nidhi is on sale as soon as this is deployed**, in all tabs and on the public brochure. The name,
  999 for her and 9,999 for the team of 7 are defaults that the owner has not confirmed.
- Today Nidhi keeps papers and applications in order. She does not list products or send stock. The
  texts say so.
- The saved price list and the partners with fixed prices on the live server were not looked at.
- `scripts/workforce-test-setup.mjs` fails on its second run (409 while the team hire runs). Older
  fault, not fixed.
- Step 0 of `docs/ai-agents-api-guide.md` tells every agent to connect WhatsApp first; Nidhi does not
  need it. Not changed.
- AI Workforce and the brochure are in English only, as before.
