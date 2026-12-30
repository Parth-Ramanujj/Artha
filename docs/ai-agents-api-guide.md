# Artha AI Agents — API Integration Guide

> **For developers and coding agents.** Give this file plus one agent API key to a coding agent and ask:
> *"Integrate this Artha AI agent into our app using docs/ai-agents-api-guide.md."*
> To **sell** agents (create customers, hire agents) see [partner-api.md](partner-api.md) instead.

## Basics

| | |
|---|---|
| Base URL | `https://artha-qniz.onrender.com/api` (local: `http://localhost:2785/api`) |
| Auth header | `X-API-Key: <agent key>` (or `Authorization: Bearer <agent key>`) |
| Body | JSON, `Content-Type: application/json` |
| Scope | An agent key sees **only its own customer's data** and **only its agent's routes**. Anything else returns `403 Feature not enabled for this API key: <feature>` |
| Expiry | The key stops working when the plan ends → `401`. The seller renews it; the same key keeps working |
| Check a key | `POST /auth/validate` → `{ valid, role, businessId, allowedFeatures, expiresAt }` |

Full machine-readable spec (when Swagger is on): `GET /docs-spec` with the agent key returns an OpenAPI
document filtered to that key's agent. Production has it off unless the server sets `ENABLE_SWAGGER=true`.

## Step 0 — every agent: connect the customer's WhatsApp

Most agents talk to customers on WhatsApp, so do this first with any agent key.

**Option A — scan a QR (normal WhatsApp / WhatsApp Business app):**

```bash
# 1. create (name: 3-50 letters/digits/hyphens, unique on the server)
curl -X POST $BASE/sessions -H "X-API-Key: $KEY" -H "Content-Type: application/json" -d '{"name":"shop-123-wa"}'
# 2. start it (use the "id" returned above)
curl -X POST $BASE/sessions/$SESSION_ID/start -H "X-API-Key: $KEY"
# 3. poll until it returns the QR (400 until ready), show qrCode (a data:image/png;base64 URL) to the customer
curl $BASE/sessions/$SESSION_ID/qr -H "X-API-Key: $KEY"
# 4. poll status until it is connected
curl $BASE/sessions/$SESSION_ID -H "X-API-Key: $KEY"
```

Instead of the QR: `POST /sessions/$SESSION_ID/pairing-code` with `{"phoneNumber":"919876543210"}` returns
an 8-character code the customer types into WhatsApp.

**Option B — official WhatsApp Cloud API number** (needed for Meta templates and WhatsApp Forms):
`POST /platforms/connect/whatsapp` with `{ name, accessToken, phoneNumberId, wabaId?, appSecret?, verifyToken? }`.

**Send a message:** `POST /sessions/$SESSION_ID/messages/send-text` with
`{"chatId":"919876543210@c.us","text":"Hello"}`. Also `send-image`, `send-document`, `send-template`,
`send-interactive`, `send-bulk`. Read: `GET /sessions/$SESSION_ID/messages`.

Other routes every key has: `GET /sessions`, `GET /platforms/connected`, `GET /wallet`, `GET /whatsapp-logs`.

---

## 💬 Saarthi — WhatsApp Agent (`agentId: whatsapp`)

| Step | Request |
|---|---|
| Create the AI agent (auto-replies only when `status:"active"` **and** `autonomous:true`) | `POST /ai/agents` `{ name, role?, systemPrompt?, temperature?, status:"active", autonomous:true, triggerKeywords?, sessionId? }` |
| Or draft one from a description | `POST /ai/agents/build` `{ prompt }` |
| Teach it about the business | `POST /ai/knowledge` `{ title, content }` |
| Try it | `POST /ai/agents/:id/test` `{ message, history? }` · `POST /ai/chat` `{ message, sessionId?, chatId? }` |
| Turn on the default assistant for a number | `POST /whatsapp-logs/health/enable-ai` `{ sessionId }` |
| Quick-reply text templates | `POST /sessions/:sessionId/templates` `{ name, body, header?, footer? }` |
| Meta template (Cloud API number) | `POST /message-studio/templates` `{ sessionId, name, language, category, body, ... }` → send with `POST /message-studio/templates/send` `{ sessionId, phone, metaTemplate }` |
| WhatsApp Form (Cloud API number) | `POST /whatsapp-forms` `{ name, definition }` → `POST /whatsapp-forms/:id/publish` `{ sessionId }` → `POST /whatsapp-forms/:id/send` `{ sessionId, phone }` → `GET /whatsapp-forms/:id/submissions` |
| Get events in your app | `POST /sessions/:sessionId/webhooks` `{ url, events:["message.received"], secret? }` |

