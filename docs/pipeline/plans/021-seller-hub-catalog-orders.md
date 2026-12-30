# Plan 021: Seller Hub: catalog, listings, prices, orders, stock sync, AI help and team

| | |
|---|---|
| Status | BUILT by Claude (report: `reports/021-impl.md`; owner, 2026-12-30: build all of the rest) on the branch `feature/012-seller-hub-onboarding` |
| Base | `origin/feat/deal-contact-link` at `f6d92210` |
| Before it | plans 012, 013, 014 and 020: marketplace list, applications, business details, papers |
| Legal flag | YES: buyers' name, state and PIN code are stored with orders; no phone, email or street address |

## 1. Goal

A seller keeps each product once and sells it on many marketplaces: fill in the catalog, see what each
marketplace would refuse, download its upload file, see the profit on each, bring orders in from a file or an
API, print the invoice, check the payment, and keep the stock the same everywhere.

What is real and what is not is said on the page: where a marketplace has no API for us, the product goes there
through its own upload file, by the seller's hand. Nothing pretends to be connected.

## 2. What is the same everywhere

- **Rules are data.** Fees, limits, papers and dispatch hours are rows the super admin edits
  (`seller-rules.ts` has only the usual limits). No fee is written in code.
- **Money** is whole paise in integers. **Percent** is a number like 2.5. **Dates** a person means are Indian days.
- **Every query has `businessId`.** An id of another business answers 404, like one that does not exist.
- **Every route** has `@SellerRoute(area)`; the controller has `@SellerHubArea()` and `@RequireUnscopedKey()`;
  the caller comes from `@Seller() seller: SellerContext`. `role-coverage.spec.ts` fails for a route without them.
- **Writes**: `insert` and `update` with the changed columns, not `save(row)`: `save` opens a transaction that two
  requests share on SQLite, and brings back rows deleted meanwhile. Unique errors: `isUniqueConstraintError`.
- **Lists of ids**: `inChunks`, because a statement takes only so many values. No query inside a loop over rows.
- **Input** is checked by a DTO with lengths; an unknown field is refused by the global pipe.
- **Personal data and secrets** never go to logs, alerts or the change log.
- **The change log**: `logSellerChange` for settings, connections, mappings and roles. Products have versions instead.
- **Files**: `readTableFile` (first row = headings), `writeWorkbook`, `writeCsv` from `common/utils/workbook.ts`.
- **Limits**: 20,000 SKUs and 5,000 rows changed in one request; 100 warehouses are not needed: 20.

## 3. Shared parts (built)

| File in `src/modules/seller-hub/` | What it gives |
|---|---|
| `entities/*` | all tables; migration `1794300000000`, whose test compares it with the entities |
| `seller-rules.ts` | `listingRulesOf(platform)`, `imageRulesOf(platform)`, `FeeRule`, `Zone` |
| `team/seller-roles.ts`, `team/seller-area.guard.ts` | roles, areas, `@SellerRoute`, `@SellerHubArea`, `@Seller` |
| `catalog/seller-catalog-reader.service.ts` | `all`, `bySku`, `byId`: a SKU with its product |
| `catalog/seller-stock.service.ts` | `set`, `take`, `giveBack`, `changed`: the only place that changes stock |
| `pricing/pricing.ts` | `payoutOf`, `suggestPrice`, `channelPrice`, `roundUpTo9` |
| `insights/seller-alerts.service.ts` | `raise(businessId, alerts)`: once for each key |
| `seller-tick.service.ts` | `add(name, run)`: background work once a minute |
| `in-chunks.ts` | reading by a long list of ids |

Each area has its own folder with an `index.ts` that lists its `controllers` and `providers`; the module reads
those, so an area never edits the module.

## 4. Areas and their routes (all under `/api/seller-hub/`)

### 4.1 `products` and `stock` (folder `catalog`, area `catalog`; stock routes area `stock`)

- `GET products?search=&category=&issue=&status=&page=&limit=`: products with their SKUs; `limit` up to 500.
- `GET products/rows`: every SKU as one flat row for the grid (all at once; 10,000 rows must stay under 1 second).
- `GET products/:id`, `POST products` (product + at least one SKU), `PUT products/:id`, `POST products/:id/archive`
  and `/restore-archived`, `DELETE products/:id` (only without orders, and not while a SKU is live on a marketplace).
- `POST products/bulk`: `{ reason: 'grid' | 'ai', products: [{ productId, fields, skus: [{ id, fields }] }] }`. Each
  product is all or nothing: one bad value, or a price above the MRP, leaves that product as it was and is
  reported with field and reason; the others are saved. A version is stored before each change.
- `GET products/:id/versions`, `POST products/:id/versions/:versionId/restore`. Restore keeps today's stock.
- `POST products/import/preview` (file → headings, guessed columns, first rows) and `POST products/import`
  (file + columns): matched by SKU, **updates only**, an empty cell changes nothing, an unknown SKU is reported.
  `POST products/import?create=true` also makes new products, one for each unknown SKU, when the user ticks it.
