# Artha AI Workforce — Partner API

Sell Artha's AI agents to your own customers, from your own software.

- **Base URL:** `https://artha-qniz.onrender.com/api`
- **Auth:** send your partner key in every request: `X-API-Key: <your partner key>`
- **Money:** every hire and renewal is paid from your prepaid wallet at your wholesale price. You charge
  your customer whatever you like. Ask Artha to top up your wallet when it runs low.

## The agents

| `agentId`  | Agent  | What it does                              |
| ---------- | ------ | ----------------------------------------- |
| `whatsapp` | Saarthi | WhatsApp AI replies, templates, forms, workflows |
| `social`   | Mira   | Social media posting, AI captions, images, videos |
| `sales`    | Arjun  | Finds leads, outreach, campaigns, follow-ups |
| `calling`  | Vani   | AI voice calls, missed-call follow-up     |
| `crm`      | Smriti | Team inbox, deals, reminders, CRM sync    |
| `google`   | Kirti  | Google reviews, review requests, posts    |
| `seller`   | Nidhi  | Marketplace papers, applications and expiry warnings |
| `team`     | Full AI Team | All agents with one key             |

An agent that gains new features gives them to running hires at their next renewal.

## 1. See your account and prices

```bash
curl -H "X-API-Key: $PARTNER_KEY" https://artha-qniz.onrender.com/api/ai-workforce/partner/me
```

Returns your wallet balance, customer limit, and the price you pay for each agent and plan
(`planPrices`). Plans are in days: 30, 90, 180, 365 — or any number of days you choose.

## 2. Add a customer

```bash
curl -X POST -H "X-API-Key: $PARTNER_KEY" -H "Content-Type: application/json" \
  -d '{"name":"Shree Ganesh Traders","externalId":"your-own-id-123"}' \
  https://artha-qniz.onrender.com/api/ai-workforce/partner/customers
```

Keep the returned `businessId` — it is the customer's id. `externalId` is optional: your own id, so you
can match customers to your system. Each customer counts toward your customer limit.

## 3. Hire an agent for the customer

```bash
curl -X POST -H "X-API-Key: $PARTNER_KEY" -H "Content-Type: application/json"   -d '{"customerId":"<businessId>","agentId":"sales","days":30,"requestId":"order-1042","source":"purchase","limits":{"dailyLeads":25}}'   https://artha-qniz.onrender.com/api/ai-workforce/partner/hires
```

The price is taken from your wallet and the response contains `apiKey` — **the customer's agent key,
shown only once**. Store it if your customer will call the API directly. That key:

- works only for that agent's features, and only for that customer's data;
- stops working automatically when the plan ends (`hire.endsAt`).

How your customer (or their developer) uses that key, agent by agent: [ai-agents-api-guide.md](ai-agents-api-guide.md).

**Safe retries and no duplicates** — always send your own `requestId` (e.g. your order id):

- Same `requestId` again (timeout, retry, double click) → you get the **same hire** back with
  `"replayed": true` and `"apiKey": null`. Nothing is charged twice.
- The agent is already **active** for that customer → `409` with `hireId` of the running hire. Renew that
  hire instead of hiring again.
- The **full team** is active for that customer → `409` without `hireId`: it already includes every agent.
- Hiring `team` while a single agent runs works, and `notice` names the hire you can stop.

Optional fields: `source` (`purchase`, `growth_plan`, `admin` — for your own reports) and `limits` (your
own limits for this hire: `aiReplies` for Saarthi, `posts` for Mira, `dailyLeads`/`cycleLeads` for Arjun,
`callMinutes` for Vani). **Artha enforces them**: at the lower of your limit and the platform owner's cap,
AI replies tell the customer once that the team will answer and hand the chat to the team, "publish now"
answers `403` and scheduled posts wait, lead searches stop, and calls wait. Other names are only shown.

**Usage caps (set by the platform owner, enforced).** The platform owner can cap usage per agent, per
partner or per hire. Your price list (`GET /ai-workforce/partner/me` → `agents[].limits`) and each
hire's usage (`caps`) show the caps in force:

| Cap | Agent | What happens when it is used up |
| --- | --- | --- |
| `aiReplies` | Saarthi (whatsapp), Full team | The customer is told once that the team will answer and the chat goes to the team; resets when the 30-day cycle ends |
| `posts` | Mira (social), Full team | "Publish now" answers `403` with the reason; scheduled posts wait until the cycle ends or the cap is raised (a scheduled post that waits more than a day fails and needs a new time) |
| `dailyLeads` | Arjun (sales), Full team | Lead searches answer `403` with the reason; resets at midnight IST |
| `cycleLeads` | Arjun (sales), Full team | Same, until the customer's 30-day cycle ends |
| `callMinutes` | Vani (calling), Full team | Queued calls wait (their `error` says why) until the cycle ends or the cap is raised |

The caps belong to the customer. A new hire within 30 days of the start of an earlier one of the same agent
(or the full team) goes on with that 30-day cycle and what was used in it; `period` in the usage answer
shows the dates.

The 30-day caps are for 30 hired days. Fewer days in the cycle give their part: with a cap of 300 minutes a
1-day hire gets 10, and renewing it adds the minutes of the new days. `caps` in the usage answer already shows
the part. A cap set for one hire is taken as it is, and `dailyLeads` is always the full number.

A lead = a new business the agent found. A pincode lookup (`POST /sales-agent/lookup`) that returned
something or used a paid map counts as one lead, and so does a search on paid maps that found nothing
new. Deleting searches does not give leads back. Also without a cap, one search stops after 500 paid map
requests and one business after 1500 a day (IST); the answer then has a `notice`. When a hire has ended
or was stopped, its lead searches and queued calls stop the same way; renewing lets them carry on.

