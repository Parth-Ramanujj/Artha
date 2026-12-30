# Plan 026: AI voice helper started through Shizuku (no computer)

| | |
|---|---|
| Status | APPROVED by owner on 2026-12-31 ("do it all yourself"); built by Claude on `feature/015-sim-phone`, see `reports/023-027-impl.md` |
| Branch | `feature/026-sim-voice-shizuku` |
| Base | `feature/015-sim-phone` at `991eab19` (the reviewer diffs against this) |
| Size | about 6 hours of work |
| Legal flag | NO (see section 8) |

> The implementer has not seen the planning conversation. Everything needed is in this file,
> `docs/pipeline/PROJECT.md`, `docs/pipeline/reports/019-impl.md` (how the call sound helper works) and the code.
> Leave no design choice open.

## 1. Goal and user outcome

- **Who**: a customer who wants the AI agent or a recorded voice to talk on calls from their own SIM.
- **Why now**: the call sound helper (`CallSound`, started by `HelperStart.kt`) must run as Android's debugging user.
  Today the first start needs a computer and a USB cable once (`setup-no-cable.cmd`). Customers will not do that.
  Owner decision 2026-12-30: keep every way and let the customer use whichever suits them:
  1. once with a computer (exists, unchanged);
  2. **Shizuku** (this plan): the free Shizuku app from Google Play runs as the debugging user using Android 11+'s
     wireless debugging, without a computer;
  3. a pairing code typed on the phone itself (plan 027).
- **How we will know it works**:
  1. On an Android 11+ emulator or phone with Shizuku running and no computer setup done, after tapping "Use Shizuku"
     and allowing it in Shizuku's dialog, the Connection tab shows "Artha can talk on calls" within 40 seconds.
  2. Without Shizuku installed, the app behaves exactly as today.
  3. The computer way still works unchanged (`setup-no-cable.cmd`).
  4. The in-app guide and the dashboard guide list the ways.

## 2. In scope / Out of scope

**In scope**
- Shizuku API + provider dependency, an AIDL shell service, starting the helper through it, one button, guide texts
  in the app (en/gu/hi) and dashboard (14 locales).

**Out of scope** (do not build, even if it looks easy)
- Pairing code on the phone (plan 027).
- Starting Shizuku itself, or root support.
- Removing or changing the computer way.
- Granting `WRITE_SECURE_SETTINGS` through Shizuku (not needed: Shizuku starts the helper directly).

## 3. Tasks

### Task 1: dependency and manifest
- **Files to touch**: `sim-phone-android/app/build.gradle.kts`, `sim-phone-android/app/src/main/AndroidManifest.xml`.
- **Change**:
  - `implementation("dev.rikka.shizuku:api:<v>")` and `implementation("dev.rikka.shizuku:provider:<v>")`.
    TODO: confirm `<v>`, the newest 13.x on Maven Central (implementer, before coding). Both are Apache-2.0.
  - `buildFeatures { aidl = true }` in the `android {}` block.
  - In `<application>`:
    ```xml
    <provider
        android:name="rikka.shizuku.ShizukuProvider"
        android:authorities="${applicationId}.shizuku"
        android:multiprocess="false"
        android:enabled="true"
        android:exported="true"
        android:permission="android.permission.INTERACT_ACROSS_USERS_FULL" />
    ```
- **Pattern to copy**: Shizuku's own README ("Add dependency", "Add ShizukuProvider").
- **Done-check**: `./gradlew :app:assembleDebug` succeeds; release build still shrinks without errors
  (`./gradlew :app:assembleRelease` with or without keystore) — add ProGuard keep rules only if R8 complains.

### Task 2: shell service
- **Files to touch** (new): `app/src/main/aidl/com/openwa/artha/sim/IShell.aidl`,
  `app/src/main/java/com/openwa/artha/sim/ShellService.kt`, `app/src/main/java/com/openwa/artha/sim/Shizu.kt`.
