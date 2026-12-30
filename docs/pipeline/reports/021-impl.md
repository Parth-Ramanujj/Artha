# Implementation report 021: Catalog, listings, prices, orders, stock sync, AI help and team

| | |
|---|---|
| Plan | `docs/pipeline/plans/021-seller-hub-catalog-orders.md` |
| Branch | `feature/012-seller-hub-onboarding` (plans 012, 013, 014, 020 and 021 are together on this one branch) |
| Base commit | `f6d92210` |
| Last commit | the commit that holds this file, on this branch; not pushed |
| Written by | Claude, 2026-12-31 (the owner asked Claude to build this, not Antigravity) |

> Report what happened, not what was intended. If a command was not run, it says so.

## 1. Tasks done and not done

| Area | Status | Note |
|---|---|---|
| Catalog, versions, import, photos, warehouses | DONE | |
| Listings: checks, upload files, answer files, mapping | DONE | Also one table with every SKU on every marketplace |
| Prices: payout, profit, suggested price | DONE | Works only after the super admin entered the fees of a marketplace |
| Orders, returns, invoices, payments | DONE | Orders of the business's own Shopify store come in read-only |
| Connections, jobs, stock sync | BUILT, NOT PROVEN | Amazon, Flipkart and Etsy were never called with a real account; off by default |
| AI drafts | BUILT, NOT PROVEN | Never called with a real key |
| Overview, alerts, analytics, team roles | DONE | Telegram and webhook alerts were never sent to a real address |
| Privacy policy | DONE | The owner has to approve the text on orders and AI drafts |

## 2. Files changed

Server `src/modules/seller-hub/` (`catalog/`, `listings/`, `pricing/`, `orders/`, `sync/`, `assist/`, `insights/`, `team/`),
migration `1794300000000-AddSellerCatalogAndOrders.ts`, `src/modules/commerce/` (announces a new Shopify order), dashboard
`dashboard/src/components/seller-hub/`, Gujarati and Hindi texts, `docs/33-seller-hub.md`, `openapi.json` (no route removed; of
the old ones only `/api/audit` changed), privacy policy.

## 3. Deviations from the plan, and why

- A category without a mapping keeps the SKU out of the upload file. A seller sees every SKU as "Has problems" until the
  categories are filled in.
- A photo change, archive and bring back also keep a version.
- Trademark and brand authorisation are two papers now.

## 4. Commands run, with real output

```
$ npx jest, 8 parts (before the last table was added)
7,761 passed, 2 failed, 10 skipped
$ npx jest src/modules/seller-hub src/modules/auth src/modules/commerce src/config/swagger (final code)
Test Suites: 62 passed    Tests: 923 passed
$ (dashboard) vitest, everything (before the last table): 240 passed, 1 failed
$ (dashboard) vitest src/components/seller-hub src/pages src/components/growth (final code): 231 passed
$ (dashboard) npm run test:unit: 561 pass, 0 fail
$ server types, dashboard types, test types, i18n:check, ESLint on the changed files, both builds: clean
```

- The 2 server failures are in `src/config/feature-flags.spec.ts`: Windows line endings of the compose files, not this work.
- The dashboard failure was a test that waited too briefly on a busy computer. It passed alone twice; it now waits longer.
- The complete server run was not repeated after the last table; the parts it touches were.

End to end, through the real API on an empty database: all steps passed on SQLite (final code) and on PostgreSQL (PGlite, before the
last table). 89 read routes gave no server error on either. PGlite has one session, so two requests at the same moment on
PostgreSQL were not tried.

Speed on this 8 GB computer, while other programs ran:

| What | Measured | Reference |
|---|---|---|
| Stock round of 10,000 SKUs (two scans) | 20.3 ms, about 10 a scan | about 4 ms a scan |
| Profit of 10,000 orders | 47.4 ms | about 17 ms |
| 5,000 orders taken in | 673 ms | about 500 ms |

In the browser: the tabs at 1366 px and 375 px, Gujarati, the new table, no console error. A key with the role Warehouse was
refused on Prices.

## 5. Open questions and known gaps

- A Shopify order that is cancelled, returned or changed later is not followed: add its pieces again by hand. One that fails
  while being saved is only logged. No real Shopify order was tried.
- A stock count that is saved overwrites a sale made between loading and saving. A hard stop of the server between two writes can
  leave the stock wrong.
- One cancelled item of a known order does not give its pieces back.
- `paused` and the Etsy listing number are per marketplace, not per account.
- The column names of marketplace files come from what we know, not from real files.
- Invoices follow the usual GST rules; no accountant checked them.
- Gujarati and Hindi were not read by a native speaker.
- On a live server photos and papers need S3 or R2, and keys need `GOOGLE_TOKEN_ENCRYPTION_KEY`.

## 6. Merged with the live branch, 2026-12-31

`origin/feat/deal-contact-link` at `6ec1d67b` was merged into this branch. Seven files had conflicts, each solved by keeping both sides.
Three separate readers compared the merge with both sides and found nothing lost or contradicting. On the merged code:

```
$ npx jest, 8 parts             8,034 passed, 2 failed (compose files, as above), 10 skipped
$ tenant isolation e2e          7 passed
$ (dashboard) vitest, all       254 passed        npm run test:unit   567 pass, 0 fail
$ types, ESLint on src and dashboard, i18n:check, both builds, openapi.json compared with a new export: clean
```

A PostgreSQL database (PGlite) that had run the 113 migrations of live then ran the 4 of the Seller Hub, although their numbers are
older. No column of live changed, the result is the same as a new database, and the old version still finds nothing to do on it.
Not tried: the real live database, and the merged app on PostgreSQL (its steps ran on SQLite).
