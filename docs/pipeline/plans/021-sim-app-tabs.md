# Plan 021: Artha SIM app with five tabs (Phone, Calls, SMS, AI call, Connection)

| | |
|---|---|
| Status | APPROVED by owner on 2026-12-30 (with the answers in section 9) |
| Branch | `feature/015-sim-phone` (worktree `D:\testing\Artha-015-sim-phone`; the owner decided Claude builds the SIM phone work, so it stays on this branch with 015, 016, 017 and 019) |
| Base | `feature/015-sim-phone` at `f6d92210`, plus the uncommitted work of plans 015-019 in that worktree |
| Size | about 8 hours |
| Legal flag | YES (section 8) |

> The implementer has not seen the planning conversation. Everything needed is in this file,
> `docs/pipeline/PROJECT.md`, `sim-phone-android/README.md` and the code.

## 1. Goal and user outcome

- **Who**: the business owner who uses their own Android phone as Artha's SIM line.
- **Today** the app (`sim-phone-android/`) has one plain screen: pair, a list of permissions, a "dial pad" button and
  "unpair". Everything else happens on the dashboard. The owner showed screenshots of another app with a dark header and
  five bottom tabs (Dialer, Call Log, SMS, AI Call, Bridge) and wants Artha SIM to look and work the same way.
- **After**: the owner can, on the phone itself, dial on SIM 1 or SIM 2, see the phone's call history, send an SMS and see
  what Artha sent, start an AI call with one of their agents, and see the connection, the current call and a live activity
  list.
- **How we will know it works**:
  1. Opening the app shows a dark header ("Artha SIM", "SIM calls · SMS · AI voice", an Online/Offline pill) and five
     bottom tabs; the Phone tab is first.
  2. On the Phone tab, typing a number, choosing SIM 2 and pressing Call places the call on SIM 2.
  3. On the AI call tab of a paired phone, choosing the agent "Artha – દુકાન અને ધંધા", typing a number and pressing
     "Start AI call" creates a row in the dashboard's AI Calling > Calls list, with this phone's line, within 5 seconds.
  4. On the SMS tab, an SMS sent from the phone and one sent from the dashboard both appear in the SMS list with status.
  5. The Connection tab shows "Connected to <host>", the current call, and new lines in "Live activity" when the
     dashboard sends a command.

## 2. In scope / Out of scope

**In scope**
- New look for the whole app: dark header, white rounded cards, green main buttons, chip selectors, bottom bar with five
  tabs, in English, Gujarati and Hindi.
- Phone tab, Calls tab, SMS tab, AI call tab, Connection tab as in section 3.
- Two new phone-to-server messages and two server-to-phone messages for the AI call tab (section 4).
- A local list of SMS that Artha sent from this phone, and an in-memory "Live activity" list.

**Out of scope** (do not build)
- The other app's name, its web address and its icon. The app stays "Artha SIM" with its own icon and Artha's server.
- **Reading the SMS inbox.** The manifest leaves out READ_SMS on purpose: bank codes must never reach the app or server.
  The SMS tab shows only what Artha sent. (Owner question 2.)
- **An "AI Voice API key" field.** The phone is already trusted through pairing; a second key on the phone would be one
  more secret to leak (security rule 1 of the DialBridge spec).
- **"Auto-detect PC on same Wi-Fi".** The live server is on the internet (Render); finding a test PC on the Wi-Fi helps only
  testing and needs the server open on the local network, which is off by default.
- A language switch per AI call: the AI already switches between Gujarati and Hindi by itself; the agent's language is
  shown.
- Sending the call history to the server, and logging in with an Artha API key: plan 022.
- Any change to the dashboard.

## 3. Tasks

### Task 1: look and building blocks
- **Files**: `sim-phone-android/app/src/main/java/com/openwa/artha/sim/Ui.kt`; new drawables in
  `app/src/main/res/drawable/`: `ic_tab_phone.xml`, `ic_tab_calls.xml`, `ic_tab_sms.xml`, `ic_tab_ai.xml`,
  `ic_tab_link.xml`, `ic_backspace.xml` (24 dp vector paths, Material Symbols outlines, Apache 2.0).
