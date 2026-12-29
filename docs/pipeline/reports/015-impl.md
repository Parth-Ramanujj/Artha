# Implementation report 015: SIM phone (server, dashboard page and Android app)

| | |
|---|---|
| Plan | `docs/pipeline/plans/015-sim-phone-server.md`; roadmap entries 016 and 017 |
| Branch | `feature/015-sim-phone` (worktree `D:\testing\Artha-015-sim-phone`) |
| Base commit | `f6d92210` (`origin/feat/deal-contact-link`; no newer commits there on 2026-12-29) |
| Last commit | None. Everything is uncommitted: the owner has not asked for a commit |
| Written by | Claude, 2026-12-29. The owner asked Claude to build all three parts, not Antigravity |

## 1. Tasks done and not done

| Task | Status | Note |
|---|---|---|
| 015 tasks 1 to 7 (tables, message format, websocket, rules, routes, fake phone test, erase one person) | DONE | |
| 016 Android app | DONE as a test build | No signing key yet, so there is no APK for customers |
| 017 Dashboard page | DONE | 14 languages. The texts outside English were not read by a native speaker |

## 2. Files changed

| Where | New / Changed | What |
|---|---|---|
| `src/modules/sim-phone/`, `src/database/migrations/1794500000000-AddSimPhone.ts`, `src/database/add-sim-phone.spec.ts` | New | Server module, three tables, tests |
| `src/app.module.ts`, `src/database/data-source.ts`, `src/config/swagger.config.ts`, `src/modules/auth/features.ts`, `src/modules/business/business-erasure.ts`, `src/modules/privacy/person-erasure.service.ts`, `openapi.json` | Changed | Registration, page access, erasure. `openapi.json` only gained the SIM phone routes |
| `dashboard/src/pages/SimPhone.tsx`, `dashboard/src/components/sim-phone/` | New | The page |
| `dashboard/src/App.tsx`, `components/navItems.ts`, `utils/features.ts`, `services/api.ts`, 14 locale files | Changed | Route, menu entry, access, API calls, texts |
| `sim-phone-android/` | New | The Android app |
| `docs/sim-phone-protocol.md` | New | The messages between phone and server |

## 3. Deviations from the plan, and why

- One branch for 015, 016 and 017, named `feature/015-sim-phone`, not `feature/015-sim-phone-server`.
- Customers reach the page through a new feature, `simPhone`. **Keys with no feature limit see the page as soon as this is deployed.**
- A wrong pairing code answers 403, not 401: this project keeps 401 for API keys.
- The pairing answer also carries a QR code, drawn by the server.
- An error from a button that did not work is shown on the live call and cleared when the call moves on.

## 4. Tests on a running phone

Android 14 emulator with a simulated SIM, against a local server with its own empty database.

