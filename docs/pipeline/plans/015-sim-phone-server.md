# Plan 015: SIM phone, part 1: the server

| | |
|---|---|
| Status | APPROVED by owner on 2026-12-29 |
| Branch | `feature/015-sim-phone-server` |
| Base | `origin/feat/deal-contact-link` at `f6d92210` (the reviewer diffs against this). Run `git fetch origin` first: the local branch of that name is older |
| Size | About one full day, the upper limit for one plan. One new module, three tables, ten routes, one websocket. The Android app (016) and the dashboard page (017) are separate plans |
| Legal flag | YES (see section 8) |

> The implementer has not seen the planning conversation. Everything needed is in this file,
> `docs/pipeline/SIM-PHONE-ROADMAP.md`, `docs/pipeline/PROJECT.md` and the code. Name exact files,
> functions and values. Leave no design choice open. If a fact is not confirmed, write
> "TODO: confirm" and say who confirms it.

## 1. Goal and user outcome

- **Who**: businesses that call and text their customers from their own SIM. In this plan only
  unrestricted keys can reach the routes; plan 017 opens them to customers together with the page.
- **What they can do afterwards**: through the API, pair an Android phone, tell it to dial, answer,
  hang up, hold, mute or send keypad tones, send an SMS, and read the history of both. A fake phone
  in the tests plays the Android app, so the server is finished and proven before the app exists.
- **Why now**: Artha places calls only through Twilio, Plivo and Exotel. It has no SIM calling and
  no SMS at all. The Android app and the page both need a fixed protocol to build against.
- **How we will know it works**:
  1. `npx jest src/modules/sim-phone` passes, including a test where a fake phone pairs over HTTP,
     connects over a real websocket, receives a dial command and reports the call to its end.
  2. A key of business A gets 404 for every phone and call of business B (tests).
  3. With no phone connected, `POST /api/sim-phone/calls` answers 409 and dials nothing later.
  4. A customer key (limited to features or pages) gets 403 on every route except pairing.
  5. Full Jest shows no failure that is not in PROJECT.md section 5.1.

## 2. In scope / Out of scope

**In scope**
- New module `src/modules/sim-phone`, its migration, its erasure, its tests.
- `docs/sim-phone-protocol.md`: the messages between phone and server, for plan 016.

**Out of scope** (do not build, even if it looks easy)
- Any dashboard change, any feature or page id (plan 017).
- The Android app (plan 016).
- Incoming SMS. The app will not have permission to read SMS, on purpose (roadmap).
- Bulk calling, bulk SMS, lists, schedules, retries, queues for an offline phone.
- Call audio, recording, AI on SIM calls.
- A fourth `TelephonyName` in `ai-calling`. The SIM phone is not one of those providers.
- Missed-call follow-up through `customer-care` (plan 018).
- Pushing live state over Socket.IO. The page will poll `GET sim-phone/live`.

## 3. Tasks

Small and ordered. Each task leaves lint, typecheck and tests passing.

### Task 1: Tables and entities

- **Files to touch**:
  - `src/modules/sim-phone/entities/sim-phone.entity.ts` (new, class `SimPhone`)
  - `src/modules/sim-phone/entities/sim-call.entity.ts` (new, class `SimCall`)
  - `src/modules/sim-phone/entities/sim-message.entity.ts` (new, class `SimMessage`)
  - `src/database/migrations/1794500000000-AddSimPhone.ts` (new, class `AddSimPhone1794500000000`)
  - `src/database/add-sim-phone.spec.ts` (new)
  - `src/app.module.ts`: in the `data` connection's entity list (next to line 277, `chat-archive`)
    add `__dirname + '/modules/sim-phone/**/*.entity{.ts,.js}'`
  - `src/database/data-source.ts`: next to line 57 add
    `sourceGlob('..', 'modules', 'sim-phone', '**', '*.entity{.ts,.js}')`
  - `src/modules/business/business-erasure.ts`: add `'sim_calls'`, `'sim_messages'`, `'sim_phones'`
    to `ERASED_TABLES`, in alphabetical place
