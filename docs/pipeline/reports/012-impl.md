# Implementation report 012: Seller Hub, marketplaces and onboarding tracker

| | |
|---|---|
| Plan | `docs/pipeline/plans/012-seller-hub-onboarding.md` |
| Branch | `feature/012-seller-hub-onboarding` (plans 012, 013, 014 and 020 are together on this one branch) |
| Base commit | `f6d92210` |
| Last commit | the commit that holds this file, on this branch; not pushed |
| Written by | Claude, 2026-12-29 (the owner asked Claude to build this, not Antigravity) |

> Report what happened, not what was intended. If a command was not run, it says so.

## 1. Tasks done and not done

| Task | Status | Note |
|---|---|---|
| 1. Constants and the 14 marketplaces | DONE | The seed was generated from section 10 of the plan by a script, not retyped |
| 2. Tables, entities, migration | DONE | Forward and back on SQLite. On a PostgreSQL engine (PGlite) forward only; see section 5 |
| 3. Service | DONE | |
| 4. Controller, module, feature gate | DONE | 5 routes |
| 5. Dashboard wiring | DONE | Feature `sellerHub`, page `/seller-hub`, 14 locale files |
| 6. The page | DONE | Board, table, Details, Marketplaces, add and edit form, Gujarati and Hindi |
| 7. Report | DONE | This file |

## 2. Files changed

| File | New / Changed | What changed |
|---|---|---|
| `src/modules/seller-hub/` (`seller-platforms.ts`, `seller-hub.service.ts`, `.controller.ts`, `.module.ts`, `dto/seller-hub.dto.ts`, two entities, specs) | New | The module |
| `src/database/migrations/1794000000000-AddSellerHub.ts` and its spec | New | `seller_platforms`, `seller_channels` |
| `src/app.module.ts`, `src/database/data-source.ts`, `scripts/pg-uuid-smoke.js` | Changed | Registration |
| `src/modules/auth/features.ts`, `role-coverage.spec.ts`, `test/tenant-isolation.e2e-spec.ts`, `src/modules/business/business-erasure.ts` | Changed | Feature gate, coverage, deletion with the workspace |
| `dashboard/src/pages/SellerHub.tsx`, `.css`, `components/seller-hub/*`, `types/sellerHub.ts`, `i18n/marketing/{gu,hi}/seller-hub.json` | New | The page |
| `dashboard/src/App.tsx`, `components/navItems.ts`, `utils/features.ts` and test, `services/api.ts`, 14 files in `i18n/locales/` | Changed | Route, menu, permission, calls, menu texts |
| `dashboard/src/components/growth/PageTabs.tsx` | Changed | Keyboard focus follows the tab that is really open, also when a page refuses the change |
| `openapi.json` | Changed | Regenerated, only additions |

## 3. Deviations from the plan, and why

- A tracker row is created with `insert()` and changed with `update()` of only the sent fields, where
  the plan says "Save". Two saves at the same moment lost one change on a PostgreSQL engine with
  `save()` (30 of 30 forced overlaps), and could bring back a row of a deleted business.
- One file more than planned: `components/seller-hub/parts.tsx`, shared by the Details window and the
  cards. One test file more: `SellerHub.test.tsx`.
- `SellerHub.css` gives this page's selects their arrow back. In the rest of the dashboard a rule in
  `App.css` removes the arrow; that is older and was left alone.
- Dates before 2000 and after 2099 are refused in the browser, because the API refuses them with a
  bare "Bad Request".

## 4. Commands run, with real output

Broken on purpose, one change at a time: no business filter in the tracker lookup, hidden-marketplace
check removed, start-up without its error handling, focus code removed, going back after a refused
save removed. Every one was caught by a test.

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

Real server and real dashboard build together, removed afterwards. A customer key sees "Seller Hub" under Online selling. The board and the table show the 14
marketplaces; a status changed in the table was saved ("1 live, 1 in progress"); the Details window
opens; at 375 px in Gujarati the page does not scroll sideways. The super admin changed the fee note
of Meesho and saved it. With a customer key both admin routes answer 403, without a key 401, and the
second business sees an empty tracker.

## 5. Open questions and known gaps

- Not run on a real PostgreSQL server. On PGlite only the new migrations and the save routes ran.
- The marketplace facts (papers, fees, links) are notes from 29 December 2026. Some come from
  secondary sources and say so. Nothing behind a seller login was seen.
- Existing keys do not get the page by themselves; the super admin adds "Seller Hub" to the customer.
- An old business key with the admin role and no feature list would pass the two admin routes, as on
  other admin routes. New keys of that kind are refused. Whether the live server has one was not checked.
- The page body is translated to Gujarati and Hindi. In the other 11 languages it is in English. No
  second person has read the translations.
- A real phone, a screen reader, Firefox and Safari were not tried.
- **Merge**: against `origin/feat/deal-contact-link` at `d35ff528` two files conflict,
  `scripts/pg-uuid-smoke.js` and `src/modules/business/business-erasure.ts`; both need "keep both
  sides". Then run `npm run openapi:export`.
- Tasks 4 to 6 must go into one commit: a dashboard test compares the feature lists of both sides.