- **Change**: keep building views in code (no Compose, no XML layouts, no new library). Add to `Ui.kt`:
  - colours: `NAVY = 0xFF0F172A`, `GREEN = 0xFF059669`, `PAGE = 0xFFF8FAFC`, `LINE = 0xFFE2E8F0`, `MUTED = 0xFF64748B`,
    `AMBER_BG = 0xFFFEF9C3`, `AMBER_TEXT = 0xFF92400E`, `PILL = 0xFFEDE9FE`.
  - `rounded(color, radiusDp, strokeColor?)`: a `GradientDrawable`.
  - `LinearLayout.card(build)`: white, radius 16 dp, 1 dp `LINE` border, padding 16 dp, 12 dp below.
  - `LinearLayout.chips(labels, selected, onPick)`: one row; chosen chip `NAVY` with white text, the others white with a
    `NAVY` border and `NAVY` text (clearer than the reference's grey on navy). Height 48 dp.
  - `Button.primary()` (GREEN, radius 28 dp, 56 dp high, white 18 sp bold), `Button.dark()` (NAVY, same shape),
    `Button.flat()` (no background, NAVY text, all caps off).
  - `Context.field(hint, type)`: rounded white input, 1 dp border, radius 16 dp, hint text instead of a label above;
    `contentDescription` = hint so TalkBack reads it.
  - `keypad` becomes 4 rows of 3 rounded white keys (radius 24 dp, 72 dp high, 28 sp).
- **Pattern to copy**: `Ui.kt` as it is.
- **Done-check**: `./gradlew :app:assembleDebug` passes.

### Task 2: the frame with header and bottom bar
- **Files**: `MainActivity.kt` (rewrite), new `Tab.kt`.
- **Change**:
  - `enum class Tab(val label: Int, val icon: Int) { PHONE, CALLS, SMS, AI, LINK }`.
  - `MainActivity` builds: header (NAVY, app icon 40 dp, title "Artha SIM" 20 sp white bold, subtitle
    `R.string.subtitle` 13 sp `#CBD5E1`, right side pill: green dot + "Online", grey dot + "Offline", or amber
    "Not paired"); then a `ScrollView` for the chosen tab's content; then the bottom bar (white, top border, five equal
    items: icon + label; the chosen one has a `PILL` rounded background behind its icon and a green label).
  - Window insets as `screen()` does today (system bars, keyboard, cutout); the bottom bar sits above the navigation bar.
  - Chosen tab kept in `savedInstanceState` ("tab"). Start tab: PHONE when paired; LINK when not paired.
  - Redraw rule stays: the content is rebuilt only when its state string changes (`shown`), so typing is not lost. Each
    tab gives its own state string. Keep `Link.watchers` add/remove in onResume/onPause, `LinkService.start`,
    `HelperStart.again()`, `Link.sayHello()` as today.
  - Intent extras: `tab` (Tab name) and `number`; `onNewIntent` handles them; the pairing deep link
    (`artha-sim://pair`) opens LINK with the form filled, as `fillFrom` does now.
- **Pattern to copy**: current `MainActivity.show()` / `shown` logic.
- **Done-check**: on the emulator all five tabs open, the pill changes when the server is stopped and started.

### Task 3: Phone tab
- **Files**: new `PhoneTab.kt`; `DialActivity.kt`.
- **Change**:
  - Amber card at the top when `!Access.canControlCalls(ctx)`: title `R.string.make_phone_app`, text
    `R.string.make_phone_app_why`, button "Allow" → the existing `askPhoneApp()` (move it to a shared place, e.g. a
    method of MainActivity used by both tabs).
  - Number field (`InputType.TYPE_CLASS_PHONE`, 30 sp) with the backspace icon inside on the right (tap: delete one,
    long press: clear).
  - SIM chips from `Sims` (labels "SIM 1", "SIM 2" plus the carrier name if `Sims` has it); hidden with one SIM. Chosen SIM
    remembered in the app's prefs (`phone_sim`).
  - Keypad.
  - Row: "Call" (`primary`, weight 1.4) and "AI call" (`dark`, weight 1). Call → `Calls.place(number, handleOfChosenSim)`
    with the same checks as `DialActivity.call()` today (empty number: nothing; no phone-app role: toast
    `R.string.allow_first`). AI call → switch to AI tab with the number filled.
  - `DialActivity` keeps its manifest entry (Android needs a DIAL handler to grant the phone-app role) but only starts
    `MainActivity` with `tab=PHONE` and the `tel:` number, then `finish()`.