- **Change**: the columns are in section 4. Migration `1793900000000` is taken by plan 009 and `1794000000000` by plan 012 (Seller Hub).
- **Pattern to copy**: `src/modules/chat-archive/entities/chat-archive.entity.ts` (column helpers
  `dateColumnType`, `jsonColumnType`, `DateTransformer`),
  `src/database/migrations/1793730000000-AddChatArchives.ts` (`portableTable`, `hasTable` check),
  `src/database/add-chat-archives.spec.ts`
- **Done-check**: `npx jest src/database/add-sim-phone.spec.ts src/modules/business/business-erasure.spec.ts` passes

### Task 2: The message format

- **Files to touch**: `src/modules/sim-phone/device-protocol.ts` (new),
  `src/modules/sim-phone/device-protocol.spec.ts` (new), `docs/sim-phone-protocol.md` (new)
- **Change**: `device-protocol.ts` exports zod schemas and their types. Unknown extra fields are
  dropped, not refused, so a newer app can talk to an older server.

  Export `DEVICE_SOCKET_PATH = '/api/sim-phone/device'`, `PROTOCOL_VERSION = 1`, the type
  `ServerMessage`, and `parseDeviceMessage(text: string): DeviceMessage | null` (null when it is not
  JSON or does not match).

  **Phone to server** (`DeviceMessage`, told apart by `type`):

  | type | Fields |
  |---|---|
  | `hello` | `appVersion` (max 20), `androidVersion` (max 20), `model` (max 80), `sims`: up to 4 of `{slot: 0-3, label: max 40}`, `canControlCalls`: boolean (the app is the default dialer), `canSendSms`: boolean, `openCalls`: up to 10 `deviceCallId`s that are still going on **or** have events not yet acknowledged |
  | `call` | `eventId` (1-64), `deviceCallId` (1-64), `commandId` (uuid, optional: the `dial` that caused it), `direction`: `in` or `out`, `number` (max 30, `''` when hidden), `simSlot` (0-3, optional), `state`: `dialing`, `ringing`, `active`, `holding` or `ended`, `at` (ms since 1970), `muted` (boolean, optional), `route`: `earpiece`, `speaker`, `bluetooth` or `wired` (optional), `endReason`: `local`, `remote`, `missed`, `rejected`, `busy`, `canceled`, `error` or `unknown` (optional) |
  | `sms` | `eventId` (1-64), `commandId` (uuid), `state`: `sent`, `delivered` or `failed`, `error` (max 200, optional) |
  | `refused` | `commandId` (uuid), `error` (max 200): the phone could not do a command |

  **Server to phone** (`ServerMessage`):

  | type | Fields | Meaning |
  |---|---|---|
  | `ready` | `v: 1` | The token is right. The phone now sends `hello` |
  | `unpaired` | none | The token is not known. Forget it, stop reconnecting, show the pairing screen |
  | `dial` | `commandId`, `number` (E.164), `simSlot` (optional) | Place this call |
  | `call-action` | `commandId`, `deviceCallId`, `action`, `value` (optional) | `action`: `answer`, `reject`, `end`, `hold`, `unhold`, `mute`, `unmute`, `dtmf`, `route` |
  | `send-sms` | `commandId`, `number` (E.164), `body`, `simSlot` (optional) | Send this SMS |
  | `ack` | `eventId` | Stored. Drop it from the phone's queue |
  | `invalid` | `eventId` (when it could be read) | The message did not match. Drop it, do not resend |

  `docs/sim-phone-protocol.md` holds both tables and these rules for the app:
  1. Pair with `POST /api/sim-phone/pair`, keep the token, then connect to `wss://<server>` plus
     `socketPath` with the header `Authorization: Bearer <token>`. Never put the token in the URL.
  2. Send nothing before `ready`. Send `hello` first, then any stored events, oldest first, and the
     next one only after the `ack` or `invalid` of the one before.
  3. Store every `call` and `sms` event until its `ack`, so calls made while offline arrive later.
  4. Do every `commandId` at most once, also after a reconnect or a restart of the app.
  5. Trust the `unpaired` message, not the close code: some hosts (Render) lose close frames.
  6. Reconnect after 1, 2, 4, 8, 16, then every 30 seconds.
  7. Send events only for the SIMs the phone's owner has shared.