- `POST products/:id/images` (upload), `POST products/:id/images/link` (an https link), `PUT products/:id/images`
  (order and description), `DELETE products/:id/images/:imageId`.
- `POST products/copy` `{ from: 'shopify' | 'whatsapp', … }`: copies products Artha already has; never overwrites.
- `POST products/examples`: 20 example products for an empty catalog, marked as such; `DELETE products/examples`.
- `GET products/export.csv`, `GET stock`, `PUT stock` `{ warehouseId, counts }`, `GET|POST stock/warehouses`,
  `PUT|DELETE stock/warehouses/:id`.
- Public `GET /api/seller-media/:name`: a product photo, by a name nobody can guess.

### 4.2 `listings` (area `listings`)

- `GET listings/preview?platformId=&search=&state=&page=`: SKU by SKU what the marketplace would get, and every
  problem with where to fix it (`listing`, `catalog`, `images` or `mapping`).
- `GET listings/summary`: for each marketplace how many are ready, with problems, submitted, live, rejected.
- `GET listings/matrix?search=&page=`: each SKU with its state and number of problems on every marketplace, 50 a page.
- `PUT listings/:platformId/:skuId`: own title, own price, status, marketplace id. `POST listings/status`: many at once.
- `GET|PUT listings/mapping/:platformId`; `POST listings/mapping/:platformId/template`: reads the headings of the
  marketplace's own empty file and guesses the columns.
- `GET listings/:platformId/file?format=xlsx|csv`: only SKUs without a problem, which become `submitted`;
  the others stay `draft` with the reason. `POST listings/:platformId/fill`: the same into the marketplace's own file.
- `GET listings/:platformId/stock-file`: SKU, stock, price, MRP.
- `POST listings/:platformId/result`: the marketplace's answer file: live or rejected, reason, marketplace id.

### 4.3 `orders` (area `orders`; money routes area `payments`)

- `GET orders?platformId=&status=&sla=&from=&to=&search=&page=`, `GET orders/:id`, `POST orders` (a sale written down).
- `POST orders/import/preview`, `POST orders/import` (file, marketplace, columns).
- `POST orders/status` `{ ids, status, awb?, courier? }`: forward only; shipped needs an AWB; each order answers for itself.
- `PUT orders/:id/buyer` (name, state, PIN code), `POST orders/:id/cancel`, `POST orders/:id/return` `{ kind, reason, condition, note }`.
- `POST orders/documents` `{ ids, kind: 'invoice' | 'label' | 'manifest' }`: checked data to print; an invoice gets
  its number here, once, and keeps the seller's details of that day (`invoiceSeller`): a reprint shows the same.
- `GET orders/returns?days=`: return rate and reasons.
- `POST orders/settlements/import/preview`, `POST orders/settlements/import`, `GET orders/settlements` (area `payments`).
- `SellerOrdersService.ingest(businessId, platformId, orders, { connectionId?, takeStock? })`: the one way in for files
  and APIs. `takeStock: false` is for orders older than the connection that are already finished: their pieces left before.

### 4.4 `connections` (area `connections`)

- `GET connections/adapters`, `GET|POST connections`, `PUT|DELETE connections/:id`, `POST connections/:id/check`,
  `POST connections/:id/sync`, `GET connections/jobs`, `POST connections/jobs/run`, `POST connections/jobs/:id/retry`,
  `POST connections/jobs/:id/cancel`, `GET connections/calls`, `GET connections/:id/login`.
- Public `POST /api/seller-callback/tick` (Bearer `SELLER_HUB_CRON_SECRET`), `GET /api/seller-callback/etsy`.

### 4.5 `assist` (area `catalog`)

- `GET assist/status`, `POST assist/draft` (one product, one marketplace, one language: a draft, never saved),
  `GET assist/photos?platformId=`, `GET assist/photos/:platformId/zip`.

### 4.6 `pricing`, `insights`, `team`

- `GET|PUT pricing/settings`, `GET pricing/table?platformIds=&search=&page=`, `POST pricing/apply`.
- `GET insights/overview` (area `overview`), `GET insights/analytics?days=7|30|90` (area `payments`),
  `GET insights/alerts`, `POST insights/alerts/read`, `GET|PUT insights/alert-settings` and
  `POST insights/alert-settings/test` (area `connections`). The webhook address is kept encrypted and never sent back:
  the answer has only its host (`webhookHost`).
- `GET team`, `PUT team/:memberId` (area `team`), `GET team/me` (area `overview`): my role and my areas.

## 5. Not built, on purpose

Making a listing through a marketplace's API, sending order status back, removing photo backgrounds, a bar code on
the label, Aadhaar numbers, and the full bank account number.

## 6. Done when

1. Every item of the reference list (A to P) has code and a test, or a written reason.
2. Its 14 worked examples are tests with its numbers.
3. Its nine end-to-end checks work in the running app.
4. All old and new tests, type checks, lint, translations and the build pass.