While `billingEnabled` in `GET …/me` is `false` (test mode) hires and renewals are free, but a hire can run at
most 30 days from today: a longer one gets `400`.

If your wallet does not have enough balance you get `400 Not enough wallet balance` and nothing is
charged.

## 4. Manage, search and track

| What | Request |
| --- | --- |
| Your hires (paged) | `GET /ai-workforce/partner/hires?status=active&agentId=sales&customerId=&q=<name>&limit=50&offset=0` → `{ items, total }` |
| Sync changes only | `GET /ai-workforce/partner/hires?updatedSince=2026-12-01T00:00:00Z` |
| Usage vs limits | `GET /ai-workforce/partner/hires/<hireId>/usage` → `used.aiReplies`, `used.posts`, `used.dailyLeads`, `used.cycleLeads`, `used.callMinutes`; `caps` (what is in force: the lower of the platform owner's and yours) and `limits` (yours) |
| Renew (same length) | `POST /ai-workforce/partner/hires/<hireId>/renew` — charged again, extends from the current end date. Send your own `requestId` in the body: the same id again (timeout, retry) adds and charges nothing and answers `"replayed": true` |
| Stop now | `POST /ai-workforce/partner/hires/<hireId>/stop` — the agent key stops for good, no refund |
| Your customers | `GET /ai-workforce/partner/customers` · find one: `?externalId=<your id>` |
| Delete a customer | `DELETE /ai-workforce/partner/customers/<id>` — for good, with its data and WhatsApp connection; frees its place in your limit. `409` while an agent runs for it: stop its hires first |
| Your activity log | `GET /ai-workforce/partner/activity?severity=error&q=hires&from=<ISO>&limit=50` — every change and failed call by your keys and your hired agent keys |
| Your wallet history | `GET /ai-workforce/partner/ledger?from=<ISO>&limit=50` |

Each hire has `status`: `active`, `expired` (renew it to bring it back, same key) or `stopped`.

## 5. Managed setup for your customers

You can set agents up for your customers without their keys:

| What | Request |
| --- | --- |
| Connect the customer's WhatsApp | `POST /ai-workforce/partner/customers/<id>/whatsapp`, then poll `GET …/whatsapp` → `[{ id, status, phone, qrCode }]`. Show `qrCode` (a `data:image/png` URL) to the customer to scan; `status` becomes `ready`. |
| Read the sales agent (Arjun) settings | `GET /ai-workforce/partner/customers/<id>/sales-config` |
| Set up Arjun | `PUT /ai-workforce/partner/customers/<id>/sales-config` — the customer must have `sales` or `team` hired, and `whatsapp.sessionId` must be one of that customer's own WhatsApp numbers. Send only the parts you change (example below). |
| Search for Arjun's leads now | `POST /ai-workforce/partner/customers/<id>/pipeline/search` with `{ "query": "dentist", "pincodes": ["380015", "380054"] }`. Each pincode is searched across its own area. Instead of pincodes, send `location` (one city or area) or `areas` (several). Optional: `source`, `radiusKm`, `grid`, `expand`. |
| Connect Google Business (Kirti), YouTube, Instagram or LinkedIn (Mira) | `POST /ai-workforce/partner/customers/<id>/connect` `{ "service": "google_business" \| "youtube" \| "instagram" \| "linkedin" }` → `{ url }`. Send the `url` to the customer; they sign in and land on a "connected, close this window" page. The link works for 10 minutes. Needs `google` (or `team`) hired for Google Business, `social` (or `team`) for the others. |
| See what is connected | `GET /ai-workforce/partner/customers/<id>/connections` → `{ google: [{ id, type, name, status, error }], social: [{ id, platform, name, status, tokenExpiresAt }] }` (never the tokens) |

After the sign-in, finish with the customer's agent key: Kirti — pick locations (`GET /google-business/accounts`,
`GET /google-business/locations?account=…`, `PUT /google-business/config`); Mira's YouTube — `POST
/social-automation/accounts` `{ "platform": "youtube" }`. Instagram and LinkedIn are added as accounts by the
sign-in itself. Google sign-in works for everyone only once the platform's Google app is published (until
then only its test users can sign in).

An agent key can also do every step for its own business (connect, Kirti locations and posts, Mira accounts,
rules and broadcasts, campaign schedule/pause/cancel/delete, workflow publish/disable/delete) — see the
agents API guide.

```json
{
  "enabled": true,
  "persona": { "name": "Arjun", "company": "Shree Ganesh Insurance", "role": "Insurance advisor", "tone": "friendly", "website": "" },
  "product": { "name": "Term insurance", "description": "Pure protection cover", "pricing": "", "benefits": ["Tax saving"], "goal": "Book a call", "bookingUrl": "" },
  "icp": { "industries": ["Retail"], "titles": ["Owner"], "geography": ["Ahmedabad"] },
  "whatsapp": { "enabled": true, "sessionId": "<id from …/whatsapp>", "maxDailySends": 25 },
  "schedule": { "timezone": "Asia/Kolkata", "quietStart": "21:00", "quietEnd": "09:00" }
}
```

`persona`, `product` and `icp` are objects (not plain text). Turning approval off needs `"requireApproval": false, "confirm": "autopilot"`.

## Errors

| Code | Meaning |
| ---- | ------- |
| 400  | Bad input, or not enough wallet balance |
| 401  | Missing or wrong partner key |
| 403  | Not a partner key, account paused or deactivated, customer limit reached, or agent not in your plan |
| 404  | That customer or hire is not yours |
| 409  | That agent is already active for the customer (`hireId` in the body): renew it. Without `hireId`, the full team already includes it. On a renewal: the hire was renewed a moment ago, so look at its end date first |
| 503  | That agent is switched off on this server |