- **Pattern to copy**: zod use in `src/core/agent-tools/tool-descriptor.ts`
- **Done-check**: `npx jest src/modules/sim-phone/device-protocol.spec.ts` passes

### Task 3: The phone's websocket

- **Files to touch**: `src/modules/sim-phone/device-gateway.service.ts` (new, class
  `DeviceGatewayService`)
- **Change**: accepts phones on the API's own HTTP server. It knows sockets, not business rules.

  ```ts
  export interface DeviceHandler {
    authenticate(token: string): Promise<{ id: string } | null>;
    onMessage(phoneId: string, msg: DeviceMessage): Promise<'ok' | 'unpaired'>;
    onDisconnect(phoneId: string): Promise<void>;
  }
  handler?: DeviceHandler;                                // set by SimPhoneService.onModuleInit
  isOnline(phoneId: string): boolean;                     // hello received and socket open
  hello(phoneId: string): DeviceHello | null;             // the last hello, for "live"
  send(phoneId: string, msg: ServerMessage): boolean;     // false when not online
  disconnect(phoneId: string): void;                      // sends "unpaired", then closes
  ```

  Steps for a new connection:
  1. In the `upgrade` listener return at once when the path (without query, without trailing `/`)
     is not `DEVICE_SOCKET_PATH`: other listeners handle theirs.
  2. Address limit: `SlidingWindowLimiter(30, 60_000)` from `src/modules/events/ws-rate-limit.ts`,
     keyed by `resolveClientIp` (`src/common/utils/ip.ts`) with the config value
     `security.trustedProxies`. Over it: `socket.destroy()`. Call `refund` after a good login,
     because behind a proxy all phones can share one address.
  3. **Call `wss.handleUpgrade` in the same tick, before any `await`.** Socket.IO ends every other
     websocket that has written nothing after 1 second (`node_modules/engine.io/build/server.js:700`),
     so a slow database lookup before this line would cut off good phones.
  4. Then read the bearer token from the header and call `handler.authenticate`. Drop everything
     the phone sends before `ready`. Unknown or missing token: send `unpaired`, close with 4401.
  5. A phone that is already connected: `terminate()` the old socket, keep the new one. The old
     socket's `close` must not mark the phone offline (compare the socket before removing it).
  6. Send `ready`.
  7. Handle messages **one after another** per socket (a promise chain), so events keep their order.
     `parseDeviceMessage` gives null: send `invalid`. `onMessage` gives `'ok'`: send `ack` when the
     message has an `eventId`. It gives `'unpaired'`: treat as step 4. It throws: log it without the
     content and send nothing, so the phone sends it again next time.
  8. More than `TokenBucketLimiter(20, 100)` messages: `terminate()`.
  9. Ping every 25 seconds; a phone that has not answered the last ping is terminated.

  `WebSocketServer` options: `noServer: true, maxPayload: 64 * 1024, perMessageDeflate: false`.
  In `onModuleDestroy`: remove the listener, clear the ping timer, terminate all, close.
- **Pattern to copy**: `src/modules/ai-calling/media-gateway.service.ts` (listener, server lookup
  through `HttpAdapterHost`, shutdown)
- **Done-check**: `npx tsc --noEmit -p tsconfig.json` passes; behaviour is tested in task 6

### Task 4: Rules: phones, calls, SMS

- **Files to touch**: `src/modules/sim-phone/sim-phone.service.ts` (new, class `SimPhoneService`),
  `src/modules/sim-phone/sim-phone.module.ts` (new), `src/app.module.ts` (import `SimPhoneModule`
  next to `ChatArchiveModule`, line 441)
