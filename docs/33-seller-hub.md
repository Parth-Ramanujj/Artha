# 33. Seller Hub

One product catalog, sold on many marketplaces: Amazon, Flipkart, Meesho, JioMart, Snapdeal, Myntra, AJIO, Nykaa,
Blinkit, Zepto, Swiggy Instamart, IndiaMART, Etsy and ONDC. Page: **Online Selling → Seller Hub** (`/seller-hub`).

## What it does by itself, and what you do

|                                  |                                                                                                                |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Stock and prices                 | Sent to a marketplace by Artha when it is connected. Otherwise with a stock file you upload there              |
| New listings                     | Always through the marketplace's own upload file or panel. Artha makes the file and says what would be refused |
| Orders                           | Read by Artha when the marketplace is connected. Otherwise from the order file of its seller panel             |
| Orders of your own Shopify store | Shown by Artha, read-only, when the store is connected in Artha and the catalog has a product                  |
| Payments                         | From the payment file of its seller panel, compared with what each order should have paid                      |
| Text by AI                       | A draft. Nothing is saved until you press the button of that part                                              |

## Run it

Nothing extra to install: `npm run dev`, then open `/seller-hub`. The tables come with the migrations
`1794000000000`, `1794100000000`, `1794200000000` and `1794300000000`. The 14 marketplaces are added at the first start; a row that is
there already is never overwritten.

To try it without a marketplace account:

1. **Products → Catalog**: load the 20 example products.
2. **Connections**: add a **Practice marketplace** connection, keep 2 pieces back, press _Sync now_.
3. **Products → Stock**: set a count to 5. **Connections → Jobs** shows that 3 were sent.
4. **Orders**: the practice connection brings a few test orders. Pack one, ship it with an AWB, print its invoice.
5. **Listings → Meesho**: write Meesho's name for each of your categories, fix what is marked, download the upload file.
6. **Orders → Returns**: record a return as good and see its pieces come back in **Stock**.
7. **Money → Prices**: enter fees first (super admin, **Setup → Marketplaces**), then see payout, profit and a suggested price.
8. **Money → Payments**: add a file with order number and amount; a payment that is too small is marked.
9. **Setup → Documents**: add a paper that expires within 7 days; an alert appears within an hour.
10. **Setup → Team**: give a second key the role Warehouse and open the page with it: prices and papers are gone.

## Environment

All of it is optional. `.env.example` has every line with its explanation.

| Variable                                                                    | Without it                                                                                  |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `GOOGLE_TOKEN_ENCRYPTION_KEY`                                               | keys of marketplaces, copies of papers and the address for alerts (webhook) cannot be saved |
| `STORAGE_TYPE=s3` and `S3_*`                                                | on a live server, photos and copies of papers cannot be uploaded (links to photos work)     |
| `BASE_URL`                                                                  | photo links in upload files use the address of the request                                  |
| `DASHBOARD_URL`                                                             | links in alerts use `BASE_URL`                                                              |
| `SELLER_HUB_ADAPTERS=amazon,flipkart,etsy`                                  | only the practice marketplace can be connected                                              |
| `SELLER_HUB_CRON_SECRET`                                                    | the server's own timer does the background work (enough for a server that does not sleep)   |
| `LLM_PROVIDER`, `ANTHROPIC_API_KEY`, `XAI_API_KEY` + `XAI_MODEL` and others | no AI drafts; everything else works                                                         |

**Do not change `GOOGLE_TOKEN_ENCRYPTION_KEY` on a server in use.** Marketplace keys, alert tokens and copies of papers
that are already saved cannot be read any more: every connection has to be entered again and every copy uploaded again.

## Roles

The page opens with the permission _Seller Hub_ (`sellerHub`); business details and papers have their own permission,
_Seller papers_ (`sellerPapers`). On top of that each login and key has a role, set in **Setup → Team**. Someone
without a role is an owner, and the last owner cannot be changed. The server checks the role on every route.

|                                        | Owner | Manager | Catalog | Warehouse | Accountant |
| -------------------------------------- | ----- | ------- | ------- | --------- | ---------- |
| Overview                               | yes   | yes     | yes     | yes       | yes        |
| Catalog, photos, AI                    | yes   | yes     | yes     |           |            |
| Listings                               | yes   | yes     | yes     |           |            |
| Stock                                  | yes   | yes     | yes     | yes       |            |
| Prices                                 | yes   | yes     |         |           | yes        |
| Orders, returns, invoices              | yes   | yes     |         | yes       | yes        |
| Payments, analytics                    | yes   | yes     |         |           | yes        |
| Connections, alert settings            | yes   | yes     |         |           |            |
| Applications, business details, papers | yes   | yes     |         |           | yes        |
| Team                                   | yes   |         |         |           |            |

