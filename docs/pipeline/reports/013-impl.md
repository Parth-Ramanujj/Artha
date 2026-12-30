# Implementation report 013: Business details, papers and readiness

| | |
|---|---|
| Plan | `docs/pipeline/plans/013-seller-profile-documents.md` |
| Branch | `feature/012-seller-hub-onboarding` (plans 012, 013, 014 and 020 are together on this one branch) |
| Base commit | `f6d92210` |
| Last commit | the commit that holds this file, on this branch; not pushed |
| Written by | Claude, 2026-12-29 (the owner asked Claude to build this, not Antigravity) |

> Report what happened, not what was intended. If a command was not run, it says so.

## 1. Tasks done and not done

| Task | Status | Note |
|---|---|---|
| 1. Checks for Indian business numbers | DONE | |
| 2. Tables, entities, migration, erasure | DONE | |
| 3. Business details | DONE | |
| 4. Paper records | DONE | |
| 5. Readiness | DONE | |
| 6. Expiry notifications | DONE | First check one hour after start, then hourly |
| 7. Dashboard | DONE | |
| 8. Privacy policy | DONE | The owner still has to approve the text |
| 9. Report | DONE | This file |

## 2. Files changed

| File | New / Changed | What changed |
|---|---|---|
| `src/modules/seller-hub/` (`seller-validators.ts`, `seller-profile.service.ts`, `seller-documents.service.ts`, `readiness.ts`, `document-expiry.service.ts`, DTOs, two entities, specs) | New | Business details, papers, readiness, warnings |
| `src/database/migrations/1794100000000-AddSellerDocuments.ts` and its spec | New | `seller_profiles`, `seller_documents` |
| `src/modules/business/business-erasure.ts` | Changed | Both tables are deleted with the workspace |
| `src/modules/conversation/entities/notification.entity.ts` | Changed | Type `document_expiring` |
| `dashboard/src/components/seller-hub/` (`ProfileTab.tsx`, `DocumentsTab.tsx`, `DocumentForm.tsx`) | New | Two tabs |
| `dashboard/src/pages/Notifications.tsx` | Changed | The new entry; a link is shown only when this key may open the page |
| `dashboard/public/privacy-policy.html` | Changed | Section on Seller Hub |

## 3. Deviations from the plan, and why

- Changes write only the sent fields with `update()`, not `save(row)`: that would undo a warning
  recorded in between, or bring back a deleted row.
- The privacy text was changed after the review: "while it can open Seller Hub, and can ask us to
  delete them after its plan has ended". The first text was not true for a customer whose plan ended.
- GSTIN, PAN and IFSC have a pattern instead of a length limit, so a pasted number with spaces is no
  longer cut. A full account number pasted into "Last 4 digits" is refused, not cut to its first four.
- The button says "Show papers", and it is switched off while the Documents tab is open.
- The pincode rule is "6 digits, and the first is not 0".

## 4. Commands run, with real output

17 places on the server and 12 in the dashboard were broken on purpose, one at a time. Every one was
caught by a test.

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

Real server and real dashboard build together, removed afterwards. GSTIN `27AAPFU0939F1ZO` was refused with "This GSTIN is not valid. Check all 15 characters.";
`27AAPFU0939F1ZV` was saved. IFSC typed as "HDFC 0001234" was saved as `HDFC0001234`. With GSTIN,
bank and pickup address filled in, Amazon India went from 0% to 100% and Flipkart to 42%. A paper
that expires in 20 days gave the warning above the tabs, in English and in Gujarati.

## 5. Open questions and known gaps

- The Aadhaar check covers only the number field of ID proof, address proof and other papers. A person
  can still type one in a label or a note.
- The 50-paper limit is counted before the insert; requests at the same moment can go slightly over it.
- A server that restarts more often than once an hour would never send an expiry warning.
- After a plan ends, the details stay stored until the workspace is deleted.
- PAN, GSTIN and the last 4 bank digits are stored unencrypted in the database; the plan does not ask
  for more. Only the copies of papers (plan 020) are encrypted.
- **Owner**: approve the privacy text, and run `/legal` before release.
- Not run on a real PostgreSQL server.