- **Change**: the module imports `TypeOrmModule.forFeature([SimPhone, SimCall, SimMessage, Contact],
  'data')`, `BusinessModule` and `AiCallingModule`. Every lookup by id also filters by `businessId`
  and throws `NotFoundException` otherwise.

  **Pairing**
  - `createPairCode(businessId)`: 10 characters from `ABCDEFGHJKLMNPQRSTUVWXYZ23456789` with
    `crypto.randomInt`, valid 10 minutes, kept in memory in a `Map`. A new code replaces the
    business's old one. Returns `{ code, expiresAt }`. Comment in the code:
    `shortcut: codes live in memory, a restart drops them; move to the database with a second instance`.
    Refuse with 409 when the business already has 10 phones ("Remove a phone first").
  - `pair(input)`: clean the code (upper case, drop spaces and `-`), take it out of the map
    **before** the first `await` (single use), refuse unknown or expired with 401 "This code is
    wrong or has expired". Check the 10-phone limit again. Token: `'owp_' + randomBytes(32).toString('hex')`,
    stored only as `hashApiKey(token, process.env.API_KEY_PEPPER)`. Returns
    `{ phoneId, token, socketPath: DEVICE_SOCKET_PATH }`. The token is never shown again.
  - `authenticate(token)`: find by `tokenHash`, set `lastSeenAt`, return `{ id }` or null.
  - `listPhones`, `renamePhone`, `removePhone`. Remove: end its open calls (`outcome: 'failed'`,
    `error: 'The phone was removed'`), delete the row, then `gateway.disconnect(id)`. History stays.

  **Dial**: `dial(businessId, keyId, { phoneId, number, simSlot })`, checks in this order:
  1. phone of this business, else 404
  2. `dialable(number)`, else 400 "Enter a valid number, e.g. 98765 43210 or 079 2345 6789". Export
     it from this file. It returns `toE164(number)` (`src/modules/ai-calling/contacts.ts`), and when
     that is null it also takes an Indian landline, which `toE164` refuses: with spaces, `-`, `(`, `)`
     and `.` removed, `^(?:\+?91|0)([1-8]\d{9})$` gives `+91` plus the group. Short codes such as 112
     and codes with `*` or `#` match neither, so they are refused. Do not change `toE164`: AI calls
     and WhatsApp use it.
  3. `gateway.isOnline`, else 409 "The phone is not connected. Open the Artha app on it"
  4. `hello.canControlCalls`, else 409 "Make the Artha app the phone app on this phone first"
  5. `AiCallingService.isDoNotCall(businessId, number)`, else 409 "This person asked not to be
     contacted"
  6. no open call on this phone (`status` not `ended`), else 409 "This phone is already in a call".
     Two requests at once: claim the phone id in a `Set` before the first `await` and release it in
     `finally`, as `CustomerCareService.report` does with `claimed`.

  Then save the call as `requested` with the contact's name (`Contact` by `businessId` and
  `waContactId = chatIdFor(number)`), and send `dial` with `commandId = call.id`. `send` gives false:
  mark it failed and answer 409. No event within 20 seconds: mark it `ended`, `outcome: 'failed'`,
  `error: 'The phone did not answer'` (a `setTimeout` with `unref()`, cleared on the first event).

  **Call actions**: `callAction(businessId, callId, action, value)`. The call must have a
  `deviceCallId` and not be `ended`, else 409 "This call has ended". `answer` and `reject` need an
  incoming call in `ringing`. `hold`, `unhold`, `mute`, `unmute`, `dtmf` and `route` need `active` or
  `holding`. Send it and return `{ sent: true }`; the new state arrives as an event.

  **SMS**: `sendSms(businessId, keyId, { phoneId, number, body, simSlot })`: checks 1 and 3 of
  dial, with `toE164` in place of `dialable` (a landline gets no SMS; 400 "Enter a valid mobile
  number, e.g. 98765 43210"), then `hello.canSendSms` (409 "Allow SMS for the Artha app on this phone first"), then
  `isDoNotCall`, then the limits: 20 per hour and 100 per day per phone, counted in `sim_messages`,
  else 429 "This phone has reached its SMS limit. Try again later". Save as `requested`, send
  `send-sms`. No event within 60 seconds: `failed`, `error: 'No answer from the phone. It may still
  have been sent'`.

  **Events from the phone** (`onMessage`). First load the phone by id; when it is gone return
  `'unpaired'`.
  - `hello`: save model, versions, sims, `lastSeenAt`. Then end every open call of this phone that
    has a `deviceCallId` not in `openCalls` (`outcome`: `answered` when it has `answeredAt`, else
    `failed`; `error: 'The end of this call was not reported'`).
  - `call`: find the row by `id = commandId` and `phoneId`, else by `phoneId` and `deviceCallId`,
    else make a new one (incoming, or dialled by hand on the phone). Order of states:
    `requested` 0, `dialing` and `ringing` 1, `active` and `holding` 2, `ended` 3. Ignore an event
    of a lower order. An `ended` row does not change, with one exception: `outcome` is `failed`,
    `deviceCallId` is empty and the event carries its `commandId` (the phone was only slow): reopen it.
    - Times come from `at`, but use now when `at` is more than 7 days old or more than 5 minutes ahead.
    - First `active` sets `answeredAt`. `ended` sets `endedAt`, `durationSeconds` and `outcome`:
      `answered` when `answeredAt` is set; else `rejected`, `busy` or `failed` from `endReason`
      `rejected`, `busy`, `error`; else `missed` for `in` and `no_answer` for `out`.
    - `number`: `dialable(number)`, else the raw text cut to 20 characters.
    - `muted` and `route` are kept in memory per call id, only for `live`, and dropped at `ended`.
  - `sms`: `requested` or `failed` can become `sent`, `delivered` or `failed`; `sent` can become
    `delivered` or `failed`; `delivered` never changes.
  - `refused`: a call without `deviceCallId`: `ended`, `failed`, with the phone's error. A call with
    one: only save `error`. An SMS: `failed` with the error.

  **Start-up** (`onApplicationBootstrap`): rows still `requested` have lost their timer. Set calls to
  `ended` and `failed`, SMS to `failed`, `error: 'The server restarted'`.

  **Logs**: never a phone number, a name or an SMS body. Ids only.
- **Pattern to copy**: `src/modules/chat-archive/chat-archive.module.ts`,
  `src/modules/chat-archive/chat-archive.service.ts`; paging as in
  `AiCallingService.listCalls` (`src/modules/ai-calling/ai-calling.service.ts`)
- **Done-check**: `npx tsc --noEmit -p tsconfig.json` passes and the app module compiles in task 6

### Task 5: Routes

- **Files to touch**: `src/modules/sim-phone/sim-phone.controller.ts` (new),
  `src/modules/sim-phone/dto/sim-phone.dto.ts` (new), `src/modules/auth/features.ts`,
  `src/modules/auth/features.spec.ts`, `openapi.json`
- **Change**:
  - One class `SimPhoneController`, `@Controller('sim-phone')`, with `@RequireUnscopedKey()` and
    `@RequireRole(ApiKeyRole.OPERATOR)` on the class. Do **not** add `@RequireActiveBusiness()`: it
    would refuse the public pairing route, and `BusinessScopeGuard` already refuses changes by a
    suspended business on every route.
  - `pair` has `@Public()`, `@HttpCode(200)` and `@Throttle({ medium: { limit: 10, ttl: 60_000 } })`.
  - `businessId(apiKey)` as in `src/modules/ai-calling/ai-calling.controller.ts`
    (`getOrCreateDefaultBusiness` when the key has none).
  - `features.ts`: add `'sim-phone'` to `UNRESTRICTED_ONLY_CONTROLLER_PATHS`. This keeps customers
    out until plan 017 moves it to a feature with a page. Extend the comment above that list.
  - `features.spec.ts`: a case like "username lookup is refused to every key limited to features or
    pages" for `sim-phone`.
  - Run `npm run openapi:export` and commit `openapi.json`.
- **Pattern to copy**: `src/modules/auth/accounts/accounts.controller.ts` (public route with a
  limit inside a guarded class), `src/modules/ai-calling/dto/ai-calling.dto.ts`
- **Done-check**: `npx jest src/modules/auth src/common/utils/body-dto-coverage.spec.ts` shows no
  new failure

### Task 6: The fake phone test

- **Files to touch**: `src/modules/sim-phone/sim-phone.flow.spec.ts` (new),
  `src/modules/sim-phone/sim-phone.service.spec.ts` (new)
- **Change**: the cases in section 7. The flow spec starts a Nest app with the real controller,
  service and gateway on port 0, an in-memory SQLite database, a guard that sets `request.apiKey`
  from a test header, and a stub `AiCallingService` with `isDoNotCall`. The fake phone is a `ws`
  client. Also attach a Socket.IO server to the same HTTP server and make `authenticate` take 1.5
  seconds in one test, to lock step 3 of task 3.
- **Pattern to copy**: app setup in `src/modules/privacy/person-erasure.spec.ts`
- **Done-check**: `npx jest src/modules/sim-phone` passes three times in a row, and Jest exits by
  itself (no open timers)

### Task 7: Erase one person

- **Files to touch**: `src/modules/privacy/person-erasure.service.ts` (function `eraseIn`),
  `src/modules/privacy/person-erasure.spec.ts`
- **Change**: next to the `MissedCall` line, delete `SimCall` and `SimMessage` rows with
  `{ businessId, number: anyPhone }` and add them to `other`. Before any delete, refuse with 400
  "End this call first, then delete it" when one of those calls is not `ended` (same words as
  `AiCallingService.eraseCalls`). Add both entities to the spec's data source and a case that keeps
  another number's and another business's rows.
- **Pattern to copy**: the `ChatArchive` lines in the same function
- **Done-check**: `npx jest src/modules/privacy` passes

## 4. Data model and API changes

All in the **data** database. `id` is a uuid; `createdAt` is a create date.

**`sim_phones`**

| Column | Type | Null | Notes |
|---|---|---|---|
| businessId | varchar 36 | no | index |
| name | varchar 60 | no | |
| model | varchar 80 | yes | |
| androidVersion, appVersion | varchar 20 | yes | |
| sims | json | no | `[{slot, label}]`, `[]` on pairing |
| tokenHash | varchar 64 | no | unique, `select: false` |
| lastSeenAt | datetime | yes | |

**`sim_calls`**

| Column | Type | Null | Notes |
|---|---|---|---|
| businessId | varchar 36 | no | index `IDX_sim_calls_business_created` (businessId, createdAt) |
| phoneId | varchar 36 | no | |
| deviceCallId | varchar 64 | yes | unique `UQ_sim_calls_device` (phoneId, deviceCallId) |
| direction | varchar 3 | no | `in`, `out` |
| number | varchar 20 | no | E.164, or `''` when hidden |
| contactName | varchar 200 | yes | |
| simSlot | integer | yes | |
| status | varchar 10 | no | `requested`, `dialing`, `ringing`, `active`, `holding`, `ended` |
| outcome | varchar 10 | yes | `answered`, `missed`, `rejected`, `no_answer`, `busy`, `failed` |
| error | varchar 200 | yes | |
| startedAt | datetime | no | |
| answeredAt, endedAt | datetime | yes | |
| durationSeconds | integer | no | default 0 |
| requestedBy | varchar 36 | yes | API key id; empty when dialled on the phone |

**`sim_messages`**

| Column | Type | Null | Notes |
|---|---|---|---|
| businessId | varchar 36 | no | index `IDX_sim_messages_business_created` (businessId, createdAt) |
| phoneId | varchar 36 | no | index `IDX_sim_messages_phone_created` (phoneId, createdAt) |
| number | varchar 20 | no | E.164 |
| contactName | varchar 200 | yes | |
| body | text | no | |
| simSlot | integer | yes | |
| status | varchar 10 | no | `requested`, `sent`, `delivered`, `failed` |
| error | varchar 200 | yes | |
| requestedBy | varchar 36 | yes | |
| updatedAt | update date | no | |

- **Migration**: `1794500000000-AddSimPhone.ts` in `src/database/migrations`. Creates the three
  tables when missing, through `portableTable`, on SQLite and PostgreSQL.
- **Rollback**: `down` drops the three tables. Pairings and history are lost; nothing else changes.

**API** (all under `/api/sim-phone`, Nest's default error shape)

| Method and path | Body or query | Answer |
|---|---|---|
| `POST pair-codes` | none | 201 `{ code, expiresAt }`; 409 at 10 phones |
| `POST pair` (public) | `{ code, name, model?, androidVersion?, appVersion? }` | 200 `{ phoneId, token, socketPath }`; 401; 409; 429 |
| `PATCH phones/:id` | `{ name }` | 200 phone |
| `DELETE phones/:id` | none | 204 |
| `GET live` | none | 200 `{ phones: [{ id, name, model, sims, online, canControlCalls, canSendSms, lastSeenAt }], calls: [open calls with muted and route] }` |
| `POST calls` | `{ phoneId, number, simSlot? }` | 201 call; 400, 404, 409 |
| `POST calls/:id/action` | `{ action, value? }` | 200 `{ sent: true }`; 400, 404, 409 |
| `GET calls` | `limit` (1-200, default 50), `offset`, `phoneId`, `outcome`, `search` (number or name) | 200 `{ items, total }`, newest first |
| `POST sms` | `{ phoneId, number, body, simSlot? }` | 201 message; 400, 404, 409, 429 |
| `GET sms` | `limit`, `offset`, `phoneId`, `search` | 200 `{ items, total }`, newest first |

Websocket: `GET /api/sim-phone/device` (upgrade). Not part of `openapi.json`.

## 5. Security

- **Authorization per endpoint**: OPERATOR or above, never a key limited to some WhatsApp numbers
  (`@RequireUnscopedKey`), never a customer key until plan 017. The business always comes from the
  key, never from the request; every query filters by it. The phone's token opens only the
  websocket, never a REST route, and a phone can only change rows with its own `phoneId`.
- **Input validation**: `name` 1-60 characters; `code` max 20; `number` max 30, then `dialable` (calls) or `toE164` (SMS);
  `simSlot` whole number 0-3; `body` 1-500 characters after trimming; `action` from the list;
  `value` needed for `dtmf` (`^[0-9*#]{1,20}$`) and `route` (four values), refused for the others;
  ids are uuids. Every websocket message goes through zod with the limits in task 2.
- **Secrets**: the token is shown once, stored as a hash, sent only in a header, never logged or
  returned. No new environment variable.
- **Personal data**: phone numbers, names and SMS text are stored in plain form, like chats and
  leads today. They are never logged. Incoming SMS and the phone's own call log are never read.
- **Abuse cases**:
  - Guessing a code: 32^10 codes, 10 minutes, single use, 10 tries a minute per address.
  - Taking over with a stolen token: remove the phone; the socket is closed at once.
  - Bulk calling: one call at a time per phone, no list route. A script could still dial one after
    another; that is accepted for now and written in section 9.
  - Bulk SMS: 20 an hour and 100 a day per phone.
  - A flood on the websocket: address limit, message limit, 64 KB per message.
  - Money: calls and SMS cost the business's own SIM plan, never Artha's wallet.

## 6. Scale

- **Queries**: the two lists use (businessId, createdAt). `live` asks for open calls of one business:
  filter by `businessId` and `status`, limited to 50; the business index is enough at this size.
  SMS limits use (phoneId, createdAt). Events look up by the unique (phoneId, deviceCallId).
- **N+1 and pagination**: lists have `limit` and `offset`, at most 200.
- **Caching and rate limits**: none new beyond section 5.
- **What breaks first at 100x users**: sockets live in one process. A second instance would not see
  phones connected to the first. The whole product already runs as one instance (PROJECT.md,
  risk 5), so this is accepted.

## 7. Tests

**`sim-phone.flow.spec.ts`** (real HTTP and websocket)
- Pair, connect, `ready`, `hello`, then `live` shows the phone online.
- Dial: the phone gets `dial` with the E.164 number; `dialing`, `active`, `ended` give a call with
  `outcome: 'answered'` and the right duration; every event gets its `ack`.
- Incoming call: `ringing`, then `answer` reaches the phone; and one never answered is `missed`.
- A wrong token gets `unpaired`. Removing a phone sends `unpaired` to it.
- A second connection of the same phone replaces the first and stays online after the first closes.
- With Socket.IO on the same server and a login that takes 1.5 seconds, the phone still gets `ready`.
- A message that is not JSON gets `invalid`, and the next good message still works.
- Reconnect: a call missing from `openCalls` is ended; one listed stays open until its event comes.

**`sim-phone.service.spec.ts`**
- A pair code works once, not after 10 minutes, and a new one cancels the old one. Two `pair` calls
  at the same time with one code: exactly one works.
- The eleventh phone is refused.
- `dialable`: a mobile, `079 2345 6789`, `+91 79 2345 6789` and `+44 20 7946 0958` work; ten digits
  starting with 2 without the 0 do not.
- Dial refusals: wrong business (404), 112 and `*121#` (400), offline, not the default dialer, do
  not call, already in a call (409). Two dials at once: exactly one is sent.
- No answer in 20 seconds gives `failed`; a late `dialing` with the `commandId` reopens it.
- Events out of order and sent twice change nothing. A wrong clock (`at` in 1970, `at` next year)
  uses the server's time.
- SMS: the 21st in an hour gives 429; `delivered` is never set back; `failed` can become `sent`.
- Another business's phone, call and history are never returned.
- Start-up closes rows left in `requested`.

**By hand**: none needed. The reviewer runs the suites. Use `--maxWorkers=4` for the full run.

## 8. Legal flag

**YES.** New personal data: numbers, names, call times and SMS text of a business's customers, and of
anyone who calls the shared SIM. Run `/legal` before customers get it (plan 017). Points for it:
- India's rules on commercial calls and SMS from ordinary 10-digit numbers.
- Telling people on the phone's setup screen that calls on the shared SIM are logged in Artha.
- How long history is kept. It has no automatic deletion today, like chats and leads.

## 9. Risks and open questions

- **Risk**: the Android app needs something the protocol lacks. Limited by: unknown fields are
  ignored, and `v` in `ready` allows a second version.
- **Risk**: someone scripts calls one after another. Limited by one call at a time and the
  do-not-call check. If it happens, add an hourly limit like the one for SMS.
- **Risk**: `isDoNotCall` does not read the sales agent's own do-not-contact list
  (`src/modules/sales-agent/do-not-contact.ts`). This gap exists today for AI calls too. Not fixed here.
- **Risk**: conflicts with plans 009 and 012 in `app.module.ts`, `data-source.ts`,
  `business-erasure.ts`, `features.ts` and `openapi.json`: both add lines in the same places. Keep both sides.
  Regenerate `openapi.json` after merging; do not merge it by hand.
- **Open question (owner, does not block)**: version 1 sends SMS but does not receive it, because of
  Play Protect and bank OTPs. Say so if incoming SMS is a must; it changes plan 016, not this one.
- **Limit**: toll-free numbers (1800 ...) cannot be dialled from the dashboard in this version.
- **Open question (owner, does not block)**: are 20 SMS an hour and 100 a day per phone right?