- **Pattern to copy**: `DialActivity.call()`, `Sims.kt`.
- **Done-check**: an emulated call (`adb emu gsm`) goes out on the chosen SIM; a `tel:` link opens the Phone tab filled.

### Task 4: Calls tab (phone's call history)
- **Files**: new `CallsTab.kt`, new `CallHistory.kt`, `AndroidManifest.xml`.
- **Change** (owner answer 1: the phone's whole history):
  - Manifest: `android.permission.READ_CALL_LOG`, with a comment (plan 022 sends it to the business's own Artha).
  - Without the permission: a card with `R.string.calls_why` and button "Allow" (`requestPermissions`).
  - `CallHistory.read(context, filter, limit = 200)`: query `CallLog.Calls.CONTENT_URI`, columns NUMBER, CACHED_NAME,
    TYPE, DATE, DURATION, PHONE_ACCOUNT_ID; sort DATE DESC; `LIMIT` via `Bundle` query args on API 30+.
    Filter chips: All, Incoming (TYPE 1), Outgoing (2), Missed (3, plus 5 rejected). Run off the main thread
    (`thread {}` then `runOnUiThread`).
  - Row: name or number, a small arrow/miss mark and colour by type, "SIM 1/2" when two SIMs, relative time
    (`DateUtils.getRelativeTimeSpanString`), duration `m:ss`. Tap → Phone tab with that number.
  - "Refresh" flat button at the top right.
- **Pattern to copy**: permission handling in `MainActivity.ask()`.
- **Done-check**: with three emulated calls (in, out, missed) the filters show 3/1/1/1.

### Task 5: SMS tab
- **Files**: new `SmsTab.kt`, new `SentSms.kt`, `Sms.kt`.
- **Change**:
  - Send card: number field, SIM chips (shared choice with Task 3), message box (min 4 lines, max 1,000 characters),
    counter under it: "`N` chars · `M` SMS" where `M = SmsManager.divideMessage(text).size` (1 for empty), and "Send"
    (`primary`). Needs `Access.canSendSms`; otherwise the Allow card as in the current steps.
  - `Sms.kt`: add `sendOwn(context, number, text, slot)` that uses the same multipart send and sent/delivered intents as
    the server-commanded path, but with an id `own-<uuid>`; status updates go to `SentSms` instead of (as well as, for
    server ids) the server outbox.
  - `SentSms`: the last 200 items `{id, number, text (first 300 chars), slot, at, status: sending|sent|delivered|failed,
    fromDashboard: Boolean}` as JSON in app-private prefs `sent_sms` (`allowBackup=false` already). Both dashboard-sent
    and phone-sent SMS are added.
  - List under the form, newest first, filter chips All / Sent / Failed; each row: number, two lines of text, time,
    status coloured (failed red), "from dashboard" tag.
  - A note in muted text: `R.string.sms_inbox_not_read` ("Messages you receive are not read by Artha SIM.").
- **Pattern to copy**: `Sms.kt` sending, `Outbox.kt` JSON storage.
- **Done-check**: an SMS from the tab to the emulator's own number shows "sent"; one from the dashboard shows with the tag.

### Task 6: AI call tab, phone side
- **Files**: new `AiTab.kt`, `Link.kt`.
- **Change**:
  - `Link`: `data class Agent(val id: String, val name: String, val language: String)`; `@Volatile var agents:
    List<Agent>`, filled from the server's `agents` message (Task 7) and cleared on unpair; `fun startAiCall(agentId,
    number, name, done: (String?) -> Unit)` sends `aiCall` with a new `requestId` (UUID) and calls `done` on the
    matching `aiCallReply` (null = queued, else the error text), or with `R.string.ai_no_reply` after 15 s.
  - Not paired or offline: a card "Pair this phone first" / "Not connected" with a button to the Connection tab.
  - No agent uses this phone: card `R.string.ai_no_agents` ("No AI agent uses this phone yet. On the dashboard: AI
    Calling > Agent > Line: this phone.").
  - Otherwise: agent chips (horizontal scroll when more than 3), under them muted "Language: <language>"; number field
    (filled from the Phone tab), name field (optional, max 120), "Opening line" (optional, max 300, hint = the
    agent's own greeting, sent by the server in `agents`), "Instructions for this call" (optional, max 1,000, 4 lines);
    "Start AI call" (`primary`); under it flat
    "Call myself instead" → `Calls.place` on the SIM of the agent if known, else the chosen SIM.
  - After pressing: button disabled, then a line "Queued. The call starts within a few seconds." or the error in red.
- **Pattern to copy**: `Link.pair` callback style.
- **Done-check**: Task 9's hand check 3.

### Task 7: AI call, server side
- **Files**: `src/modules/sim-phone/device-protocol.ts`, `src/modules/sim-phone/sim-phone.service.ts`,
  `src/modules/sim-phone/device-protocol.spec.ts`, `src/modules/sim-phone/sim-phone.service.spec.ts`.
- **Change**:
  - Protocol, phone to server: `aiCall { type:'aiCall', requestId: eventId, agentId: z.uuid(), number:
    z.string().min(3).max(20).regex(/^\+?[0-9 ()-]+$/), name: z.string().max(120).optional(), greeting:
    z.string().max(300).optional(), briefing: z.string().max(1000).optional() }`, added to the existing union.
  - Protocol, server to phone: `{ type:'agents'; agents: { id: string; name: string; language: string; greeting: string
    }[] }` and
    `{ type:'aiCallReply'; requestId: string; ok: boolean; callId?: string; error?: string }`.
  - `SimPhoneService.onHello`: after the current work, send `agents` with the agents where `businessId = phone.businessId`
    and `simPhoneId = phone.id` (use `aiCalling.listAgents(businessId)` and filter). Also send it again when an agent is
    saved: in `AiCallingService` agent save/update, call `this.sim?.agentsChanged?.(businessId)` (optional method on
    `SimLine` in `telephony-types.ts`), which resends to every online phone of that business.
  - `SimPhoneService` handles `aiCall`:
    1. Agent must be in the phone's business and bound to this phone, else reply `ok:false, error:'This agent does not
       use this phone'`.
    2. At most 20 `aiCall` requests per phone per hour (in-memory `Map<phoneId, number[]>`), else
       `'Too many AI calls from this phone. Try again later.'`.
    3. `await this.aiCalling.queueCall(phone.businessId, { phone: number, name, agentId, greeting, briefing })` (empty
       strings become null). `queueCall` already stores both on the call; the runner already uses them
       (`call.greeting || agent.greeting` with the AI notice added by `withNotice`, and `briefing` in `systemPrompt`).
       Check in `call-brain.ts` `systemPrompt` that the briefing comes after the agent's own rules and is introduced as
       notes from the business; if not, change only that wording so the agent's rules (for example "never says a
       price") still win. The dialer then applies the
       allowed hours, the do-not-call list and the agent's limits exactly as for calls from the dashboard.
    4. Reply `ok:true, callId`; on a thrown `HttpException` reply its message; on anything else log it and reply
       `'Could not start the call'`.
- **Pattern to copy**: `onCall` / `onSms` in `sim-phone.service.ts`, existing protocol specs.
- **Done-check**: `npx jest src/modules/sim-phone` passes; types and lint clean.

### Task 8: Connection tab
- **Files**: new `LinkTab.kt`, new `BridgeLog.kt`; small calls in `Link.kt`, `Calls.kt`, `Sms.kt`, `HelperStart.kt`.
- **Change**:
  - Not paired: the current pairing form (scan QR, server, code, phone name, Pair), restyled; the "removed" warning.
  - Paired: status card (green "Connected to <host>" or amber "Connecting to <host>…", plus "AI voice ready" /
    "AI voice not ready" from `Link.voiceReady`); "Current call" card ("Idle — ready to call", or number, direction and a
    running m:ss from `Calls.live`); the permission steps of today (`steps()`), restyled; flat "Sync now" →
    `Link.sayHello()` and resend the outbox; "Unpair" with the confirm dialog.
  - `BridgeLog`: in memory only, last 50 lines `"HH:mm:ss  text"`; `add()` from: connected, disconnected, paired,
    call command received, call state change (number masked to the last 4 digits), SMS sent/failed, AI call queued or
    refused, call sound helper ready/stopped. Card "Live activity" (monospace, NAVY background, `#E2E8F0` text) with a
    "Clear" flat button; "No activity yet." when empty. The card refreshes through `Link.watchers`.
- **Pattern to copy**: current `showPairing()` / `showPaired()`.
- **Done-check**: a call from the dashboard adds lines while the tab is open.

### Task 9: texts, tests, build, hand check
- **Files**: `res/values/strings.xml`, `res/values-gu/strings.xml`, `res/values-hi/strings.xml`; unit tests in
  `app/src/test/java/com/openwa/artha/sim/`: `SentSmsTest.kt`, `BridgeLogTest.kt`, `SmsCountTest.kt` (if the counter is a
  pure function); README table of files.
- **Change**: every new text in all three languages; remove strings no longer used (lint `UnusedResources`).
- **Done-check**:
  1. `./gradlew :app:testDebugUnitTest :app:lintDebug :app:assembleDebug :app:assembleRelease` passes, lint 0 errors.
  2. Server: `npx jest src/modules/sim-phone src/modules/ai-calling --maxWorkers=4`, typecheck, lint.
  3. Hand check on the emulator in English and Gujarati: a screenshot of each tab; the five checks of section 1.
  4. Copy the APK to `dashboard/dist/assets/artha-sim.apk` and restart the test server.

## 4. Data model and API changes

- **Entities and migrations**: none.
- **HTTP API**: none; `openapi.json` does not change.
- **Phone WebSocket** (`/api/sim-phone/device`): `aiCall` (phone to server), `agents` and `aiCallReply` (server to
  phone), as in Task 7. An older app ignores the new server messages (check that `Link` skips unknown types); a server
  without this plan rejects `aiCall` as an invalid message, which the app shows as "no reply" after 15 s.

## 5. Security

- **Who may start an AI call from the phone**: only a paired phone, through its device token; only with an agent of its
  own business that is bound to this phone. Another business's agent id is refused with the same text as an unbound one.
- **Abuse**: a stolen phone could start AI calls. Limits: 20 requests per phone per hour, and all dialer rules (allowed
  hours, do-not-call list, agent limits). Unpairing the phone on the dashboard stops it at once.
- **Input**: number 3-20 characters of digits, spaces, `+()-`; name at most 120; agent id a UUID; unknown fields dropped
  by zod.
- **Secrets**: none new. No API key on the phone.
- **Personal data**: the call history is read on the phone (sending it to Artha is plan 022); the sent-SMS list stays in app-private
  storage without backup, 200 items at most; the live activity list is in memory only and masks numbers. Nothing new is
  logged on the server beyond what an AI call from the dashboard logs.

## 6. Scale

- `listAgents` per hello: one query per phone connection, small. `agentsChanged` loops over the business's online
  phones only. In-memory rate limit is per server instance (one instance today: audit v2 decision).
- Call history query limited to 200 rows.

## 7. Tests

- `device-protocol.spec.ts`: valid `aiCall`; bad number, missing agentId, too long name rejected.
- `sim-phone.service.spec.ts`: `agents` sent on hello with only this phone's agents; `aiCall` with an agent of another
  business refused; with an agent bound to another phone refused; the 21st request in an hour refused; `queueCall`
  called with `(businessId, {phone, name, agentId})` and reply `ok:true, callId`; `queueCall` throwing a
  BadRequestException gives its message back.
- Android: `SentSms` keeps 200 newest and survives save/load; `BridgeLog` keeps 50 and masks numbers; SMS count.
- By hand: section 3, Task 9.

## 8. Legal flag

YES: the app newly reads the phone's call history and an AI call can now be started from the phone, with free text. The AI call follows the same consent and do-not-call rules as from the dashboard. Add to the open lawyer
questions in `docs/legal/`: the call-history permission and Google Play's call-log policy (allowed for the default phone
app; the APK is not on Play today).

## 9. Risks and open questions

- **Owner answers of 2026-12-30**: (1) the Calls tab shows the phone's whole history, and it must show in Artha too;
  the app must log in with an Artha API key and a key may give limited features (both in plan 022). (2) SMS tab without
  the inbox. (3) Free text per AI call: yes (opening line and instructions).
- **Risk of free text**: the owner can tell the AI something the agent's script forbids. Limited by the wording rule of
  Task 7 step 3 and the 1,000 character cap; the opening line always gets the AI notice.
- **Risk**: vivo's battery manager may still stop the app in the background; unchanged from today (battery step stays).
- **Risk**: hand-built views in code take more lines than a UI library; accepted to keep the APK small and add no
  dependency.
- **Not tried**: the look on the owner's vivo screen size (1080×2400); check it at the first install.