Events include `message.received`, `message.sent`, `message.ack`, `session.qr`, `session.status`,
`session.disconnected`, `call.received`, `social.message.received`, `social.comment.received`.

Workflows: create `POST /workflows`, test `POST /workflows/:id/test`, make live `POST /workflows/:id/publish`,
stop `POST /workflows/:id/disable`, remove `DELETE /workflows/:id`.

**Needs the platform owner:** changing the AI provider or its custom address. Everything else in the AI settings
(`PUT /ai/config`) the customer changes with their own key; a partner can switch the assistant on with `PUT /ai-workforce/partner/customers/<id>/whatsapp-assistant`.

## 📣 Mira — Social Media Agent (`agentId: social`)

| Step | Request |
|---|---|
| Connect Instagram / LinkedIn (sign-in) | `GET /social-automation/instagram/connect` or `GET /social-automation/linkedin/connect` → open the returned `url` as the customer; it ends on a "connected, close this window" page |
| Connect YouTube | `GET /social-automation/youtube/connect` → open the `url` as the customer, then `POST /social-automation/accounts` `{ platform:"youtube" }` (uses the newest YouTube connection) |
| Connect Instagram / Facebook / Telegram with a token | `POST /platforms/connect/social` `{ platform:"instagram"|"facebook"|"telegram", accountId, accessToken, accountName?, pageId?, aiAutoReply? }` |
| Accounts | `GET /social-automation/accounts` · edit `PUT /social-automation/accounts/:id` · remove `DELETE /social-automation/accounts/:id` |
| AI caption / image / video | `POST /social-automation/ai/caption` `{ platform, topic, language? }` · `/ai/image` `{ prompt }` · `/ai/video` `{ prompt }` then poll `GET /social-automation/ai/video/:id` |
| Post now or schedule | `POST /social-automation/posts` `{ platform, caption, accountId?, mediaUrl? (public https), scheduledAt?, publishNow? }` · `GET /social-automation/posts` |
| DMs and comments | `GET /social-automation/inbox` · reply `POST /social-automation/inbox/:accountId/:threadId` `{ text }` |
| Comment auto-reply rules | `POST /social-automation/rules` · `PUT /social-automation/rules/:id` · `DELETE /social-automation/rules/:id` · on/off `PATCH /social-automation/rules/:id/toggle` `{ enabled }` · logs `GET /social-automation/logs` |
| Delete a post | `DELETE /social-automation/posts/:id` |
| DM broadcast | `GET /social-automation/inbox/broadcast-audience` → `POST /social-automation/inbox/broadcast` |
| YouTube Studio | `GET`/`PUT /social-automation/youtube/:accountId/settings` · `POST /social-automation/youtube/:accountId/bulk-replace` (dry run unless `dryRun:false`) |
| WhatsApp Status / chat posts | `POST /library/items` `{ title, text?, media? }` → `POST /library/items/:id/post` `{ sessionId, postToStatus?, chatIds? }` · schedule `POST /library/automations` · AI write `POST /library/write` `{ topic }` |
| QR code & click-to-chat links | `POST /growth/links` `{ name, phone, prefillText? }` → `GET /growth/links/:id/qr.svg` · settings `PUT /growth/settings` |

**Needs the platform owner:** Meta Ads.

## 🎯 Arjun — Sales Agent (`agentId: sales`)

