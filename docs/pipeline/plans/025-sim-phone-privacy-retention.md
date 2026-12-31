# Plan 025: SIM phone in the privacy policy and terms, and old SIM data deleted

| | |
|---|---|
| Status | APPROVED by owner on 2026-12-31 ("do it all yourself"); built by Claude on `feature/015-sim-phone`, see `reports/023-027-impl.md` |
| Branch | `feature/025-sim-phone-privacy-retention` |
| Base | `feature/015-sim-phone` at `991eab19` (the reviewer diffs against this) |
| Size | about 3 hours of work |
| Legal flag | YES (see section 8) |

> The implementer has not seen the planning conversation. Everything needed is in this file,
> `docs/pipeline/PROJECT.md` and the code. Leave no design choice open.
> NOT legal advice: the texts below are a draft for a lawyer to check.

## 1. Goal and user outcome

- **Who**: customers and the people they call or text. They can read what the SIM phone feature stores and for how long.
- **Why now**: before SIM phone is sold, the public privacy policy (`dashboard/public/privacy-policy.html`) and terms
  (`dashboard/public/terms.html`) say nothing about it, and SIM calls and SMS are kept forever.
  What the code really stores (checked 2026-12-30):
  - per phone: name given by the customer, model, Android version, app version, SIM labels, last seen time;
  - per call made or received through Artha: number, contact name if known, direction, status, start/answer/end times,
    talk seconds, outcome, the customer's note and reply text;
  - **the phone's whole Android call log** once the person allows the "call history" permission
    (`CallHistory.kt` reads every row: number, the name the phone has saved, type, time, duration, SIM) — personal
    calls on that phone included;
  - per SMS sent through Artha: number, text, status. Received SMS are not read (the app has no `READ_SMS`).
  - Person erasure already deletes SIM calls and SMS (`src/modules/privacy/person-erasure.service.ts:256`).
- **How we will know it works**:
  1. `privacy-policy.html` has a section with id `sim-phone` listing the data above, why, and that it is deleted after
     180 days.
  2. `terms.html` says the fee rule (from plan 024) and that the customer must use their own SIM lawfully (no bulk or
     unsolicited telemarketing, TRAI rules).
  3. With `SIM_PHONE_RETENTION_DAYS` unset, ended SIM calls and finished SMS older than 180 days are deleted within an
     hour of the server running; with `0` nothing is deleted.

## 2. In scope / Out of scope

**In scope**
- Two static HTML sections, one hourly delete job, `.env.example`, tests.

**Out of scope** (do not build, even if it looks easy)
- An in-app switch to stop sharing the call log (open question, section 9).
- Changes to AI call retention (`AI_CALLING_RETENTION_DAYS` stays as is).
- Translations of the policy pages (they are English only today).

## 3. Tasks

### Task 1: delete old SIM rows
- **Files to touch**: `src/modules/sim-phone/sim-phone.service.ts`.
- **Change**:
  ```ts
  const DEFAULT_RETENTION_DAYS = 180;
  /** Deletes ended calls and finished SMS older than SIM_PHONE_RETENTION_DAYS (default 180; 0 keeps them). */
  async deleteOld(): Promise<number>
  ```
  `days = process.env.SIM_PHONE_RETENTION_DAYS === undefined || process.env.SIM_PHONE_RETENTION_DAYS === '' ? 180 : Number(...)`;
  `if (!(days > 0)) return 0`. Delete `SimCall` where `status = 'ended'` and `createdAt < now - days`; delete
  `SimMessage` where `status != 'requested'` and `createdAt < now - days`. Use `repo.delete(where)`; return the sum of
  `affected`. Run it from an hourly `setInterval(...).unref()` started in `onModuleInit` and cleared in
  `onModuleDestroy` (if plan 024 already added a timer, call both from the same tick).
- **Pattern to copy**: `deleteOldCalls` in `src/modules/ai-calling/ai-calling.service.ts:639` and its timer in
  `src/modules/ai-calling/call-outcome.service.ts:67`.
- **Done-check**: `npx jest src/modules/sim-phone` passes.

