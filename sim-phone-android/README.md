# Artha SIM (Android)

Lets the Artha dashboard call and send SMS with this phone's own SIM. The person talks on the
phone, or Artha does: a recorded voice or its AI (see "Artha talks on calls"). How it talks to the server: `docs/sim-phone-protocol.md`.

Android 10 or newer, Kotlin, no UI library. Two dependencies: OkHttp (websocket) and Google's code
scanner (QR code without a camera permission).

## Build

Needs JDK 17 or newer and the Android SDK (platform 37). Put the SDK's folder in
`local.properties` (`sdk.dir=…`) or in `ANDROID_HOME`.

```bash
./gradlew :app:testDebugUnitTest :app:assembleDebug
```

The test build is `app/build/outputs/apk/debug/app-debug.apk`. It may also talk to a server without
https, so never give it to customers.

## Release

Make a signing key once, and keep the file and its password safe: without them no update can ever
be installed over the app.

```bash
keytool -genkeypair -v -keystore artha-sim.jks -alias artha-sim -keyalg RSA -keysize 4096 -validity 10000
```

Then write `keystore.properties` next to this file (git ignores both):

```properties
storeFile=artha-sim.jks
storePassword=…
keyAlias=artha-sim
keyPassword=…
```

`./gradlew :app:assembleRelease` gives a signed APK. Raise `versionCode` and `versionName` in
`app/build.gradle.kts` for every version.

## Publish a version for customers

The dashboard's "Set up a phone" guide shows a download button and QR for the address in the server's
`SIM_APP_URL`. Without it, the guide has no download step.

1. Raise `versionCode` (by 1) and `versionName` in `app/build.gradle.kts`.
2. `./gradlew :app:assembleRelease` (needs `keystore.properties`). Never publish an unsigned or debug APK:
   Android cannot update an app signed with another key.
3. Rename `app/build/outputs/apk/release/app-release.apk` to `artha-sim-<versionName>.apk`.
4. On GitHub: Releases → Draft a new release → tag `sim-app-v<versionName>` → attach the APK → Publish.
5. On Render, set `SIM_APP_URL` to
   `https://github.com/Parth-Ramanujj/Artha/releases/download/sim-app-v<versionName>/artha-sim-<versionName>.apk`
   and redeploy.
6. Open that address in a phone's browser and check that it downloads.

The repo is public, so anyone with the address can download the app. It is useless without an Artha pairing
code or API key.

## Where things are

| File | What |
|---|---|
| `Link.kt` | The websocket: connect, reconnect, commands |
| `Outbox.kt` | Events the server has not confirmed yet |
| `Calls.kt`, `CallService.kt` | Android's calls, and what the dashboard does with them |
| `HelperStart.kt`, `Adb.kt` | Starting the call sound helper without a cable |
| `CallVoice.kt`, `CallSound.java` | Artha's voice on a call: the app's end and the helper's end |
| `Sms.kt` | Sending SMS and its result |
| `LinkService.kt` | Keeps the app reachable with the screen off |
| `MainActivity.kt`, `Tab.kt`, `Ui.kt` | The main screen: header, bottom tabs, the look |
| `PhoneTab.kt`, `CallsTab.kt`, `SmsTab.kt`, `AiTab.kt`, `LinkTab.kt` | The five tabs (plans 021, 022) |
| `CallHistory.kt` | The phone's call history: the Calls tab, and sent to Artha |
| `SentSms.kt`, `BridgeLog.kt` | SMS Artha sent from this phone; the live activity list (memory only) |
| `InCallActivity.kt`, `DialActivity.kt` | The call screen; `DialActivity` only opens the Phone tab (Android wants one) |

## Artha talks on calls

Android keeps the sound of SIM calls from every ordinary app, but on some phones not from the user of
USB debugging. So a helper from this app is started from a computer:

1. Switch on USB debugging on the phone and connect it by USB.
2. Run `start-call-sound.cmd`. `READY` means it works; `NOT POSSIBLE` means this phone does not allow it.
3. The cable should no longer be needed then (not tried yet). The dashboard shows the helper on the SIM Phone page, under Phones, within 20 seconds.

It stops when the phone restarts or the app is updated: run it again. USB debugging has to stay on.
For your own phone, not for customers.

### Without the cable

Run `setup-no-cable.cmd` once, with the phone on USB and on Wi-Fi, and Artha SIM paired and open. The phone asks two
questions; tick "Always allow" on both. From then on the app starts the helper itself (`HelperStart.kt`), within a minute
or two after a restart or an update. It needs the phone unlocked once, the server connected, Wi-Fi (not mobile data) and USB
debugging on. On a Wi-Fi it has not seen before, Android asks again.

How: the app switches Android's wireless debugging on for a few seconds, asks it on the phone itself to run the command above
(`Adb.kt`), and switches it off again.

What this gives away: the app may change protected settings and holds a key with which it can run commands as the user of USB
debugging. The setup also switches off Android's rule to forget debugging permissions after 7 days, for every computer that was
"always allowed" on this phone; without that a phone that was not restarted for a week would need the cable again.
During the setup port 5555 of the phone is open on the Wi-Fi for up to two minutes; Android asks before it lets anyone in.
`undo-no-cable.cmd` takes all of it back.

`start-call-sound.cmd dry` starts it without a call and without the microphone, for tests; the test build's
`TryVoiceReceiver` then plays a test call through it.

## Logging in with an API key

The Connection tab logs in with the Artha address and an API key (or the code / QR of the dashboard). The key is sent once
over https to ask for a pairing code and is not kept. The phone remembers which key paired it: a key that is switched off,
expired, deleted, or loses SIM Phone logs the phone out at its next connection. The AI call tab shows only for a key with
AI Calling that is not a viewer key; the server checks that again on every AI call (at most 20 an hour per phone).

## AI calls: conversation, lead and next follow-up

The AI call tab lists the newest 30 AI calls of the agents that use this phone, calls the AI answered and calls it made.
After each call Artha's analysis writes a summary, a hot/warm/cold label, a lead score (0-100) and the next follow-up:
what to say or ask next, in the language of the call. A positive call becomes a lead in Artha with that follow-up in its
notes. A call's page shows the whole conversation and can start the next AI call with the follow-up as its instructions.
The next AI call to the same number gets the last call's summary and follow-up, so the agent goes on from there.
The phone asks with `aiCalls` and `aiCallDetail`; Artha also sends the list again when a call's analysis is done.

## On the call screen

When a call rings or is dialled, the call screen asks Artha (`brief`) for the last talk with the number: the AI
call's summary, lead label and score, and what to talk about now, or the note written after the person's own last
call. Ringing or dialling, it shows above the buttons; during the call, below them. After a call the person talked on
themselves, the screen asks how it went (four answers and an optional note); the answer goes to Artha as `callNote`,
in order after the call's own events, is shown at the next call with that number, and makes a lead when it went well.
The app cannot hear the person's own calls, so only AI calls get an AI summary.

## Call history

After "Allow" on the Calls tab the app reads the phone's call history, shows it, and sends it to the business's own Artha
in parts of 100 (only new rows; calls Artha already recorded are not stored twice). It shows in SIM Phone > Calls.
Received SMS are never read.

## Good to know

- While this is the phone app, calls show on its own simple screen. The phone's usual app keeps its
  contacts and can be made the phone app again in Android's settings.
- Phones that get the app from outside the Play Store may say "Restricted setting" when it asks to
  be the phone app. The app explains how to allow it.
- Some makers (Xiaomi, Oppo, Vivo, Realme) also stop apps in the background with settings of their
  own, such as "Autostart".