| Step | Request |
|---|---|
| Find businesses | `POST /sales-agent/discover` `{ query, location?, radiusKm?, limit? }` → `GET /sales-agent/discover/status` → `GET /sales-agent/companies` |
| Add your own leads | `POST /sales-agent/prospects` `{ prospects:[{ name?, companyName?, phone?, email?, notes? }] }` |
| Run one outreach cycle | `POST /sales-agent/run` |
| Approve drafted messages | `GET /sales-agent/outbox` → `POST /sales-agent/outbox/:id/approve` or `/outbox/approve-all` or `/outbox/:id/reject` |
| Results | `GET /sales-agent/overview` · `/conversations` · `/activity` |
| Bulk campaign | `POST /campaigns` `{ name, sessionId, messageContent }` → `POST /campaigns/:id/recipients` `{ chatIds }` → `POST /campaigns/:id/start` → `GET /campaigns/analytics/:id/stats` |
| Scheduled message | `POST /scheduled-messages` `{ sessionId, chatId, content, scheduledAt }` |
| Auto follow-up | `POST /followup/rules` `{ name, trigger:"no_reply", message, delayMinutes? }` |

**Needs the platform owner (once per customer):** the sales-agent settings — persona, product, and which
WhatsApp number to send from. Until then `run` drafts and sends nothing. A campaign can be scheduled,
paused, cancelled and deleted with this key: `POST /campaigns/:id/schedule` `{ scheduledAt }` ·
`/pause` · `/cancel` · `DELETE /campaigns/:id`.

## 📞 Vani — Calling Agent (`agentId: calling`)

| Step | Request |
|---|---|
| Is calling ready? | `GET /ai-calling/setup` |
| Create the voice agent | `POST /ai-calling/agents` `{ name, personaName, companyName, greeting, script, verifiedLeadCriteria, defaultLanguage:"gu-IN"|"hi-IN", whatsappFollowup?, whatsappSessionId? }` |
| Test in the browser | `POST /ai-calling/test-call` `{ agentId? }` |
| Call one number | `POST /ai-calling/calls` `{ phone:"+91...", name?, agentId? }` |
| Call a list | `POST /ai-calling/batches` `{ name, agentId?, contacts:[{ phone, name? }] }` · pause/resume `POST /ai-calling/batches/:id/action` `{ action }` |
| Results | `GET /ai-calling/calls?status=&verified=` · `GET /ai-calling/calls/:id` · `GET /ai-calling/stats` |
| Missed-call → WhatsApp | `PUT /customer-care/settings` `{ missedCall:{ enabled:true, sessionId, message } }` · log one `POST /customer-care/missed-calls` `{ phone }` |

**Needs the platform owner (once, server-wide):** the Twilio number and voice/speech provider keys. All
customers share that setup.

## 🗂️ Smriti — CRM Agent (`agentId: crm`)

| Step | Request |
|---|---|
| Inbox | `GET /conversations?sessionId=&status=` · `PUT /conversations/:id` `{ status?, assignedTo?, tags? }` · `POST /conversations/:id/read` · reply with core `send-text` |
| Contacts | `POST /contacts` `{ waContactId, phone?, name?, email?, tags? }` · `PUT /contacts/:id` · import `POST /contacts/import` `{ csv }` · `GET /contacts/export/csv` |
| Deals | `POST /deals` `{ title, contactName?, contactPhone?, amount?, stage? }` · `GET /deals/metrics` |
| Reminders | `POST /reminders` `{ title, dueAt, dealId? }` |
| Saved replies & segments | `POST /canned-responses` `{ title, shortcut, content }` · `POST /contact-segments` |
| Feedback & SLA | `POST /feedback/request-via-whatsapp` `{ conversationId, sessionId, chatId }` · `GET /feedback/stats` · `GET /sla/stats` |
| CRM sync | `GET /integrations` · `GET /sync` · `POST /sync/:id/trigger` · connect Google `POST /platforms/connect/google` `{ services:["sheets"] }` |

**Needs the platform owner:** creating integrations and sync jobs, assignment rules, SLA policies, and
most deletes.

