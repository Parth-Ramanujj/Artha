# Plan 030: Artha SIM app - Customers tab: upload a list from the phone, call, AI-call, track

| | |
|---|---|
| Status | APPROVED by owner on 2026-12-31 |
| Branch | `feature/015-sim-phone` |
| Base | `feature/015-sim-phone` after plan 029 is merged on it |
| Size | about 7 hours of work |
| Legal flag | YES (same as plan 029, section 8) |

> Needs plan 029 (tables `call_lists`, `call_list_contacts`, `CallListsService`). Read `sim-phone-android/README.md`
> first: the app builds its views in code (`Ui.kt` helpers), talks to Artha over one WebSocket (`Link.kt`), and
> events that must not be lost go through `Outbox`.

## 1. Goal and user outcome

- **Who**: the person using the Artha SIM app on the business's phone.
- **What they can do afterwards**: in a new **Customers** tab, pick an .xlsx/.csv file from the phone and upload it
  as a call list; see every list and its people with status (new, no answer, interested, call back, not
  interested, wrong number, do not call), score, last summary and next step; tap a person to call them from the SIM,
  start an AI call with them (the briefing names their business), change their status or write a note; and start
  "AI call this list" with the consent checkbox. The call screen also shows the person's business when they are on
  a list.
- **How we will know it works**:
  1. On the emulator against a server with plan 029, uploading a .csv from the phone's Downloads shows the new list
     with the right number of people.
  2. Calling a person from the list and saving "Interested" after the call changes their status in the app and on
     the dashboard.
  3. "AI call this list" with the box ticked queues calls; without it the button stays disabled.
  4. A list row's status changes in the app within a few seconds of an AI call's analysis.

## 2. In scope / Out of scope

**In scope**: device protocol messages, one HTTP upload route for the phone, the Customers tab, list and person
pages, tab icon, texts (en, gu, hi), README, tests.

**Out of scope**: editing or deleting lists from the phone (dashboard does it); offline copy of lists on the phone
(only what was last received is kept in memory); contacts import from the phone's address book.

## 3. Tasks

### Task 1: upload route for the phone
- **Files**: `src/modules/sim-phone/sim-phone.controller.ts`, `sim-phone.service.ts`, `sim-phone.service.spec.ts`.
- **Change**: `@Public() @Post('device/lists') @Throttle({ medium: { limit: 10, ttl: 60_000 } })` with
  `FileInterceptor('file', { limits: { fileSize: 5 MB } })` and a `name` field (max 150). Reads
  `Authorization: Bearer <token>`, calls `SimPhoneService.authenticate(token)` (the method the WebSocket uses); 401
  when it returns null. Then `access(phone.apiKeyId).simPhone` must be true (403 otherwise). Calls
  `CallListsService.upload(phone.businessId, name, file, 'phone')` (the same method the dashboard route uses).
- **Pattern to copy**: the `pair` route for public + throttle; `previewUpload` in `ai-calling.controller.ts` for the
  file.
- **Done-check**: tests: no token 401; another business's lists are never touched; upload creates rows.

### Task 2: device protocol
- **Files**: `src/modules/sim-phone/device-protocol.ts`, `sim-phone.service.ts`, `device-protocol.spec.ts`,
  `sim-phone.service.spec.ts`.
- **Change**: phone → server: `lists` (no fields); `listContacts { listId: uuid, status?: <status enum>,
  page: int 1..1000 }`; `contactUpdate { eventId, contactId: uuid, status?: <status enum>, notes?: string max 1000 }`
  (through the Outbox); `listCall { requestId, listId: uuid, agentId: uuid, consentConfirmed: literal true,
  only: 'new' | 'not_done' }`. Server → phone: `lists { lists: { id, name, total, counts: Record<status, number> }[] }`
  (newest 50); `listContacts { listId, page, total, contacts: PhoneListContact[] }` (50 a page, fields: id, phone,
  name, company, about, status, score, temperature, lastSummary, nextStep, notes, lastCallAt as ms);
  `listCallReply { requestId, ok, queued?, skipped?, error? }`. `listCall` needs `access().aiCalling` and an agent of
  this phone (`agentsOf`). A list run is one request and does not count against `AI_CALLS_FROM_PHONE_PER_HOUR`;
  list runs are limited to 5 an hour per phone (a new map like `aiCallsFromPhone`). `CallListsService.recordCall`
  calls a new `SimLine.listsChanged?(businessId)` so online phones of the business get `lists` again (copy
  `aiCallsChanged`). `briefOf` adds `company` and `about` from the newest list row with that number.