- **Change**:
  - `IShell.aidl`: `interface IShell { String run(String command); void destroy() = 16777114; }` (the `destroy`
    transaction id is the one Shizuku's UserService requires).
  - `ShellService : IShell.Stub()` with a public no-arg constructor and one taking `Context`; `run` executes
    `ProcessBuilder("sh", "-c", command).redirectErrorStream(true).start()`, reads at most 4,000 characters, waits at
    most 15 s, returns the text; `destroy` calls `exitProcess(0)`.
  - `object Shizu`:
    - `fun ready(): Boolean` = `Shizuku.pingBinder() && !Shizuku.isPreV11() && Shizuku.checkSelfPermission() == PERMISSION_GRANTED`
      wrapped in try/catch (false on any error).
    - `fun installed(context): Boolean` = package `moe.shizuku.privileged.api` is installed (PackageManager query;
      add a `<queries><package android:name="moe.shizuku.privileged.api" /></queries>` to the manifest).
    - `fun ask(onResult: (Boolean) -> Unit)`: `Shizuku.addRequestPermissionResultListener` once, then
      `Shizuku.requestPermission(REQUEST)`.
    - `fun run(context, command: String): String?`: binds `Shizuku.bindUserService(UserServiceArgs(ComponentName(context.packageName, ShellService::class.java.name)).daemon(false).processNameSuffix("shell").version(1), conn)`,
      waits up to 10 s for the binder on a `LinkedBlockingQueue`, calls `run`, unbinds, returns the text; null on any
      failure. Must not be called on the main thread (same as `HelperStart.keep`).
- **Pattern to copy**: Shizuku's sample app `UserService` (github.com/RikkaApps/Shizuku-API, `demo/`).
- **Done-check**: builds.

### Task 3: start the helper through Shizuku
- **Files to touch**: `app/src/main/java/com/openwa/artha/sim/HelperStart.kt`.
- **Change**:
  - Make `start(context)` `internal` (it is the exact command line that starts `CallSound`).
  - In `keep(context, ready)`, right after `if (wasReady && !ready) again(); wasReady = ready`, before the existing
    `if (ready || !isSetUp(...) ...) return` line:
    ```kotlin
    if (!ready && Shizu.ready() && busy.compareAndSet(false, true)) {
        try { Shizu.run(context, start(context))?.let { Log.i(TAG, "Started by Shizuku: ${it.trim().takeLast(200)}") } }
        finally { busy.set(false) }
        return
    }
    ```
    Respect the same `notBefore`/`triesLeft` back-off the wireless path uses so a broken Shizuku is not asked every
    20 s: after a null result set `notBefore = SystemClock.elapsedRealtime() + AGAIN_MS`.
  - `isSetUp(context)` becomes `(Build.VERSION.SDK_INT >= 30 && Access.has(context, WRITE_SECURE_SETTINGS)) || Shizu.ready()`.
- **Done-check**: `./gradlew :app:assembleDebug :app:testDebugUnitTest` passes.

### Task 4: button and texts
- **Files to touch**: `app/src/main/java/com/openwa/artha/sim/LinkTab.kt` (status card, line ~137),
  `res/values/strings.xml`, `res/values-gu/strings.xml`, `res/values-hi/strings.xml`, all 14
  `dashboard/src/i18n/locales/*.json` (`simPhone.pair.soundBody`).
- **Change**:
  - In the status card, when `!Link.voiceReady && !HelperStart.isSetUp(screen) && Shizu.installed(screen)`: an
    `action(getString(R.string.voice_use_shizuku), Kind.FLAT) { Shizu.ask { ok -> if (ok) HelperStart.again(); screen.show() } }`.
  - Add `${Shizu.ready()}` to `linkState()` so the tab redraws after the answer.
  - New strings: `voice_use_shizuku` = "Use Shizuku for AI voice".
  - `guide_sound_body` (en) becomes: "For AI to talk on this phone's calls, a small helper must run. Pick one way:
    1) Install the free Shizuku app from Google Play, start it with Wireless debugging, then tap \"Use Shizuku for
    AI voice\" on the Connection tab. 2) Or connect the phone to a computer by USB once and run setup-no-cable. The
    status card shows \"Artha can talk on calls\" when it is ready. With Shizuku, start Shizuku again after the phone
    restarts." Translate for gu and hi (owner reads Gujarati; keep words simple).
  - Dashboard `simPhone.pair.soundBody`: the same two ways in one short paragraph, 14 locales (English where the
    locale has no translator, as other keys).
- **Pattern to copy**: the `guide_*` strings and the `action(...)` buttons already in `LinkTab.kt`.
- **Done-check**: app builds; in `dashboard/`: `npm run typecheck`, `npx vitest run src/pages/SimPhone.test.tsx`,
  `npm run build`.

### Task 5: unit test
- **Files to touch**: `app/src/test/java/com/openwa/artha/sim/` (new `HelperStartTest.kt` or extend an existing test).
- **Change**: the `start(context)` command string contains `app_process` and `CallSound`'s class name (use a fake
  `sourceDir`). Shizuku itself cannot run in unit tests; the rest is checked by hand.
- **Done-check**: `./gradlew :app:testDebugUnitTest` passes.

## 4. Data model and API changes

None on the server.

## 5. Security

- **Authorization**: Shizuku shows its own allow dialog naming Artha SIM; nothing runs without it.
- **What runs as the debugging user**: only the fixed `start(context)` command. `ShellService.run` takes any string,
  but it is only reachable from inside this app's own process via the bound binder; do not expose it in an exported
  component. The server never sends shell commands to the phone; do not add any path that does.
- **Secrets**: none.
- **Personal data**: none new.
- **Abuse cases**: a malicious server cannot reach the shell (no protocol message runs commands). Keep it that way.

## 6. Scale

None (one phone).

## 7. Tests

- Task 5. By hand on an Android 11+ emulator: install Shizuku (Play or its GitHub release), start it with Wireless
  debugging, open Artha SIM, tap "Use Shizuku for AI voice", allow, see "Artha can talk on calls"; restart the
  emulator, start Shizuku again, see it come back without tapping in Artha SIM.

## 8. Legal flag

NO. Shizuku runs on the phone only; no data goes to a third party.

## 9. Risks and open questions

- **Risk**: on phones without root, Shizuku must be started again after every restart; texts say so. Some makers
  (vivo, Xiaomi) restrict wireless debugging; plan 019's report lists the vivo as not tried.
- **Risk**: Shizuku is a third-party app; if it leaves Play the computer way still works.
- **Open question**: none blocking.