## ⭐ Kirti — Google Business Agent (`agentId: google`)

| Step | Request |
|---|---|
| Connect Google | `POST /platforms/connect/google` `{ services:["business"] }` → open the returned `url` as the customer; it ends on a "connected, close this window" page |
| Pick locations and switch on | `GET /google-business/accounts` → `GET /google-business/locations?account=<name>` → `PUT /google-business/config` with the chosen locations and `enabled:true` |
| Status | `GET /google-business/config` · `GET /google-business/overview` |
| Fetch reviews (+ AI drafts) | `POST /google-business/sync` → `GET /google-business/reviews?status=&stars=` |
| Reply | `POST /google-business/reviews/:id/draft` · edit `PUT /google-business/reviews/:id/draft` `{ text }` · `POST /google-business/reviews/:id/publish` · `POST /google-business/reviews/publish-all` |
| Ask for reviews on WhatsApp | `POST /google-business/review-requests` `{ sessionId?, contacts:[{ name?, phone }] }` |
| AI post draft and publish | `POST /google-business/posts/write` `{ topic }` → `POST /google-business/posts` |

Until locations are picked, `sync` answers "Pick at least one location in Settings". Google only lets people
sign in while the platform's Google app is **published** (or they are added as test users in Google Cloud).

## 🛒 Nidhi — Marketplace Seller Agent (`agentId: seller`)

| Step | Request |
|---|---|
| Marketplaces | `GET /seller-hub/platforms` |
| Tracker | `GET /seller-hub/channels` · `PUT /seller-hub/channels/:platformId` `{ status?, appliedOn?, sellerId?, contact?, notes? }` |
| Details | `GET /seller-hub/profile` · `PUT /seller-hub/profile` `{ legalName?, businessType?, gstin?, enrolmentId?, pan?, brandName?, trademarkNo?, bankHolder?, bankLast4?, bankIfsc?, email?, phone?, addresses?: [{ kind, line1, line2?, city, state, pincode }] }` |
| Papers | `GET /seller-hub/documents` · `POST /seller-hub/documents` `{ type, label?, number?, expiresOn?, notes? }` · `PUT` and `DELETE /seller-hub/documents/:id` |
| Copy of a paper | `POST /seller-hub/documents/:id/file` (multipart, field `file`; PDF, JPG or PNG, at most 5 MB; replaces the old copy) · `GET /seller-hub/documents/:id/file`. Save the paper first. 503 (also on deleting a paper that has a copy) means the server cannot store or reach copies right now; the message says why |
| What is missing | `GET /seller-hub/readiness` (`empty`: the paper is recorded, but without a number or a copy, so it does not count) |

The details and the papers need the `sellerPapers` permission, the rest `sellerHub`. Nidhi's key has both. A staff
login made in Workspaces can get only one of them.

In the details, the tracker and the papers a field you leave out keeps its value, and `null` clears it (except
`status` and `type`). `addresses` is the whole list: send every address you want to keep. `type` is needed on
every save of a paper.

`status` is one of `not_started`, `documents_ready`, `applied`, `under_review`, `approved`, `live`, `suspended`;
dates are `YYYY-MM-DD`. `businessType` is one of `proprietor`, `partnership`, `llp`, `company`, `huf`, `trust`,
`other`; an address `kind` is `registered`, `pickup` or `apob` (extra warehouse on the GST registration). A
paper's `type` is one of the `requirements` keys of `GET /seller-hub/platforms`, except `gstin`,
`gstin_or_enrolment`, `pan`, `bank` and `pickup_address`, which belong in the details. Nidhi does not send
products, prices or stock to a marketplace. Never send an Aadhaar number.

## 🚀 Full AI Team (`agentId: team`)

One key with every route above.

## Errors

| Code | Meaning |
|---|---|
| 400 | Bad body (the message lists the fields), or a setup step is missing |
| 401 | Key missing, wrong, stopped or plan ended |
| 403 | Route belongs to another agent, or needs the platform owner |
| 404 | Not found, or belongs to another customer |
| 409 | Name already taken (e.g. session name) |