Fees, limits and papers of a marketplace are data: only the super admin changes them, in **Setup → Marketplaces**.
They are indicative. A marketplace that nobody checked for 90 days is marked.

## Parts of the code

`src/modules/seller-hub/` on the server, `dashboard/src/components/seller-hub/` on the page. Each area has its own folder.

| Area                                           | Server                                                | Page                            |
| ---------------------------------------------- | ----------------------------------------------------- | ------------------------------- |
| Products, versions, import, photos, warehouses | `catalog/`                                            | `catalog/`, `photos/`, `stock/` |
| Checks, upload files, answer files, columns    | `listings/`                                           | `listings/`                     |
| Payout, profit, suggested price                | `pricing/`                                            | `pricing/`                      |
| Orders, returns, invoices, payments            | `orders/`                                             | `orders/`, `payments/`          |
| Connections, jobs, calls                       | `sync/`, one file per marketplace in `sync/adapters/` | `connections/`                  |
| AI drafts, photo check, photo zip              | `assist/`                                             | `assist/`                       |
| Overview, alerts, analytics                    | `insights/`                                           | `overview/`, `analytics/`       |
| Roles                                          | `team/`                                               | `team/`                         |

A new marketplace is a new row in **Setup → Marketplaces**, not code. Only its API needs a new file in `sync/adapters/`.

## Real, practice, not proven, not built

- **Works**: catalog, checks, upload files, answer files, prices, order and payment files, invoices, stock with
  warehouses, alerts, roles.
- **Practice**: the practice marketplace. It behaves like a real one and calls nobody.
- **Built from the documentation, not proven**: Amazon SP-API, Flipkart Seller API v3 and Etsy v3. No real account was
  used yet. They are off until `SELLER_HUB_ADAPTERS` names them. Read the terms of the marketplace before you switch one
  on for customers: Flipkart's forbid giving a key to another company.
- **The column names and status words of order, payment and answer files** come from what we know of the marketplaces. Try
  one real file of each and correct the columns in the preview.
- **Not built**: making a listing through a marketplace's API, sending an order status back, removing photo backgrounds,
  a bar code on the label, Aadhaar numbers, the full bank account number.

## Operating notes

- The background work runs once a minute: queued jobs, orders every 15 minutes, alerts, and once an hour the
  papers that expire. One server process does it.
- A job is tried 6 times, with 30 seconds, 1, 2, 4 and 8 minutes between the tries. After that, or at once when the
  marketplace calls the data invalid, it stops until a person presses _Try again_ or the value changes.
- Kept: 20 versions of a product and 20 more of its photos (5,000 a business), 3,000 finished jobs, 2,000 calls, 1,000 alerts.
- Limits: 20,000 SKUs a business, 5,000 changed rows in one save, 20 photos a product.
- An invoice number is given once and never used again, also when the order is cancelled. The numbers start again on 1
  April. If the server stops in the middle, numbers can be missing, never double.
- Invoices follow the usual GST rules (CGST + SGST in the same state, otherwise IGST). Let an accountant check the first
  ones.
- An order of the own Shopify store takes stock once and counts in analytics as a sale without fees. An item is matched
  by its own SKU, then by `shopify-<product id>`. It is stored as `delivered`, because Shopify is where it is packed:
  it has no dispatch time, no alert, and is left out of the return rate and the payments. In another currency than INR
  its amount is 0. Test orders and shipping charges are left out.
- **A Shopify order that is cancelled, returned or changed later** stays here as it was, because Artha gets only new
  orders from Shopify. Add its pieces again in **Products → Stock**.
- _Copy from Shopify_ adds what is missing. Name, text and price of products copied before change only when that is
  ticked; the history keeps the old values. It uses what the last sync of the store brought, and that sync does not read
  the description of a product.
- An own sale that is sent twice from the same form is saved once.
- In .csv files of the Seller Hub, text that starts with = + - @ gets a quote in front, also a phone number. The import
  takes it off again.
- With orders, only the buyer's name, state and PIN code are kept: no phone, email or street address. Deleting a business
  deletes all of it.
