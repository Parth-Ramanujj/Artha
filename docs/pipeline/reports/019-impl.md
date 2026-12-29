# Implementation report 019: recorded voice and AI on calls from the own SIM

| | |
|---|---|
| Plan | `docs/pipeline/SIM-PHONE-ROADMAP.md`, "Plan 019, main points". No separate plan file: the owner asked Claude to build it |
| Branch | `feature/015-sim-phone` (worktree `D:\testing\Artha-015-sim-phone`), together with 015, 016, 017 |
| Base commit | `f6d92210` |
| Last commit | None. Everything is uncommitted: the owner has not asked for a commit |
| Written by | Claude, 2026-12-29 and 2026-12-30 |

## 1. What it does

In AI Calling, "Agent settings" has a new part, "How the calls are made":

- **Calls go out from**: the phone company, or a paired phone and one of its SIMs.
- **Who speaks**: the AI agent, or a voice the user uploads or records there (1 second to 3 minutes).

Everything AI Calling already had then works from the SIM: one number or a list from Excel or leads, the
consent tick, the do-not-call list, 09:00 to 21:00, retries, transcript, summary, result.

New for tracking: seconds of the recorded voice that were played (`heardSeconds`), what the person said meanwhile,
and a mark in the SIM Phone history on calls Artha made.

Limits built in: one call at a time per phone, 20 s between calls, 100 automatic calls per phone in 24 h
(`SIM_CALLS_PER_DAY`). A call stops at once when the person says not to call, and the number goes on the do-not-call
list. **These numbers are Claude's defaults; the owner has not confirmed them.**

## 2. How the sound gets into the call

```
Artha server <--websocket--> Artha SIM app <--127.0.0.1:47123--> helper (USB debugging user) <--> SIM call
```

Details: `docs/sim-phone-protocol.md`, "Artha talks on a call". The helper is in the app's APK and is started with
`sim-phone-android/start-call-sound.cmd`. It stops when the phone restarts or the app is updated.

## 3. Files

| Where | What |
|---|---|
| `src/modules/ai-calling/recorded-session.ts` (new) | A call that plays the recorded voice and writes down what the person says |
| `src/modules/ai-calling/`: service, controller, dto, dialer, call-runner, media-gateway, telephony, entities | The SIM as one more line; the recorded voice (`GET/PUT/DELETE /ai-calling/agents/:id/recording`) |
| `src/modules/sim-phone/`: service, device-protocol, sim-call entity | Dialling for AI Calling, limits, `canCarrySound`, `automatic` |
| `src/database/migrations/1794510000000-AddSimCalling.ts` (new) | Seven columns on three tables |
| `sim-phone-android/`: `CallSound.java`, `CallVoice.kt` (new), `Calls.kt`, `Link.kt`, `InCallActivity.kt`, `start-call-sound.cmd` | The helper, the app's end of the sound |
| `dashboard/src/components/ai-calling/RecordedVoice.tsx` (new), `AgentTab`, `BatchesTab`, `CallsTab`, `CallDrawer`, `pages/AiCalling`, `components/sim-phone/` | The page |

## 4. What was tried, and the result

On the owner's phone (vivo V2437, Android 16), 2026-12-29:

| Tried | Result |
|---|---|
| Real AI call from SIM 1 to the owner's test number, 22 s, **with the test scripts that came before this code** | Worked. The AI greeted, answered twice in under 1 s, understood "Ahmedabad", ended the call itself. The other side's sound was clear; its recording was deleted after the check |
| The app's own path (server, app, helper) **without a call**: recorded voice of 9 s | Played to the end, `heardSeconds` 9, call closed by itself |
| The same path, AI, nobody answering | Greeted, asked twice whether it could be heard, said goodbye |
| The dashboard notices the helper | Within 20 s |

On the PC, with a real browser: choose from the phone's two SIMs, upload a sound file, listen, record with a
(simulated) microphone, remove, start screen of a list shows who speaks and from where. No page errors.

Found and fixed on the phone: Android refuses a local socket between the app and the helper in both directions, so they
talk over a port of the phone itself, and the helper checks which app is on the other end.

## 5. Not tried

- **A real call placed by this code.** Each half was tried: the call with the scripts, the app's path without a call. A list
  of several numbers from the SIM ran only in the server's tests, against a fake phone.
- A recorded voice in a real call, and whether switching off the phone's microphone also silences Artha. Until then the
  other side also hears the room the phone lies in.
- Whether the helper goes on after the USB cable is taken out.
- Other phone models, Jio (SIM 2), Bluetooth.
- A real PostgreSQL server. The migrations and the changed entities ran on PGlite, a PostgreSQL engine with one session.
- The Gujarati and Hindi texts were not read by a native speaker; the other languages show this part in English, as
  the rest of AI Calling does.

## 6. Commands run

On 2026-12-30, after the last change to the code they cover, except where noted.

```
$ npx jest --shard=1/2 --maxWorkers=2 --silent --coverage=false      (both halves at once, 8 min)
Test Suites: 2 failed, 1 skipped, 260 passed, 262 of 263 total
Tests:       2 failed, 9 skipped, 3836 passed, 3847 total
$ npx jest --shard=2/2 --maxWorkers=2 --silent --coverage=false
Test Suites: 1 skipped, 262 passed, 262 of 263 total
Tests:       1 skipped, 3209 passed, 3210 total
```

The two failures were caused by this work and are fixed; both files and the calling tests pass again (18 of 18). The full
run was not repeated after that, since only test files changed:

- `add-sim-phone.spec.ts` used today's entity with the older migration only.
- `global-route-fence-coverage.spec.ts` lists every route a key limited to some WhatsApp sessions can reach. The three new
  recording routes were not on it. They are limited to the business of the key, like the other agent routes; a new test
  proves that another business gets "not found". They are now on the list with that reason.

