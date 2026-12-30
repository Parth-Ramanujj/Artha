# Plan 027: AI voice set up with a pairing code on the phone itself

| | |
|---|---|
| Status | APPROVED 2026-12-31, then STOPPED at Task 1: a dependency is LGPL-3.0 (owner decides); see `reports/023-027-impl.md` |
| Branch | `feature/027-sim-voice-pair-on-phone` |
| Base | `feature/026-sim-voice-shizuku` once merged; until then `feature/015-sim-phone` at `991eab19` |
| Size | about 1 day of work (the limit for one plan; if the library check in Task 1 fails, stop and report) |
| Legal flag | NO (see section 8) |

> The implementer has not seen the planning conversation. Everything needed is in this file,
> `docs/pipeline/PROJECT.md`, `docs/pipeline/reports/019-impl.md` and the code. Leave no design choice open.

## 1. Goal and user outcome

- **Who**: a customer with Android 11+ who has neither a computer nor Shizuku.
- **Why now**: owner decision 2026-12-30: every way to start the AI voice helper stays available (computer, Shizuku
  from plan 026, and this one). Android 11+ can pair a debugging key with a 6-digit code shown in
  Settings → Developer options → Wireless debugging → "Pair device with pairing code". If Artha SIM pairs its own key
  (the one `HelperStart` already keeps in shared preferences `helper` / `key`), the existing wireless path
  (`HelperStart.overWifi`) works with no computer.
- **How we will know it works**:
  1. On an Android 11+ emulator with no computer setup and no Shizuku: tap "Set up AI voice on this phone", follow the
     steps, type the code into Artha SIM's notification; within 60 s the Connection tab shows "Artha can talk on calls".
  2. After a restart of the phone, the helper comes back by itself (the existing `overWifi` path), like after the
     computer setup.
  3. A wrong code shows "The code was wrong or expired. Try again." and changes nothing.

## 2. In scope / Out of scope

**In scope**
- ADB pairing (SPAKE2) through a library, a notification to type the code, one command after pairing that grants
  `WRITE_SECURE_SETTINGS` and starts the helper, texts.

**Out of scope** (do not build, even if it looks easy)
- Writing SPAKE2 or any crypto by hand.
- Replacing `Adb.kt` for normal commands (only if Task 1 shows it is required).
- Android 10 and older (no wireless debugging pairing there).

## 3. Tasks

### Task 1: pick and check the pairing library (stop if it fails)
- **Change**: use `libadb-android` by MuntashirAkon (github.com/MuntashirAkon/libadb-android), which implements ADB
  pairing (`AbsAdbConnectionManager.pair(host, port, pairingCode)`), with Conscrypt for TLS.
  TODO: confirm, before writing code (implementer):
  1. the Maven coordinates and newest version;
  2. the licence of the library AND of its SPAKE2 dependency. **Apache-2.0 or MIT: go on. GPL or AGPL: stop and
     report** (the app is not open source; the owner decides);
  3. that the pairing call can use a key pair we give it (our `Adb.newKey()`/`Adb.load` RSA key and a certificate
     made from it). If it can only use its own key, then also use its connection manager for the one command in Task 3,
     and save its key so `HelperStart.overWifi` uses the same key afterwards (change `HelperStart` to load that key).
  4. APK size growth (Conscrypt adds a native library): write the before/after sizes in the report.
- **Done-check**: the report states 1-4 with links.

### Task 2: notification to type the code
- **Files to touch** (new): `app/src/main/java/com/openwa/artha/sim/PairOnPhone.kt`; `AndroidManifest.xml` (a
  non-exported `BroadcastReceiver` for the reply).
- **Change**:
  - `object PairOnPhone { fun begin(context) }`: posts a notification on a new channel "AI voice setup" with a
    `RemoteInput` action "Enter pairing code" (the Settings pairing dialog closes if the person leaves Settings, so the
    code must be typed in the notification shade, not in the app). Starts NSD discovery of `_adb-tls-pairing._tcp`
    on the phone's own address (copy `onOwnPort` from `HelperStart.kt`, with the service type changed) and keeps the
    newest port for 5 minutes.
  - Receiver: reads the 6 digits (reject anything that is not exactly 6 digits), runs Task 3 on a background thread,
    then replaces the notification with the result text.
