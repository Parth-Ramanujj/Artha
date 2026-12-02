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
| `team`     | Full AI Team | All six agents with one key         |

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

Optional fields: `source` (`purchase`, `growth_plan`, `admin` — for your own reports) and `limits` (plan
allowances shown next to usage, never blocked; use `dailyLeads` for Arjun and `callMinutes` for Vani so
they line up with usage).

If your wallet does not have enough balance you get `400 Not enough wallet balance` and nothing is
charged.

## 4. Manage, search and track

| What | Request |
| --- | --- |
| Your hires (paged) | `GET /ai-workforce/partner/hires?status=active&agentId=sales&customerId=&q=<name>&limit=50&offset=0` → `{ items, total }` |
| Sync changes only | `GET /ai-workforce/partner/hires?updatedSince=2026-12-01T00:00:00Z` |
| Usage vs plan limits | `GET /ai-workforce/partner/hires/<hireId>/usage` → `used.dailyLeads`, `used.cycleLeads`, `used.callMinutes` |
| Renew (same length) | `POST /ai-workforce/partner/hires/<hireId>/renew` — charged again, extends from the current end date |
| Stop now | `POST /ai-workforce/partner/hires/<hireId>/stop` — the agent key stops for good, no refund |
| Your customers | `GET /ai-workforce/partner/customers` · find one: `?externalId=<your id>` |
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
| 403  | Not a partner key, account paused, customer limit reached, or agent not in your plan |
| 404  | That customer or hire is not yours |
| 409  | That agent is already active for the customer (`hireId` in the body): renew it |
| 503  | That agent is switched off on this server |