```
$ npx jest <those files and sim-calling.flow.spec.ts>        18 passed
$ eslint on the changed server files                          0 errors, 6 warnings
$ tsc --noEmit -p tsconfig.json --declaration false           exit 0
$ dashboard: unit 475 passed; components 25 passed; typecheck 0 errors; lint 0 errors, 18 warnings
$ app: 10 unit tests passed; lint 0 errors, 6 warnings; test and unsigned release APK built (the helper survives shrinking)
$ scripts/pg-uuid-smoke.js on PGlite: 109 migrations applied. It also names wallet_settings, workforce_hires and
  workforce_usage, tables this work does not touch
```

## 7. Before it is used for real lists

- TRAI's note of 18 September 2026: calls started by software, recorded voices and artificial voices must be declared to
  the telecom company beforehand; undeclared ones count as spam and the number can be barred. Ask Airtel or Jio first,
  use a separate SIM, call only people who agreed. A lawyer should look at it.
- The AI says at the start that it is an AI. A recorded voice says only what was recorded, while the person's answers are
  still written down: the recording should say who calls and that answers are noted.
- USB debugging stays on for this. It is for the owner's own phone, not for customers.

## 8. Added on 2026-12-30: what came of every call, on the SIM Phone page

Asked for by the owner: all SIM calls tracked in one place, with what was said, the positive replies, a summary and leads.

**What it does (SIM Phone > Calls)**

- Numbers for today, 7 days, 30 days or all time: calls, answered, positive replies, leads, talk time. A click on a number
  lists its calls.
- Every call shows what came of it (interested, wants a call back, not interested, wrong number, do not call), the summary
  and whether it became a lead. "See the conversation" opens the same panel as AI Calling, for people who may open that page.
- **Calls Artha talked on** (AI or recording): all of it is written by the AI, as AI Calling already did.
- **Calls a person talked on**: Artha does not hear them. "Write what was said" takes the reply and a note.
- The AI's result can be changed the same way; what a person wrote wins.
- **Positive reply = lead** (interested, or wants a call back), for SIM calls only. Elsewhere a call still becomes a lead only
  when it meets the agent's own rule. "Do not call" puts the number on the do-not-call list.
- Deleting an AI call, or its age limit, now also takes the number, name and note out of the SIM history of that call.

**How**: `sim_calls` got `reply`, `note` and `leadId` (in the not yet released migration `1794510000000-AddSimCalling`).
The AI's part is not copied: the list and the numbers join `ai_calls` on the SIM call's id. New routes:
`GET /sim-phone/report`, `PATCH /sim-phone/calls/:id`; `GET /sim-phone/calls` takes `only=positive|lead` and `days=1|7|30`.
A database that already ran this migration needs its row removed from `migrations` once, so that it runs again.

**How well the AI judges** (real Groq model, made-up Gujarati conversations):

- With a script that fits the conversation: 3 of 3 right (interested, call back, not interested), and two leads made.
- With a script about something else (the default one is about insurance) it called a clearly interested person "not
  interested". A rule in the prompt did not fix that reliably, so it was taken out again. **The script must describe what is
  really offered.**
- For a recorded voice the agent's script is no longer used to judge, since the recording does not follow it: "I need it for
  my shop" was recognised 2 of 3 times instead of 0 of 3. Not perfect, which is why a person can change the result.

**Checks**: a real browser (Gujarati, desktop and phone width): numbers, filters, conversation, a note that became a lead,
"today", the Leads page; no page errors. PostgreSQL engine (PGlite, clock set to UTC like the live server): list, numbers,
note, correction and erase right. With the server's clock on Indian time and the database on UTC, "today" and erase were
wrong there: the same holds for the existing date filters. Test results: full server run 7054 passed, 0 failed,
10 skipped; dashboard 475 unit and 29 component tests passed; types and lint 0 errors on both.

**Not tried**: a real call with these screens. The summary is in English, as in AI Calling.

## 9. Added on 2026-12-30: no cable after a restart

Asked for by the owner: connecting the phone by USB again and again is no good. After one setup with the cable
(`sim-phone-android/setup-no-cable.cmd`) the app starts the call sound helper by itself, through Android's wireless debugging on
the phone itself. How it works, what it gives away and how to undo it: `sim-phone-android/README.md`, "Without the cable".

New: `Adb.kt` (the part of Android's debugging protocol that runs one command; no new library), `HelperStart.kt` (when and
how), the two `.cmd` files, one line on the app's screen, and the text of the dashboard for a phone without the helper.
The code is in every build of the app but does nothing without a permission that only a computer can give.

**Tried on an Android 14 emulator** made to ask for permission like a sold phone (it was changed in memory for that):

| What | Result |
|---|---|
| Setup from start to end, with a new key | Works |
| Restart of the phone, nobody touches it | Helper runs about 2 minutes later, the dashboard shows it |
| Update of the app | Helper stops, the app starts it again |
| A key nobody allowed | Refused by Android, wireless debugging off again |
| Clock 10 days on | Works with the setting of the setup; without it Android had forgotten the key |
| Permission lost, setup run again | Works |
| Shrunk build, as for release | Works |
| `undo-no-cable.cmd` | Permission, setting and helper gone |

Found and fixed there: the setup closed the port before the app had noted that it was let in; a question of Android answered late
would have left wireless debugging on.

Tests: app 14 passed, lint 0 errors; dashboard 475 unit tests and the 9 of the SIM Phone page passed.

**Not tried**: the owner's vivo (Android 16). It may treat wireless debugging or the permission in its own way. Also not: whether
the helper goes on when only the cable is taken out (on the emulator it outlived wireless debugging being switched off).