- **Pattern to copy**: the existing notification code in `app/src/main/java/com/openwa/artha/sim/Notices.kt`.

### Task 3: pair, grant, start
- **Files to touch**: `PairOnPhone.kt`, `HelperStart.kt`.
- **Change**: on the code:
  1. pair the key (from `helper` / `key`, created with `Adb.newKey()` if missing — same as `HelperStart.keep`) with
     `127.0.0.1:<pairing port>` and the code;
  2. find the connect port with `onOwnPort` (`_adb-tls-connect._tcp`, already in `HelperStart`; make it `internal`);
  3. run one command with `Adb.run(port, key, cmd)`:
     `pm grant ${context.packageName} android.permission.WRITE_SECURE_SETTINGS; ` + `start(context)`;
  4. save `allowed = true` in the `helper` preferences (the flag `HelperStart.keep` reads), call `HelperStart.again()`.
  Errors: pairing refused → "The code was wrong or expired. Try again."; no port found in 60 s → "Turn on Wireless
  debugging and keep the pairing code on screen."; anything else → "Could not set up: <message>".
- **Done-check**: `./gradlew :app:assembleDebug :app:testDebugUnitTest` passes.

### Task 4: button and texts
- **Files to touch**: `LinkTab.kt`, the three `strings.xml`, 14 dashboard locales (`simPhone.pair.soundBody`).
- **Change**:
  - In the status card next to plan 026's Shizuku button, when `Build.VERSION.SDK_INT >= 30 && !HelperStart.isSetUp(screen)`:
    `action(getString(R.string.voice_pair_here), Kind.FLAT) { PairOnPhone.begin(screen); screen.show() }` and, under it,
    a note `voice_pair_steps`: "Settings → Developer options → Wireless debugging → Pair device with pairing code.
    Then type the code in Artha SIM's notification without leaving Settings."
  - `guide_sound_body` and the dashboard `soundBody` gain the third way: "3) Or pair on this phone: tap \"Set up AI
    voice on this phone\" and follow the steps."
  - en/gu/hi strings; 14 locales (English where untranslated).
- **Done-check**: app builds; dashboard typecheck, `SimPhone.test.tsx` and build pass.

### Task 5: tests
- **Files to touch**: `app/src/test/java/com/openwa/artha/sim/PairOnPhoneTest.kt` (new).
- **Change**: the code check (6 digits accepted; 5, 7, letters, spaces-only rejected; surrounding spaces trimmed) and
  the command string (contains `pm grant`, the package name, `WRITE_SECURE_SETTINGS` and `app_process`). Put both in
  pure functions so they run without Android.
- **Done-check**: `./gradlew :app:testDebugUnitTest` passes.

## 4. Data model and API changes

None on the server.

## 5. Security

- **Authorization**: Android itself only pairs a key when the person reads the code from Settings and types it.
- **What it gets**: the app's own key becomes a trusted debugging key for this phone. Anyone holding that key on the
  same Wi-Fi while wireless debugging is on could run commands as the debugging user. The key stays in the app's
  private storage (as today); `HelperStart` switches wireless debugging off again right after each start (keep that).
- **Input validation**: exactly 6 digits.
- **Secrets**: the pairing code is never logged or sent to the server.
- **Abuse cases**: the server cannot trigger pairing or commands; keep it that way.

## 6. Scale

None (one phone).

## 7. Tests

- Task 5. By hand on an Android 11+ emulator (Wireless debugging works there): the outcomes in section 1.

## 8. Legal flag

NO, unless Task 1 finds a GPL licence (then stop: that is a licensing decision for the owner).

## 9. Risks and open questions

- **Risk**: the library's API or licence does not fit (Task 1 stops the plan early, before wasted work).
- **Risk**: some makers hide or change the pairing screen (vivo not tried).
- **Open question**: none until Task 1 reports.