### Task 2: tests
- **Files to touch**: `src/modules/sim-phone/sim-phone.service.spec.ts`.
- **Change**: cases: unset env → a 200-day-old ended call and a 200-day-old sent SMS are deleted, a 10-day-old call
  stays, a 200-day-old call with status `requested`/active stays; env `0` → nothing deleted; env `30` → a 40-day-old
  call is deleted. Restore env in `afterEach`.
- **Pattern to copy**: the AI-calling retention test at `src/modules/ai-calling/ai-calling-flow.spec.ts:1089`.
- **Done-check**: the new cases pass.

### Task 3: `.env.example`
- **Change**: after `AI_CALLING_RETENTION_DAYS`:
  ```
  # SIM phone calls, synced call history and SMS older than this many days are deleted every hour.
  # Default 180. 0 keeps them for ever (then change the privacy policy, which promises 180).
  # SIM_PHONE_RETENTION_DAYS=180
  ```

### Task 4: privacy policy section
- **Files to touch**: `dashboard/public/privacy-policy.html`.
- **Change**: a new `<h2 id="sim-phone">SIM phone (Artha SIM app)</h2>` after the "Facebook Pages and Threads lookups"
  section, in the same markup as the `youtube-google` section, saying in plain words:
  1. What: the list in section 1 above, including "the call history of the phone (all calls on it, also personal ones,
     with the names saved on the phone) if you allow the call history permission in the app".
  2. Why: to place calls and SMS the business asks for, show call history and reports in the dashboard, and run AI
     calls the business starts.
  3. Not read: received SMS, call audio is not recorded by Artha (the AI agent hears the call only while it talks).
     TODO: confirm with the owner/implementer that no call audio is stored (check `CallVoice.kt` and the AI-calling
     recording settings) before release; if it is, say so instead.
  4. Kept: 180 days, then deleted automatically; a person can ask for erasure earlier (link to `#data-deletion`).
  5. Who sees it: the business that paired the phone, and our staff for support.
  Also add one line to "Information we receive" pointing to `#sim-phone`, and bump the page's "last updated" date.
- **Pattern to copy**: the `youtube-google` section in the same file (commit `ef932cd0`).
- **Done-check**: open `http://localhost:2785/privacy-policy.html` (or the dashboard dev server) and read it.

### Task 5: terms section
- **Files to touch**: `dashboard/public/terms.html`.
- **Change**: a section "SIM phone" saying: (a) the customer pairs only phones and SIMs they own or may use; (b) the
  customer is responsible for calls and SMS from their SIM, including India's TRAI rules on commercial communication;
  bulk or unsolicited telemarketing from a 10-digit SIM is not allowed; (c) a fee per paired phone per 30 days may be
  charged from the wallet, shown in the dashboard before pairing, with no refund for a phone removed during a period;
  (d) the app is downloaded from our link, not an app store. Bump the "last updated" date.
- **Pattern to copy**: the existing sections in `terms.html`.
- **Done-check**: page reads correctly in a browser.

## 4. Data model and API changes

None. No migration, no route.

## 5. Security

- **Authorization**: none changed.
- **Personal data**: this plan deletes data; it reads none. The delete only touches ended calls and finished SMS, so no
  call in progress loses its row.
- **Abuse cases**: none.

## 6. Scale

- Two `DELETE ... WHERE createdAt < ?` per hour; `sim_calls` and `sim_messages` have `(businessId, createdAt)` indexes,
  which do not lead with `createdAt`. Acceptable now (rows per business are bounded by retention). At 100x, add a
  `createdAt` index or batch deletes.

## 7. Tests

- Task 2 cases. By hand: read both pages.

## 8. Legal flag

YES. New disclosure of personal data of third parties (the people called/texted, and the whole phone call log). Run
`/legal` before release. Questions for a lawyer:
- Is uploading the whole call log (personal calls included) acceptable under India's DPDP Act 2023 with consent given
  only by the phone owner, not the other callers?
- Is 180 days a reasonable period?

## 9. Risks and open questions

- **Open question** (owner, not blocking this plan): should the app sync only calls made through Artha, or let the
  person turn call-history sync off? Today it syncs everything. A follow-up plan can add a switch.
- **Risk**: the policy promises 180 days; an operator who sets `SIM_PHONE_RETENTION_DAYS=0` breaks that promise. The
  `.env.example` text says so.