- **Done-check**: `npx jest src/modules/sim-phone` passes with cases for each message and for another business's
  list id (nothing sent back but an empty/denied answer).

### Task 3: Customers tab in the app
- **Files**: `sim-phone-android/.../Tab.kt` (new `CUSTOMERS(R.string.tab_customers, R.drawable.ic_tab_customers)`
  after `CALLS`), new `CustomersTab.kt`, `MainActivity.kt` (`show`, `Typed` fields `listOpen`, `listFilter`,
  `contactOpen`, `listPage`, `listConsent`), `Link.kt` (messages above, `uploadList(uri, name, done)` with OkHttp
  multipart to `$server/api/sim-phone/device/lists` and the stored token), new `res/drawable/ic_tab_customers.xml`
  (a simple people outline, 24dp, same style as `ic_tab_calls.xml`), strings in `values`, `values-gu`, `values-hi`.
- **Change**:
  - Lists page: heading "Customers", button "Upload list" (opens `Intent.ACTION_OPEN_DOCUMENT` with types
    `text/csv`, `text/comma-separated-values`, `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`;
    name defaults to the file name without extension), a note "Columns: mobile, name, business, description
    (optional)", then one card per list with total and colored counts.
  - List page: back, filter chips (All, New, Interested, Call back, No answer, Not interested), rows like the AI
    call rows of `AiTab.kt` (score badge, name, business, status, next step), "Load more" for paging, and a card
    "AI call this list" with agent chips, a checkbox "These people agreed to be called and are not on DND"
    (required), choice New only / Not done yet, and the start button.
  - Person page: name, business, about, status chips (tap to change → `contactUpdate`), notes input with Save,
    last summary and next step, buttons Call (`screen.call(number)`) and AI call (`Link.startAiCall` with the
    briefing `listBriefing` text built the same way as the server).
  - Hide the tab when the phone is not paired.
- **Pattern to copy**: `AiTab.kt` (list, page, back with `openAiCall`), `CallsTab.kt` rows.
- **Done-check**: `./gradlew testDebugUnitTest lintDebug assembleDebug` with 0 lint errors; emulator screenshots of
  the three pages in Gujarati.

### Task 4: docs
- README section "Customers"; report `docs/pipeline/reports/030-impl.md`.

## 4. Data model and API changes

No new tables. One new route `POST /api/sim-phone/device/lists` (multipart, public, phone token). Device protocol
messages in task 2. `openapi.json` regenerated.

## 5. Security

- The upload route is public only in the Nest sense: it needs the phone's token, checked like the WebSocket, and the
  key's `simPhone` access; the business comes from the phone row, never from the request.
- Every list and contact id from the phone is looked up with `businessId` of the phone; a foreign id gets an empty
  or `ok: false` answer.
- `listCall` needs `aiCalling` access, an agent of this phone, `consentConfirmed: true`, and the 5-runs-an-hour limit.
- The token is never logged; file contents are not logged.

## 6. Scale

Pages of 50; lists capped at the newest 50 on the phone. `listsChanged` sends one message per online phone of the
business per analysed call: fine for a few phones; debounce to once per 5 s per business if it grows.

## 7. Tests

Server: specs above. App: a unit test for the briefing text and for the file-name-to-list-name helper in
`app/src/test/...`.

## 8. Legal flag

YES, see plan 029.

## 9. Risks and open questions

- Android may give a file without a `.csv`/`.xlsx` name (Drive files); send the display name from
  `OpenableColumns.DISPLAY_NAME`, and fall back to the MIME type to pick the extension.
