# Implementation report 020: Encrypted copies of the papers

| | |
|---|---|
| Plan | `docs/pipeline/plans/020-seller-document-files.md` |
| Branch | `feature/012-seller-hub-onboarding` (plans 012, 013, 014 and 020 are together on this one branch) |
| Base commit | `f6d92210` |
| Last commit | the commit that holds this file, on this branch; not pushed |
| Written by | Claude, 2026-12-29 (the owner asked Claude to build this, not Antigravity) |

> Report what happened, not what was intended. If a command was not run, it says so.

## 1. Tasks done and not done

| Task | Status | Note |
|---|---|---|
| 1. Encryption for files | DONE | AES-256-GCM with the key from `GOOGLE_TOKEN_ENCRYPTION_KEY` |
| 2. Columns | DONE | |
| 3. Upload, download, delete | DONE | PDF, JPG, PNG, up to 5 MB, checked by content |
| 4. Deleting a business deletes its files | DONE | |
| 5. Dashboard | DONE | |
| 6. Privacy policy | DONE | The owner still has to approve the text |
| 7. Report | DONE | This file |

## 2. Files changed

| File | New / Changed | What changed |
|---|---|---|
| `src/modules/integrations/google/google-token-crypto.ts` and its spec | Changed / New | `canEncrypt`, `encryptBytes`, `decryptBytes` |
| `src/database/migrations/1794200000000-AddSellerDocumentFiles.ts` and its spec | New | File columns |
| `src/modules/seller-hub/seller-documents.service.ts`, `seller-hub.controller.ts`, `entities/seller-document.entity.ts`, spec | Changed | Upload, download, delete |
| `src/modules/business/business.service.ts` and specs, `src/modules/trial/trial.service.spec.ts` | Changed | Files go with the business |
| `src/modules/audit/entities/audit-log.entity.ts` | Changed | Audit entries for the copies |
| `dashboard/src/components/seller-hub/DocumentsTab.tsx`, `DocumentForm.tsx`, `pages/SellerHub.tsx`, `services/api.ts`, `types/sellerHub.ts`, gu and hi texts | Changed | Saved copy column |
| `.env.example`, `docs/ai-agents-api-guide.md`, `dashboard/public/privacy-policy.html`, `openapi.json` | Changed | Settings, API, policy |

## 3. Deviations from the plan, and why

- **Stricter than the plan**: without S3 storage uploads are allowed only when `NODE_ENV` is exactly
  `development` or `test`. The plan refused them only for `production`, but the Docker image sets no
  `NODE_ENV`, so a live server would have accepted papers onto a disk that is wiped at restart.
- The column is "Saved copy" and the button "Replace copy", because "Copy" and "Replace" already have
  another translation.
- The temporary address of an opened copy is released when its tab closes, not after one minute: after
  a minute the browser's own download button failed.

## 4. Commands run, with real output

At least eight places in the dashboard were broken on purpose; every one was caught by a test.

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

Real server and real dashboard build together, removed afterwards. Through the real API: a PDF was saved, stored encrypted (221 bytes, not starting with `%PDF`), and came
back byte for byte with `attachment` and `no-store`. An HTML file was refused with 400. The second
business got 404 for reading and for uploading. The Documents tab shows View and Replace copy.

## 5. Open questions and known gaps

- **Not to go live before the owner answers two questions**: does the live server have S3 (or R2)
  storage and `GOOGLE_TOKEN_ENCRYPTION_KEY`? May every operator login of a business, and a reseller
  that manages it, open the copies? Without storage and key the server refuses every upload and the
  page says why; the rest of Seller Hub works.
- Never tried with a real S3 or R2 bucket, only with a small imitation of one.
- If the encryption key is changed or lost, the saved copies cannot be opened any more.
- An upload that finishes exactly while its business is being deleted could leave one encrypted file
  without a record. Not seen, follows from the order of the steps.
- The files are not scanned for viruses. They are only offered as a download.
- Not run on a real PostgreSQL server.

## 6. Changed on 2026-12-30: four gaps closed

The owner asked to close four gaps in what exists, with no new feature and no commit.

| Gap | Now |
|---|---|
| Everyone with Seller Hub could open tax and bank details and copies of papers | Two permissions. `sellerHub` (page `/seller-hub`): marketplaces, tracker, readiness. `sellerPapers` (page `/seller-papers`): Business details and Documents. The controller is split in three; the addresses are the same. Nidhi has both. |
| A paper with only a type counted as ready | It counts only with a number or a copy; otherwise its state is `empty`. It can still be saved. |
| No warning one day before, no level, first check an hour after the start | Warnings at 30, 7 and 1 days and after the date. The notification has `level` `warning` (30 days) or `error`, red on the Notifications page. The first check runs one minute after the start. The label of the paper is no longer in the text. |
| No old and new values in the change log | `seller_data_changed` holds both for each changed field, masked (`seller-change-log.ts`). The Logs page and its CSV show them. |

Also changed: the API docs filter picks the nearest prefix; the role test walks every Seller Hub route; the
privacy policy says who sees what and what the log keeps.

Checked: server tests 7,197 pass and 3 fail (2 old CRLF ones in `feature-flags.spec.ts`; `ai-calling-flow.spec.ts` failed
while the computer was busy and passes alone), dashboard 493 and 52 pass, type checks and ESLint on the changed files without errors.
A code review by three readers found 10 small points; 9 are fixed. On a throwaway server, 7 kinds of key were tried on
12 routes each, and the warnings, readiness and the log were read back.

Left open:

- Without S3 or R2 storage on the live server a paper that has no number (signature, logo) stays `empty`, so those
  marketplaces cannot reach 100%.
- A renewal gives Nidhi's key back a permission that was removed from it by hand.
- Only the super admin can read the change log.
