# Plan 022: Artha SIM app logs in with an Artha API key, shows only that key's features, and sends the call history to Artha

| | |
|---|---|
| Status | APPROVED by owner on 2026-12-30 (asked for in the owner's answer to plan 021, question 1) |
| Branch | `feature/015-sim-phone` (worktree `D:\testing\Artha-015-sim-phone`, built by Claude like 015-021) |
| Base | `feature/015-sim-phone` at `f6d92210`, plus the uncommitted work of plans 015-021 |
| Size | about 6 hours |
| Legal flag | YES (section 8) |

## 1. Goal and user outcome

- **Who**: the owner, and the people the owner gives an Artha API key to (customers, staff).
- **Owner's words (2026-12-30)**: everything must show in Artha too; Artha gives keys, the app logs in with them, and a key
  may give limited features.
- **After**:
  - The app's Connection tab can log in with the server address and an Artha API key (besides the QR / code of today).
    The key is used once and not kept on the phone.
  - The phone belongs to the key's business and remembers which key paired it. Switching the key off, deleting it, its
    expiry, or taking SIM Phone away from it logs the phone out at its next connection.
  - The AI call tab shows only when the key may use AI Calling (feature or page) and is not a viewer key.
  - The phone's call history goes to Artha and shows in the dashboard's SIM Phone call list, without duplicates of
    calls Artha already recorded.
- **How we will know it works**:
  1. A key made in API Keys with only "SIM Phone" logs the app in; the app shows four tabs (no AI call).
  2. The same with "SIM Phone" and "AI Calling" shows five tabs.
  3. Switching that key off in API Keys makes the app show "Not paired" within a minute (reconnect).
  4. A viewer key or a key without SIM Phone gets a clear message and no pairing.
  5. After allowing call history, the dashboard's SIM Phone calls list shows the phone's past calls once each.

## 2. In scope / Out of scope

**In scope**: column `apiKeyId` on `sim_phones`; key check at every phone connection; `access` message; key login in
the app; call history sync (phone to server, in batches, with acknowledgement).

**Out of scope**: a new kind of key or a new feature id (keys and their page ticks exist: memory
"trial-keys-in-api-keys"); a dashboard change (imported calls show in the existing list); creating contacts from the
call history (it would fill Contacts with private calls); reading SMS.

## 3. Tasks

### Task 1: remember the key on the phone row
- **Files**: `src/modules/sim-phone/entities/sim-phone.entity.ts`, new
  `src/database/migrations/1794520000000-AddSimPhoneApiKey.ts`, `src/modules/sim-phone/sim-phone.controller.ts`
  (`createPairCode`), `src/modules/sim-phone/sim-phone.service.ts` (`createPairCode`, `pair`, `authenticate`).
- **Change**:
  - Column `apiKeyId: varchar(36) nullable` (no foreign key, like `businessId`), data database.
  - Migration: add the column on SQLite and PostgreSQL; `down` drops it. Pattern: `1794510000000-AddSimCalling.ts`.
  - `createPairCode(businessId, server, apiKeyId: string | null)`: kept in the pending code; `pair` saves it.
    The controller passes `apiKey?.id ?? null`.
  - New private `keyAccess(apiKeyId): Promise<{ simPhone: boolean; aiCalling: boolean }>`: null id → both true (open
    mode / old phones). Otherwise load the key (`isActive`, `expiresAt`, `role`, `allowedFeatures`); missing, inactive or
    expired → both false. `simPhone` = the key may reach `POST sim-phone/pair-codes`, `aiCalling` = it may reach
    `POST ai-calling/calls` and its role is not viewer. "May reach" uses the same rule as `ApiKeyGuard`: when
    `pagesOf(allowedFeatures)` is not null use `pagesReachRoute`, else `canUseFeature(allowedFeatures, feature)`
    (check the guard and reuse its code; if it has a helper, call it).
  - `authenticate(token)`: also select `apiKeyId`; when `keyAccess(...).simPhone` is false, return null (the gateway then
    closes with the "unpaired" result it uses for a wrong token).
- **Done-check**: jest cases of section 7 pass; `npm run migration:run` style check on SQLite and PGlite (memory
  "postgres-local-test-pglite").

### Task 2: tell the phone what the key allows
- **Files**: `device-protocol.ts`, `sim-phone.service.ts` (`onHello`, the `aiCall` handler of plan 021).
- **Change**: after hello send `{ type: 'access', aiCalling: boolean }`. Plan 021's `aiCall` handler refuses with
  `'This key may not start AI calls'` when `aiCalling` is false. Send `agents` only when `aiCalling` is true.
- **Done-check**: jest.

### Task 3: key login in the app
- **Files**: `LinkTab.kt` (plan 021), `Link.kt`, strings (en, gu, hi).
- **Change**:
  - Pairing card gets two chips: "API key" (first) and "Code / QR". API key form: server, API key (password field,
    `TYPE_TEXT_VARIATION_PASSWORD`, no suggestions), phone name, "Log in".
  - `Link.login(server, apiKey, name, done)`: `POST {server}/api/sim-phone/pair-codes` with header `X-API-Key` and body
    `{"server": server}`, then the existing `pair` with the returned code. The key is held only in that function's
    variables. Errors: 401 → `R.string.key_wrong` ("This key is wrong, switched off or expired."), 403 →
    `R.string.key_no_sim` ("This key may not use SIM Phone."), other → the server's `message` or a network error text.
    Same https rule as pairing (`cleanServer`).
  - `Link.access` (`aiCalling` flag, default false until the server says) from the `access` message; `MainActivity` hides
    the AI tab when false (and moves to PHONE if it was open).
- **Pattern to copy**: `Link.pair`.
- **Done-check**: hand checks 1, 2 and 4 of section 1.

### Task 4: call history to Artha
- **Files**: `device-protocol.ts`, `sim-phone.service.ts` (new `onHistory`), `CallHistory.kt` (plan 021), `Link.kt`,
  `Calls.kt` (trigger after a call ends).
- **Change**:
  - Protocol, phone to server: `history { type:'history', entries: z.array(z.object({ id: z.string().regex(/^\d{1,19}$/),
    number: z.string().min(1).max(20), name: z.string().max(200).optional(), direction: z.enum(['in','out']), outcome:
    z.enum(SIM_CALL_OUTCOMES), at: z.number().int().positive(), seconds: z.number().int().min(0).max(86400), slot:
    slot.optional() })).min(1).max(100) }`. Server to phone: `{ type:'historyAck'; upTo: string }` (the largest id
    stored or skipped).
  - `onHistory(phone, msg)`: for each entry: `deviceCallId = 'log-' + id`; skip when that row exists (unique index
    `UQ_sim_calls_device`) or when a call of this phone with the same number started within 90 seconds of `at`
    (Artha already has it); else insert `{ businessId, phoneId, deviceCallId, direction, number, contactName: name ??
    null, simSlot: slot ?? null, status: 'ended', outcome, startedAt: at, answeredAt: outcome === 'answered' ? at : null,
    endedAt: at + seconds, durationSeconds: seconds, automatic: false }`. One query for the existing ids and one for the
    nearby calls of the batch (number IN, startedAt BETWEEN min-90s and max+90s), then one insert. Reply `historyAck`.
    At most one `history` message per phone every 2 seconds (in-memory); a faster one is dropped without reply.
  - App: `CallHistory.sync()` when online and READ_CALL_LOG is granted: read entries with `_ID > lastAck` (prefs
    `history_ack`, default 0) ordered by `_ID` ascending, 100 at a time; map TYPE 1 → in/answered (or no_answer when
    duration 0), 2 → out/answered (no_answer when duration 0), 3 → in/missed, 5 → in/rejected, others skipped but still
    acknowledged; send; on `historyAck` save `upTo` and send the next batch; stop when none. Called after `ready` from the
    server, 5 seconds after a call ends, and by "Sync now". Whole history (owner: "everything").
  - Calls tab: a muted line "Also shown in Artha" when the sync is on.
- **Done-check**: section 7 tests; hand check 5.

### Task 5: tests, texts, docs
- Strings in en, gu, hi. README of the app: key login, what the history sync sends. `openapi.json` unchanged (no route
  change) — confirm with `npm run openapi:export` and `git diff --stat openapi.json`.
- `docs/legal/` data map: add the call history (number, name as saved on the phone, time, length, direction) sent to the
  business's own Artha server, kept like other SIM calls.

## 4. Data model and API changes

- `sim_phones.apiKeyId varchar(36) NULL`, migration `1794520000000-AddSimPhoneApiKey.ts`; rollback drops the column
  (phones then have no key and act as open-mode phones; no other data lost).
- No HTTP route changes. `POST sim-phone/pair-codes` now records the calling key.
- Phone WebSocket: `access`, `history`, `historyAck`.

## 5. Security

- The API key travels once over https to the business's own server and is not stored on the phone.
- Tenant: the phone lands in the key's business (`businessId` of the key, as `createPairCode` does today); every message
  of the phone is scoped by its own `phoneId` and `businessId`.
- Revoking: inactive, deleted or expired keys, and keys without SIM Phone, cannot connect phones they paired.
  A phone that is connected at that moment stays until it reconnects (at most until the next network change or server
  restart). TODO (later, not in this plan): drop live connections when a key is changed.
- AI calls need the AI Calling right and a non-viewer key, checked on the server, not only by hiding the tab.
- History: only the phone's own calls into its own business; ids are digits only; 100 per message; 1 message per 2 s.

## 6. Scale

- `keyAccess` is one key lookup per phone connection. History: two selects and one insert per 100 entries; the
  business-created index and the unique device index cover the lookups (nearby-call query filters by `phoneId`, `number`,
  `startedAt`; add no index now — a phone has a few thousand calls).

## 7. Tests

- `sim-phone.service.spec.ts`: pairing stores `apiKeyId`; `authenticate` refuses for inactive, expired, deleted key and
  for a key without simPhone (feature list and page list); accepts null key; `access` false for a viewer key and for a
  key without aiCalling; `aiCall` refused then; `onHistory` inserts new, skips existing `log-` ids, skips a call within
  90 s with the same number, acks the largest id, drops a second message inside 2 s.
- `device-protocol.spec.ts`: valid and invalid `history` (101 entries, id with letters, seconds > 86400).
- Android: the TYPE mapping as a pure function test.
- By hand: section 1.

## 8. Legal flag

YES: the phone's whole call history (other people's numbers and names as saved on the phone) is now sent to and stored on
the business's Artha server. Lawyer questions: consent and notice for call-history upload under the DPDP Act; Google Play
call-log policy if the app is ever listed. Update `docs/legal/data-map.md`.

## 9. Risks and open questions

- **Risk**: a huge history (tens of thousands) takes many round trips; acceptable (runs in the background, resumes from
  the last ack).
- **Risk**: call-history names may be private; they are stored as the phone has them. Deleting the phone on the dashboard
  does not delete its calls today (unchanged behaviour); say so to the owner.
- **Open**: none blocking.