| Tried | Result |
|---|---|
| Pair by link, allow every step, wrong code | Works; wrong code refused |
| Incoming call with the phone locked: shows on the page, answer, reject, missed | Works; history correct |
| Mute, hold, resume, loudspeaker, keypad, end, from the server | Works. The keypad tone itself was not heard, only accepted by Android |
| Switch to earpiece | Not possible on this emulator, which has only a loudspeaker. The app reports "not connected" |
| **Outgoing call started from the dashboard** | **Dials, but the simulated network drops every number that starts with `+`** (`ATD+91…` in the phone's radio log), so it never reached "talking". The same number without `+91`, dialled on the phone, connected. Needs a real SIM |
| SMS, short and long Gujarati | Marked sent by the simulated network. Delivery reports not seen |
| Internet lost during a call | The end of the call arrives once the internet is back, with the right length |
| Wi-Fi to mobile data and back | Reconnects in 1 to 2 s |
| Server restart, app killed by the system | Reconnects by itself in 1 to 3 s |
| Phone removed on the page | The app stops and says so |
| Call length against Android's own log | 15.7 s, stored as 16 |
| Page on a phone-sized screen | Answer button visible without scrolling, no sideways scroll |
| Release build (code shrinking on), signed with a throwaway key | Opens, no crash, not debuggable. Not paired: it refuses http and the test server has no https |

Fixed because of these tests: unreadable status bar, call notification covering the call screen, old button
errors staying in the history, live call hidden below the dialer on small screens, history lagging behind the call.

### On a real phone (vivo V2437, Android 16, two SIMs, 2026-12-29)

| Tried | Result |
|---|---|
| Install from a link, pair by QR | Works |
| "Make this the phone app" | Android refused it ("App was denied access"), as for any app from outside the Play Store. Allowed over USB debugging with `appops set … ACCESS_RESTRICTED_SETTINGS allow`. The way through the phone's own settings (⋮, "Allow restricted settings") was not tried on this phone |
| Outgoing call from the server, SIM 1, to a `+91` number | Works: dialled, answered, 12 s, ended by the other side. Android's log says 11.6 s |
| Update of the app over the old one | Keeps the pairing and permissions, back online within 5 s |

Found and fixed: the PC's clock was 17 s behind, so the talk time on the page was wrong. The server now counts it, and
`hello` carries the phone's clock (`at`) so that a phone with a wrong clock is corrected too.

**Sound.** The owner reported a problem with the sound of the first real call and did not say which. The phone's
log shows an HD call on the earpiece, not muted, full volume, the same path as calls from vivo's own app. No cause found.
An incoming call on SIM 2, answered by the owner on the phone, was recorded correctly (21 s).

### Joining two calls (first step of plan 019, 2026-12-29)

The call screen has "Add call" and "Join calls"; the second call goes out on the SIM that is already talking.
Emulator: two calls joined, muted and ended together, no crash. A joined call is not reported to the server as a
call of its own.

Real phone (vivo V2437, SIM 1 Airtel): the owner's test number and Airtel's 121 voice machine were joined about 2 s
after the button, stayed joined for 34 s with the phone's microphone off, until the test number hung up.

- Android ends both first calls at the join (`IMS_MERGED_SUCCESSFULLY`) and makes new ones for the joined call and each
  person. The server got 3 extra rows from that: fixed in `Calls.report` (`ofJoined`), **not yet seen on a new real join**.
- Known gap for plan 019: the history counts the first calls only up to the join (22 s here), and End from the page
  cannot reach a joined call.
- A call dialled by hand on a phone with two SIMs and no default SIM may go out on the other SIM: the first try went to
  121 from SIM 2, and was cut by the other side within a second. A call from the page fixes the SIM.

### AI in a real SIM call, first try (plan 019, 2026-12-29)

Since then built into the app and server, and a second call worked: `docs/pipeline/reports/019-impl.md`. This first
try used test scripts only. SIM 1 to the owner's test number, 28 s, ended with
End on the phone.

- The AI's voice was sent into the call: Android's sound log shows the helper's player on device 12, "Telephony Tx",
  not muted. Whether the other side heard it is not known yet.
- The other side's voice came out of the call (loud speech at about 12 to 15 s and 18 to 21 s).
- The AI did not answer. The test PC stood still for about 36 s from the end of the call, and maybe before. The same
  talk without a call, with line noise and a customer who talks over the AI, was understood in full. Cause not
  established: a slow PC, or unclear sound from the call. The next try saves the other side's sound to tell which.

## 5. Commands run, with real output

All on 2026-12-29, after the last change to the code they cover, except where noted.

```
$ npx jest --shard=1/2 --maxWorkers=2 --silent --coverage=false      (both halves at once, 5.5 min)
Test Suites: 1 skipped, 262 passed, 262 of 263 total
Tests:       9 skipped, 3837 passed, 3846 total
$ npx jest --shard=2/2 --maxWorkers=2 --silent --coverage=false
Test Suites: 1 skipped, 261 passed, 261 of 262 total
Tests:       1 skipped, 3201 passed, 3202 total

$ npx jest src/modules/sim-phone      (again, after the clock fix; the full run above is from before it)
Tests:       59 passed, 59 total

$ npx tsc --noEmit -p tsconfig.json --declaration false
exit 0
$ npm run format:check
All matched files use Prettier code style!
$ npm run lint
14 problems (7 errors, 7 warnings)

$ cd dashboard; npm run test:unit; npm run test:components; npm run typecheck; npm run lint
tests 474, pass 474, fail 0
Test Files 7 passed (7), Tests 22 passed (22)
typecheck exit 0
18 problems (0 errors, 18 warnings)

$ cd sim-phone-android; ./gradlew :app:testDebugUnitTest :app:lintDebug :app:assembleDebug :app:assembleRelease
9 unit tests, 0 failed; lint 0 errors, 7 warnings (one fixed since); both APKs built
```

- The 7 server lint errors are all in `src/core/plugins/sandbox/capability-router.spec.ts`, which this work does not touch.
- `nest build` and a plain `tsc` print TS2883 for `src/config/response-compression.ts` in this worktree. It goes away with
  `--declaration false`. The likely cause is `node_modules` being a link to the main checkout; not tried with a real install.

## 6. Open questions and known gaps

- Still to try on a real phone: sound on both sides, End from the page, incoming call, SMS delivery, Bluetooth, SIM 2, a
  night with the screen off, and Xiaomi/Oppo/Realme phones (they stop background apps).
- PostgreSQL: the migrations and entities ran on PGlite (a PostgreSQL engine with one session), not on a real server.
- Owner: a release signing key (steps in `sim-phone-android/README.md`), a place where customers download the APK, a
  verified Android developer account, and a lawyer's view on calls and SMS to leads.
- Hosting the APK on this server: only `/assets/…` works. `main.ts` answers every other browser link with the dashboard page.
- The do-not-call check does not read the sales agent's own do-not-contact list.
- Toll-free 1800 numbers cannot be dialled.
- Left out on purpose: incoming SMS, bulk SMS, call sound in the browser. AI on SIM calls and lists came with plan 019.
