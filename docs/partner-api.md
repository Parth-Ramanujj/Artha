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
curl -X POST -H "X-API-Key: $PARTNER_KEY" -H "Content-Type: application/json" \
  -d '{"customerId":"<businessId>","agentId":"sales","days":30}' \
  https://artha-qniz.onrender.com/api/ai-workforce/partner/hires
```

The price is taken from your wallet and the response contains `apiKey` — **the customer's agent key,
shown only once**. Store it. That key:

- works only for that agent's features, and only for that customer's data;
- stops working automatically when the plan ends (`hire.endsAt`).

If your wallet does not have enough balance you get `400 Not enough wallet balance` and nothing is
charged.

## 4. Manage hires

| What                | Request                                                    |
| ------------------- | ---------------------------------------------------------- |
| List your hires     | `GET /ai-workforce/partner/hires`                          |
| List your customers | `GET /ai-workforce/partner/customers`                      |
| Renew (same length) | `POST /ai-workforce/partner/hires/<hireId>/renew` — charged again, extends from the current end date |
| Stop now            | `POST /ai-workforce/partner/hires/<hireId>/stop` — the agent key stops for good, no refund |

Each hire has `status`: `active`, `expired` (renew it to bring it back, same key) or `stopped`.

## Errors

| Code | Meaning |
| ---- | ------- |
| 400  | Bad input, or not enough wallet balance |
| 401  | Missing or wrong partner key |
| 403  | Not a partner key, account paused, customer limit reached, or agent not in your plan |
| 404  | That customer or hire is not yours |
