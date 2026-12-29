# SIM phone roadmap (from the "DialBridge" spec)

Written 2026-12-29. Read this before any of plans 015 to 017. It says what we build, what we do
not build, and why.

**Status, 2026-12-30**: 015, 016, 017 and 019 are built together on branch `feature/015-sim-phone`, by Claude at
the owner's request. Not committed, not live. Results and gaps: `docs/pipeline/reports/015-impl.md` (calls and
SMS from the dashboard) and `docs/pipeline/reports/019-impl.md` (recorded voice and AI on SIM calls).

**Goal**: a business pairs its own Android phone with Artha and then makes calls and sends SMS from
the Artha dashboard with the phone's real SIM.

## Owner decisions (2026-12-29)

1. Build it **inside Artha**, not as a separate Windows product.
2. First version is **dialer and SMS**. The person talks on the phone or its headset.
3. Later the same day: a **recorded voice** or the **AI agent** talks on calls from the own SIM, to a
   list of numbers, all tracked (plan 019).

## What the research found

| Finding | Effect on the plan | Source |
|---|---|---|
| A normal Android app cannot read or add audio in a SIM call. Capturing needs `CAPTURE_AUDIO_OUTPUT`, for pre-installed apps only | No call audio in the browser by software. The spec's "audio bridges via WebRTC" cannot work | [Android docs](https://developer.android.com/media/platform/sharing-audio-input) |
| The original DialBridge says the same in its own help page: live SIM audio over the web is "Hardware needed". It used a 3.5 mm cable, or Phone Link plus a virtual audio cable | Not needed on phones that let the debugging user into call sound (plan 019) | `dist/assets/index-*.js` in the owner's zip |
| The original zip contains no Android app or its source | The Android app is written from scratch | same zip |
| Hold, mute and keypad tones need the app to be the phone's default dialer (`ROLE_DIALER` and an `InCallService`) | The app must have its own dial pad and in-call screen | [InCallService](https://developer.android.com/reference/android/telecom/InCallService) |
| In India, Play Protect started (as a pilot, 2024) to block sideloaded apps that declare `RECEIVE_SMS`, `READ_SMS`, notification access or accessibility. Whether it still runs was not confirmed | **Version 1 sends SMS only.** It declares none of those four. This also keeps bank OTPs off our server | [Google India](https://blog.google/intl/en-in/products/launching-enhanced-fraud-protection-pilot-in-india/) |
| Android 15 puts "restricted settings" on the dialer and SMS roles for sideloaded apps; the user must allow them by hand | The app needs a setup screen that explains this step | [Android Authority](https://androidauthority.com/android-15-restricted-settings-sideloading-3481098) |
| Google will require verified developers for all app installs, worldwide in 2027 | The owner must register as a verified Android developer before selling | [Google](https://support.google.com/android-developer-console/answer/16561738) |
| India's TCCCPR rules (February 2025) restrict telemarketing from ordinary 10-digit numbers; a sender's numbers can be cut off after repeated complaints | **No bulk SMS from the SIM.** Lists of calls from the SIM came with plan 019, at the owner's wish, with a daily limit per phone and the rules named there | [Bar & Bench](https://www.barandbench.com/law-firms/view-point/trais-crackdown-on-spam-calls-and-ai-driven-telemarketing) (law firm article; TRAI's own PDF did not load) |
| `vercel/pkg` was archived in January 2024 | Not needed now. If a Windows build is ever made, use `@yao-pkg/pkg` | [vercel/pkg](https://github.com/vercel/pkg) |

## The spec against what Artha has

| Spec part | In Artha today | What we do |
|---|---|---|
| Pairing, SIM calls, SMS, call log | Missing | **Plans 015, 016, 017** |
| WhatsApp by QR, inbox, AI replies | Exists | Nothing |
| AI voice (speech to text, LLM, speech) | Exists, works over Twilio, Plivo, Exotel and the browser microphone | Built (plan 019) |
| Leads and CRM | Exists as leads plus deals | Nothing |
| WhatsApp campaigns, AI call lists | Exists | Nothing |
| Bulk SMS, bulk keypad-tone calls | Missing | **Not built** (rule on 10-digit numbers above) |
| Meetings | Missing | Later, no plan yet |
| AI-made websites that collect leads | Missing | Later, no plan yet. Generated HTML must be shown in a sandboxed frame |
| Razorpay | Exists for the wallet | Nothing |
| Licence keys, machine binding, trial claims | Not needed: customers use a hosted server with expiring API keys | **Not built** |
| Windows `.exe`, installer, firewall rule, releases store | Not needed: the phone connects out to the server | **Not built** |
| Customer login, partners who resell | Exists | Nothing |
| White-label name, logo and colours | Missing | Later, no plan yet |

Of the 22 tables in the spec, plan 015 adds three.

## How it works

```
Dashboard (browser)  --HTTPS-->  Artha server  <--WSS (the phone connects out)--  Android app --> SIM
```

The phone opens one websocket to the server and keeps it open. No same Wi-Fi, no open port, no PC.
Only small JSON messages travel, and the sound of a call only when Artha talks on it. The messages are in
`docs/sim-phone-protocol.md` (written by plan 015).

## Plans, in order

| Plan | What | Depends on |
|---|---|---|
| **015** Server | Pairing, phone websocket, call and SMS routes, history, erasure, a fake phone for tests | nothing |
| **016** Android app | New native Kotlin app in `sim-phone-android/` | 015 merged (protocol fixed) |
| **017** Dashboard | "SIM phone" page: pair with QR, dial pad, live call, history, SMS; opens the feature to customers | 015 merged |
| 018 Missed calls | A missed SIM call starts the WhatsApp follow-up that `customer-care` already has | 016 |
| **019** Recorded voice and AI on SIM calls | See below | 016, 017 |
| later | Meetings; AI websites; white label. One plan each, only when a customer asks | nothing |

Numbers 010 and 011 are reserved by plan 009 (data orchestrator), 012 to 014 by the Seller Hub.

016 and 017 touch different folders and can run at the same time, each in its own worktree.

### Plan 016, main points (built; no separate plan was written)

- Native Kotlin, not the Expo app in `mobile/`: a default dialer needs an `InCallService`, a
  foreground service and its own in-call screen, and `mobile/android/` is generated and git-ignored.
- Permissions: `CALL_PHONE`, `SEND_SMS`, `READ_PHONE_STATE`, foreground service, notifications,
  camera for the QR code. **Never** `READ_SMS`, `RECEIVE_SMS`, `READ_CALL_LOG`, notification access
  or accessibility.
- The owner of the phone ticks which SIMs are shared. Calls on the other SIM are never sent.
- Emergency calls stay with the phone's own dialer (Android does this itself).
- The device token goes in the Android Keystore. Release-signed, not debuggable.
- Must be tested on a real phone with a real SIM. An emulator cannot prove it.

### Plan 019, main points (built; no separate plan was written)

The owner wants this (2026-12-29): calls go out from their own SIM number, either **a voice they
recorded is played** (like an IVR announcement) or **Artha's AI agent talks**, for a list of numbers,
one after another, and **every call is tracked**.

**How the sound gets into the call.** Android gives call sound to no ordinary app, but it does give it
to a program started over USB debugging. Asked on the owner's phone (vivo V2437, Android 16,
MediaTek 6878) on 2026-12-29: that user holds `CALL_AUDIO_INTERCEPTION`, and
`AudioManager.isPstnCallAudioInterceptable()` answers **true**. So a small helper (about 200 lines,
`app_process`) can put sound into the SIM call and hear the other side. No paid phone line, no PC sound
cable. Proved in a real call from SIM 1 on 2026-12-29: the AI greeted, understood two answers in Gujarati, and
ended the call itself.

```
Artha server (AI or recorded voice) <--WSS--> Artha SIM app <--port on the phone itself--> helper <--> SIM call
```

What was built:

1. Helper inside the app's APK. It answers only the Artha SIM app (checks the caller's uid).
2. The app starts to carry sound when a call is answered, over its own websocket to the server.
3. Server: "SIM" as one more phone line next to Twilio, Plivo and Exotel in `src/modules/ai-calling`.
   Lists from Excel or leads, the consent tick, DND and opt-out, calling hours, retries, transcript,
   summary and result are all there already and then work for the SIM too.
4. Server and dashboard: an agent can play "my recorded voice" instead of the AI talking. Tracked:
   answered or not, seconds of the voice that were played, what the person said.
5. Safety for the SIM: one call at a time, 20 s between calls, 100 automatic calls per phone in 24 h
   (`SIM_CALLS_PER_DAY`), stop at once when someone says not to call. These numbers are Claude's
   defaults, not confirmed by the owner.
6. The SIM Phone page shows for every call what came of it, a summary and the lead, with numbers per
   period (2026-12-30, section 8 of the 019 report).

Limits to tell the owner:

- The helper stops when the phone restarts. Since 2026-12-30 the app can start it again itself over Wi-Fi, after one
  setup with the cable (019 report, section 9; not tried on the owner's phone yet). USB debugging stays on.
  Fine for the owner's own phone; **not something to sell to customers as it is**.
- Works on this phone. Every other model must be asked first; many will say no.
- TRAI's note of 18 September 2026 counts calls started by software, recorded voices and artificial
  voices as "A2P calls". They must be declared to the telecom company beforehand with the numbers used;
  undeclared ones count as spam, and flagged numbers can be barred or disconnected. So: a separate SIM,
  not the owner's main number; only people who agreed; ask Airtel or Jio first. A lawyer's question too.

Fallback for a phone where the helper does not work: the AI joins as a third person in a conference
call over a paid phone line. Joining works on the real Airtel SIM (2026-12-29: about 2 s, held 34 s).
Android ends the first two calls at the join and makes new ones, so history and End need work there.

## What the owner needs to provide

1. An Android phone (Android 10 or newer) with a working SIM for testing plan 016.
2. Before selling: a verified Android developer account.
3. Before selling: a lawyer's view on calls and SMS from ordinary numbers (`/legal`).

## Not checked

- Only one phone was tried (vivo V2437). See the reports for what was and was not tried on it.
- TRAI's own text was not read, only a law firm's article about it.
- Whether India's Play Protect pilot is still active, and which phones it covers.
- That "DialBridge" is free to use as a name. Inside Artha the feature is called **SIM phone**.
- Artha is built on an MIT-licensed project (`LICENSE`). Selling is allowed; the notice must stay.
