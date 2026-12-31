# Plan 023: Artha SIM app download from a GitHub Release

| | |
|---|---|
| Status | APPROVED by owner on 2026-12-31 ("do it all yourself"); built by Claude on `feature/015-sim-phone`, see `reports/023-027-impl.md` |
| Branch | `feature/023-sim-app-download` |
| Base | `feature/015-sim-phone` at `991eab19` (the reviewer diffs against this) |
| Size | about 3 hours of work |
| Legal flag | NO (see section 8) |

> The implementer has not seen the planning conversation. Everything needed is in this file,
> `docs/pipeline/PROJECT.md`, `docs/pipeline/SIM-PHONE-ROADMAP.md` and the code. Leave no design choice open.

## 1. Goal and user outcome

- **Who**: a business customer who sets up a phone from the dashboard (SIM phone page → "Set up a phone").
- **Why now**: the guide's "Download the app" button and its QR point to `<server>/assets/artha-sim.apk`. The APK is
  git-ignored, so the live server (Render, built from git) never has it: the button gives a 404 on live.
  Owner decision 2026-12-30: the app is given out from our own download, not Google Play.
- **How we will know it works**:
  1. With `SIM_APP_URL` set, `POST /api/sim-phone/pair-codes` returns `appUrl` equal to that value and an `appQr`.
  2. Without `SIM_APP_URL`, the response has no `appUrl` and no `appQr`, and the dashboard guide shows no download step
     (this already happens in `PairPhone.tsx` when `appUrl` is missing).
  3. `sim-phone-android/README.md` says, step by step, how to publish a signed APK as a GitHub Release and which value
     to put in `SIM_APP_URL`.

## 2. In scope / Out of scope

**In scope**
- Server reads the download address from the new env `SIM_APP_URL` only.
- `.env.example` entry, README release steps, tests.

**Out of scope** (do not build, even if it looks easy)
- Google Play listing.
- An in-app "new version available" notice or auto-update.
- Building the APK in CI or committing an APK to git.
- Checking whether a file exists on disk.

## 3. Tasks

### Task 1: download address from `SIM_APP_URL`
- **Files to touch**: `src/modules/sim-phone/sim-phone.service.ts` (function `createPairCode`, around line 190).
- **Change**: today:
  ```ts
  const appUrl = server ? `${server.replace(/\/+$/, '')}/assets/artha-sim.apk` : undefined;
  ```
  becomes:
  ```ts
  // The APK is not in git, so the server cannot serve it; it lives in a GitHub Release (plan 023).
  const appUrl = process.env.SIM_APP_URL?.trim() || undefined;
  ```
  Keep `appQr: appUrl ? await qrcode.toDataURL(appUrl, { width: 240 }) : undefined`. The `server` argument is still
  used for the pairing link `qr`; do not change that.
  Read the env inside the function (not at module load), so tests can set it.
- **Pattern to copy**: how `process.env.AI_CALLING_RETENTION_DAYS` is read inside `deleteOldCalls` in
  `src/modules/ai-calling/ai-calling.service.ts:641`.
- **Done-check**: `npx jest src/modules/sim-phone` passes.

### Task 2: tests
- **Files to touch**: `src/modules/sim-phone/sim-phone.service.spec.ts`.
- **Change**: add a `describe('download link')` with two cases:
  1. `process.env.SIM_APP_URL = 'https://example.test/artha-sim-1.0.1.apk'` → `createPairCode('b1', 'https://srv.test')`
     returns `appUrl` equal to it and `appQr` starting with `data:image/png`.
  2. env deleted → `appUrl` and `appQr` are `undefined`, `qr` is still set.
  Restore the env in `afterEach`.
- **Pattern to copy**: the existing `createPairCode` cases around line 129 of the same file.
- **Done-check**: `npx jest src/modules/sim-phone/sim-phone.service.spec.ts` passes.

### Task 3: `.env.example`
- **Files to touch**: `.env.example`, next to the other SIM phone lines (search for `SIM` in the file; if none, put it
  after the `AI_CALLING_RETENTION_DAYS` line).
- **Change**: add
  ```
  # Where customers download the Artha SIM Android app (a signed APK in a GitHub Release, see
  # sim-phone-android/README.md). Empty: the setup guide shows no download step.
  # SIM_APP_URL=https://github.com/Parth-Ramanujj/Artha/releases/download/sim-app-v1.0.0/artha-sim-1.0.0.apk
  ```
- **Done-check**: the lines are there.

### Task 4: release steps in the README
- **Files to touch**: `sim-phone-android/README.md`, a new section "Publish a version for customers" after the signing
  section (around line 39).
- **Change**: numbered steps:
  1. Raise `versionCode` (by 1) and `versionName` in `app/build.gradle.kts`.
  2. `./gradlew :app:assembleRelease` (needs `keystore.properties`; an unsigned APK must never be published: Android
     cannot update an app signed with another key).
  3. Rename `app/build/outputs/apk/release/app-release.apk` to `artha-sim-<versionName>.apk`.
  4. On GitHub: Releases → Draft a new release → tag `sim-app-v<versionName>` → attach the APK → Publish.
  5. On Render: set `SIM_APP_URL` to
     `https://github.com/Parth-Ramanujj/Artha/releases/download/sim-app-v<versionName>/artha-sim-<versionName>.apk`
     and redeploy.
  6. Open that address in a phone browser and check it downloads.
  Add one line: the repo is public, so anyone with the address can download the app; it is useless without an
  Artha API key.
- **Done-check**: the section exists and names every value above.

## 4. Data model and API changes

- **Entities and columns**: None.
- **Migration**: None.
- **API**: `POST /api/sim-phone/pair-codes` response unchanged in shape; `appUrl`/`appQr` now come from `SIM_APP_URL`
  and are absent when it is empty. `openapi.json`: no route change, do not regenerate.

## 5. Security

- **Authorization**: unchanged (the route already requires the caller's business and the `simPhone` page).
- **Input validation**: the env is set by the operator, not by users.
- **Secrets**: none. The signing key and `keystore.properties` stay out of git (already in `.gitignore`).
- **Personal data**: none.
- **Abuse cases**: a public APK can be downloaded by anyone; it cannot connect without a pairing code or an API key.

## 6. Scale

None: one env read per pairing code.

## 7. Tests

- Task 2 cases. By hand: set `SIM_APP_URL` in local `.env`, open SIM phone → Set up a phone, see the download button
  and QR; remove it, see no download step.

## 8. Legal flag

NO. No new personal data, payment or third-party data flow (GitHub only hosts a file).

## 9. Risks and open questions

- **Risk**: Android 15+ shows "restricted settings" for sideloaded apps (dialer/SMS roles); the in-app guide already
  explains it. Google's developer verification for sideloaded apps (2027) must be done by the owner before selling
  widely (see the roadmap). Not code.
- **Open question**: none blocking.
