# Plan 005: AI Calling engine setup that says what the next call really uses

| | |
|---|---|
| Status | APPROVED by owner on 2026-12-23 |
| Branch | `feature/005-engine-setup-clarity` |
| Base | `fix/integrations-audit-p0-p1` at `cf10dd9c` (the reviewer diffs against this) |
| Size | about 7 hours of work |
| Legal flag | NO (see section 8) |

> The implementer has not seen the planning conversation. Everything needed is in this file,
> `docs/pipeline/PROJECT.md` and the code. Name exact files, functions and values. Leave no
> design choice open. If a fact is not confirmed, write "TODO: confirm" and say who confirms it.

> Note for the implementer: on the owner's machine `dashboard/src/services/api.ts` shows as
> modified, but the diff is line endings only (4449 lines in, 4449 out). Branch from the
> commit above and do not commit a whole-file line-ending change to that file.

## 1. Goal and user outcome

- **Who**: the admin who sets up AI Calling in the dashboard (AI Calling page, panel
  "AI Engines, API Keys & Telephony", component `dashboard/src/components/ai-calling/SetupPanel.tsx`).
- **Problem today** (owner, 2026-12-23): the admin can save keys for every company, pick
  engines, and switch "Global Engine Override" on or off, but nothing tells them what a call
  will actually use, or whether a chosen engine works. The code shows the panel is also
  wrong or silent in several places:
  1. With the override **OFF**, calls use only Sarvam for speech-to-text and voice, and Groq
     with the agent's model (`call-runner.service.ts` lines ~187-231: `speechFactoryFor` is
     used only when `isOverrideActive`; `llmEndpointOf` in `speech-router.ts` returns null when
     the override is off). So Deepgram, ElevenLabs, Chariot and the custom LLM keys are never
     used while it is OFF, but their dropdowns stay editable and look active.
  2. **Phone company** and **Twilio Phone Call Mode** are used whatever the override says
     (`telephony.ts` `telephonyCredentials`, `dialer.service.ts` `resolveTwilioMode`), but they
     sit inside the override section, so the text "Global engines below are bypassed" is false
     for them.
  3. A chosen engine whose key (or voice id) is missing silently falls back to Sarvam
     (`speechFactoryFor`), and a custom LLM with no address or key silently falls back to Groq.
     The admin only sees this in server logs.
  4. On Twilio in Gather mode (Trial accounts, or mode `gather`), speech-to-text is Twilio's
     own recognition, not the chosen engine (`twilio-gather.service.ts`). The panel does not say so.
  5. "Twilio Phone Call Mode" shows even when the phone company is Plivo or Exotel.
  6. Bug: the call start check in `call-runner.service.ts` (`needsSarvamStt` / `needsSarvamTts`,
     lines ~150-166) reads `config.stt` and `config.tts*` even when the override is OFF. With the
     override OFF, `stt: 'deepgram'` saved, a Deepgram key and no Sarvam key, the check passes,
     then the call runs on Sarvam with no key and fails mid-call instead of failing clearly
     at the start.
- **After this plan**: at the top of the Engines tab the admin sees a "Next call will use"
  card, one row per part of a call, each with the engine that will really run, where that
  choice comes from (Global or Agent tab), and a status (ready / falls back / missing). The
  admin can press "Test engines now" and see the live result in the same place.
- **How we will know it works**:
  1. Override OFF with ElevenLabs chosen for Gujarati: the card shows "Gujarati voice: Sarvam
     (agent's voice) · from Agent tab", and the ElevenLabs dropdown is disabled with the note
     from Task 4.
  2. Override ON, ElevenLabs chosen, no ElevenLabs key: the card row is amber and says
     "ElevenLabs chosen, key missing: falls back to Sarvam", with an "Add key" link that opens
     the API Keys tab.
  3. Phone company "Plivo" with Plivo keys set: the Twilio Phone Call Mode field is hidden.
  4. Override OFF, Deepgram key set, no Sarvam key: a queued call fails at start with
     `SARVAM_API_KEY is not set ...` (new unit test proves it).
  5. "Test engines now" lists the result of `GET /ai-calling/diagnostics` inside the Engines tab.

## 2. In scope / Out of scope

**In scope**
- A pure function that computes the engines the next call uses, from the saved config and
  which keys are present, sent in the existing `GET /ai-calling/providers` response.
- The "Next call will use" card, disabled engine fields while the override is OFF, a separate
  "Phone line (always used)" block, key-state hints, hiding the Twilio mode field when not on
  Twilio, an "unsaved changes" marker, and a "Test engines now" button.
- The call start check fix (problem 6) and making diagnostics probe the engines calls really use.

**Out of scope** (do not build, even if it looks easy)
- Letting a single agent pick ElevenLabs, Chariot, Deepgram or a custom LLM in the Agent tab
  while the override is OFF. That changes how calls run; it needs its own plan if the owner wants it.
- New per-key "Test" buttons that call each provider's API, and live checks for Plivo/Exotel
  keys. `setupStatus` already reports the phone company's own error (`telephonyError`).
- Restyling the rest of the panel, the collapsed bar layout, the API Keys tab layout, or the
  Public Webhook URL tab. No new translations beyond the strings named here (the panel is
  English-only today).
- Changing defaults (`DEFAULT_PROVIDERS.overrideAgentSettings` stays `true`).

## 3. Tasks

Small and ordered. Each task leaves lint, typecheck and tests passing.

### Task 1: `effectiveEngines` pure function
- **Files to touch**: `src/modules/ai-calling/provider-settings.ts` (new export),
  `src/modules/ai-calling/provider-settings.spec.ts` (new `describe`).
- **Change**: add

  ```ts
  export type EngineStatus = 'ready' | 'fallback' | 'missing';
  export interface EngineRow {
    /** The engine that will really run, e.g. 'Sarvam', 'Deepgram', 'Groq', 'Twilio speech recognition'. */
    engine: string;
    /** Extra detail shown after the engine, e.g. a voice id or model name. Empty string if none. */
    detail: string;
    /** 'global' = the Engines tab decides; 'agent' = each agent's own Agent tab setting decides; 'line' = phone line setting. */
    source: 'global' | 'agent' | 'line';
    status: EngineStatus;
    /** One plain sentence when status is not 'ready', else ''. */
    note: string;
    /** The secret the admin must add to fix it, when that would fix it. */
    fixKey?: SecretName;
  }
  export interface EffectiveEngines {
    overrideOn: boolean;
    telephony: EngineRow;
    stt: EngineRow;
    ttsGujarati: EngineRow;
    ttsHindi: EngineRow;
    ttsEnglish: EngineRow;
    llm: EngineRow;
  }
  export function effectiveEngines(
    config: ProviderConfig,
    has: Record<SecretName, boolean>,
    groqEnv: boolean,
    twilioGather: boolean,
  ): EffectiveEngines
  ```

  Rules (they must mirror `speechFactoryFor` and `llmEndpointOf` in `speech-router.ts`,
  `telephonyCredentials` in `telephony.ts`, and `call-runner.service.ts`; if those differ from
  the rules below, follow the code and tell the reviewer in the report):
  - **telephony** (source `line`): the active company is `auto` → first of
    `TELEPHONY_PRIORITY` (from `telephony-types.ts`) whose keys are all present; else the chosen
    company if all its keys are present. Twilio keys: `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`,
    `TWILIO_PHONE_NUMBER`; Plivo: `PLIVO_AUTH_ID`, `PLIVO_AUTH_TOKEN`, `PLIVO_PHONE_NUMBER`;
    Exotel: the four `EXOTEL_*`. Engine = `Twilio` / `Plivo` / `Exotel`; detail = `auto` →
    `'chosen automatically'`, else `''`. None active → engine `'None'`, status `missing`, note
    `'No phone company has all its keys saved.'` (if a company was chosen by name:
    `'<Name> is chosen but some of its keys are missing.'`), `fixKey` = the first missing key of
    the chosen company (none for `auto`). If active is Twilio, detail adds
    `twilioGather ? ' · Gather mode' : ' · Stream mode'`.
  - **Sarvam present** means `has.SARVAM_API_KEY`.
  - **Override OFF**: `stt`, `ttsGujarati`, `ttsHindi`, `ttsEnglish` = engine `'Sarvam'`,
    source `agent`, detail `"agent's voice"` for the two voice rows and `''` otherwise;
    status `ready` if Sarvam present, else `missing`, note `'Sarvam key missing: calls will fail
    to start.'`, `fixKey: 'SARVAM_API_KEY'`. `llm` = engine `'Groq'`, detail `"agent's model"`,
    source `agent`, status `ready` if `groqEnv`, else `missing` with note
    `'No GROQ_API_KEY in the server environment.'` (no `fixKey`: Groq keys are env-only).
    When the saved choice differs from what runs (e.g. `stt: 'deepgram'`), add to `note`:
    `'Deepgram is chosen but not used while Global is OFF.'` and keep status as computed.
  - **Override ON, stt**: `deepgram` with `has.DEEPGRAM_API_KEY` → Deepgram ready; `chariot`
    with `has.CHARIOT_API_KEY` → Chariot ready; a non-Sarvam choice without its key → engine
    `'Sarvam'`, status `fallback`, note `'<Name> chosen, key missing: falls back to Sarvam.'`,
    `fixKey` = that key; and if Sarvam is not present either → status `missing`, note
    `'<Name> key and Sarvam key both missing: calls will fail to start.'`. `sarvam` → ready if
    present else missing.
  - **Override ON, tts per language** (use `ttsProviderFor` with `'gu-IN'`, `'hi-IN'`, `'en-IN'`):
    `elevenlabs` ready only if `has.ELEVENLABS_API_KEY && config.elevenVoiceId`; `chariot` only
    if `has.CHARIOT_API_KEY && config.chariotVoiceId`. Missing key → fallback note as for stt;
    missing voice id with key present → note `'<Name> chosen, voice id empty: falls back to
    Sarvam.'` and no `fixKey`. Detail: Sarvam Gujarati → `config.sarvamGujaratiVoice`, Sarvam
    Hindi → `config.sarvamHindiVoice`, ElevenLabs → `config.elevenVoiceId`, Chariot →
    `config.chariotVoiceId`, Sarvam English → `''`.
  - **Override ON, llm**: `openai-compatible` with `config.llmBaseUrl` and `has.LLM_API_KEY` →
    engine `'Custom LLM'`, detail `config.llmModel || "agent's model"`, ready. Otherwise
    (custom chosen but address or key missing) → engine `'Groq'`, status `fallback` (or `missing`
    if not `groqEnv`), note `'Custom LLM address or key missing: falls back to Groq.'`,
    `fixKey: 'LLM_API_KEY'` only when the key is the missing part. `groq` → detail
    `config.groqModel`, ready if `groqEnv` else missing.
  - **Twilio Gather** (`twilioGather === true` and telephony engine is Twilio): `stt` becomes
    engine `'Twilio speech recognition'`, source `line`, status `ready`, note
    `'Twilio Gather mode uses Twilio’s own speech recognition.'`, whatever the override says.
- **Pattern to copy**: `agentOverrides` in the same file (pure function over `ProviderConfig`).
- **Done-check**: `npx jest src/modules/ai-calling/provider-settings.spec.ts` passes with the
  cases in section 7.

### Task 2: send `effective` with the providers response
- **Files to touch**: `src/modules/ai-calling/provider-settings.service.ts` (new method),
  `src/modules/ai-calling/ai-calling.controller.ts` (`providers`, `saveProviders`, `saveSecret`),
  `src/modules/ai-calling/dialer.service.ts` (make `resolveTwilioMode` public),
  `src/modules/ai-calling/ai-calling.controller.spec.ts`.
- **Change**:
  - In `ProviderSettingsService` add
    `async effective(twilioGather: boolean): Promise<EffectiveEngines>`: `has[name] =
    status !== 'missing'` from `secretStatus()`; `groqEnv` with the same regex
    `ai-calling.service.ts` `setupStatus` uses (`/^GROQ_API_KEY(_\d+)?$/` over `process.env`,
    non-empty after trim). Move that regex check into one exported helper `hasGroqEnvKey()` in
    `provider-settings.ts` and use it from both places (no copy).
  - `DialerService.resolveTwilioMode()` becomes public (it is already cached). The controller
    already injects `DialerService`; if it does not, inject it the way `AiCallingTwilioController`
    does. Call it only when the active company is Twilio, so a Plivo setup never calls Twilio.
  - The three controller methods return `{ config, secrets, effective }`. Build it in one
    private controller helper `providersState()` so the three stay the same.
  - Dashboard type: in `dashboard/src/services/api.ts` add `effective: AiEffectiveEngines` to
    `AiProvidersState`, and the `AiEngineRow` / `AiEffectiveEngines` interfaces copied from
    Task 1 (`fixKey?: AiSecretName`).
- **Pattern to copy**: the existing `providers()` method in the controller.
- **Done-check**: controller spec asserts `effective.overrideOn` and `effective.telephony` are
  present in `GET providers`; `npx tsc --noEmit -p tsconfig.json` and
  `cd dashboard && npm run typecheck` clean.

### Task 3: fix the call start check and diagnostics when the override is OFF
- **Files to touch**: `src/modules/ai-calling/call-runner.service.ts` (lines ~150-166),
  `src/modules/ai-calling/ai-calling-log.service.ts` (`runDiagnostics`, line ~248),
  `src/modules/ai-calling/call-session.spec.ts` or `ai-calling-flow.spec.ts` (whichever already
  builds a `CallRunnerService` with a fake `providers`; use that one), `hardening.spec.ts` if
  it covers diagnostics.
- **Change**:
  - In `call-runner.service.ts`, compute `isOverrideActive` before the key check (move the
    existing line up) and set `needsSarvamStt = !resolved || !isOverrideActive ||
    !sttKey[resolved.config.stt]` and `needsSarvamTts = !resolved || !isOverrideActive ||
    !ttsReady(...) || !ttsReady(...)`. The Deepgram branch of `missingSpeechKey` applies only when
    `isOverrideActive`. Error texts stay exactly as they are.
  - In `runDiagnostics`, when the override is OFF, probe as if `stt`, `ttsGujarati`, `ttsHindi`,
    `ttsEnglish` are `'sarvam'` and `llm` is `'groq'` (build a local copy of `config` with those
    values; do not save it). Telephony items are unchanged.
- **Pattern to copy**: `setupStatus` in `ai-calling.service.ts` (lines ~147-156) already treats
  the override OFF as Sarvam-only.
- **Done-check**: new test "override OFF + Deepgram key + no Sarvam key fails at start with
  SARVAM_API_KEY is not set" passes; existing `ai-calling` specs pass.

### Task 4: Engines tab UI
- **Files to touch**: `dashboard/src/components/ai-calling/SetupPanel.tsx`, new
  `dashboard/src/components/ai-calling/NextCallCard.tsx`.
- **Change**:
  1. **`NextCallCard`** (`{ effective: AiEffectiveEngines; onFix: (key: AiSecretName) => void }`):
     a bordered card titled **"Next call will use"**, subtitle **"Based on saved settings."**
     Six rows in this order with these labels: `Phone company`, `Speech-to-text`,
     `Gujarati voice`, `Hindi voice`, `English voice`, `AI model`. Each row: label, then
     `engine` in bold, then `detail` in secondary text if not empty, then a small source pill
     (`global` → "Global", `agent` → "Agent tab", `line` → "Phone line"), then a status dot
     (`ready` #22c55e, `fallback` #f59e0b, `missing` #ef4444) with an `aria-label` of the status
     word. If `note` is not empty, show it under the row in 12px secondary text (amber/red for
     fallback/missing). If `fixKey` is set, show a link-style button **"Add key"** that calls
     `onFix(fixKey)`.
  2. In `SetupPanel`, render `NextCallCard` first in the Engines tab (above the override toggle)
     when `providers?.effective` exists. `onFix` sets `activeTab` to `'keys'` and scrolls to that
     key's input: give each key input row `id={\`key-${name}\`}` in the API Keys tab and call
     `document.getElementById(...)?.scrollIntoView({ block: 'center' })` after the tab switch
     (in a `setTimeout(..., 0)` or `requestAnimationFrame`).
  3. **Phone line block**: move the "Phone company" field (the block starting at the comment
     `{/* Phone company */}`, line ~1001, including the Exotel host field under it) and the
     "Twilio Phone Call Mode" field (line ~1055) out of the override-controlled area into a new
     block placed right after `NextCallCard`, titled **"Phone line (always used)"**, subtitle
     **"Used for every call, whether Global Engine Override is on or off."** They stay saved by
     the same "Save Engine Choices" button.
  4. Show the "Twilio Phone Call Mode" field only when `draft.telephony === 'twilio'`, or
     `draft.telephony === 'auto'` and `providers.effective.telephony.engine === 'Twilio'`.
  5. **Override OFF**: wrap the Speech-to-Text, the three Voice fields (with their Sarvam /
     ElevenLabs / Chariot sub-fields) and the LLM fields in a `<fieldset disabled={!draft.overrideAgentSettings}>`
     with `style={{ border: 'none', padding: 0, margin: 0, opacity: draft.overrideAgentSettings ? 1 : 0.5 }}`,
     and above it, only when OFF, a notice: **"Global is OFF, so these choices are not used.
     Calls use Sarvam voices and the Groq model set on each agent in the Agent tab. Deepgram,
     ElevenLabs, Chariot and Custom LLM work only when Global is ON."** Replace the current OFF
     description under the toggle with: **"OFF: each agent's Agent tab voice (Sarvam) and model
     are used. The phone line settings still apply."** Keep the ON description as it is.
  6. **Key hints in dropdowns**: in the Speech-to-Text, three Voice and LLM selects, add
     `" — key missing"` to the visible option label of any engine whose key is `'missing'` in
     `providers.secrets` (Deepgram → `DEEPGRAM_API_KEY`, ElevenLabs → `ELEVENLABS_API_KEY`,
     Chariot → `CHARIOT_API_KEY`, Sarvam → `SARVAM_API_KEY`, Custom LLM → `LLM_API_KEY`). Do not
     disable those options.
  7. **Unsaved marker**: compute `dirty = JSON.stringify(draft) !== JSON.stringify(providers?.config)`.
     When `dirty`, show **"Unsaved changes: the card above shows the saved settings."** next to
     the "Save Engine Choices" button in #f59e0b. Under the override toggle add the hint
     **"Switching this saves at once."**
  8. **Test engines now**: a secondary button next to "Save Engine Choices", label
     **"Test engines now"**, disabled when `dirty` (title: "Save first"). It calls the existing
     `aiCallingApi.diagnostics()` and shows the returned items under the buttons as a list:
     name, status dot, message. Reuse the item type `AiCallingDiagnosticsResult` from `api.ts`
     and copy the status colour mapping from `LogsTab.tsx` (around line 134 onward). Errors go to
     `toast.error(errorText(err, 'Could not run the engine test'))`.
- **Pattern to copy**: `dashboard/src/components/ai-calling/shared.tsx` for small shared
  pieces (`Pill`), `LogsTab.tsx` for the diagnostics call and rendering.
- **Done-check**: `cd dashboard && npm run lint && npm run typecheck && npm test && npm run build`
  clean; manual checks in section 7 done, with a screenshot of each of the three cases in the report.

## 4. Data model and API changes

- **Entities and columns**: none.
- **Migration**: none.
- **Rollback**: revert the branch. No data changes.
- **API**: `GET /ai-calling/providers`, `PUT /ai-calling/providers`,
  `PUT /ai-calling/providers/secrets/:name` each return one extra field `effective`
  (`EffectiveEngines`, Task 1). Status codes and errors unchanged. No new route. Run
  `npm run openapi:export` only if it changes `openapi.json` (these handlers have no response
  DTO, so it likely does not; say in the report which it was).

## 5. Security

- **Authorization per endpoint**: unchanged. All three routes keep `@RequireRole(ApiKeyRole.ADMIN)`;
  engine settings are server-wide and super-admin only (comment in `SetupPanel.tsx`). The Engines
  tab is still shown only when `isAdmin`.
- **Input validation**: no new input. `effectiveEngines` reads already-sanitized config
  (`sanitizeProviders`).
- **Secrets**: `effective` must never contain a key value, only names (`fixKey`) and booleans.
  Detail fields carry voice ids and model names, which `config` already returns today. The
  test in section 7 asserts no secret value appears in the JSON.
- **Personal data**: none.
- **Abuse cases**: `resolveTwilioMode` may call Twilio to read the account type; it is already
  cached in `DialerService` (`accountTypeCache`), so repeated `GET providers` does not multiply
  Twilio calls. "Test engines now" uses the existing admin-only diagnostics route.

## 6. Scale

- **Queries**: `effective` adds one `secretStatus()` read (one indexed `IN` query on the settings
  table) per providers request. Admin-only, rare.
- **N+1 and pagination**: none.
- **Caching and rate limits**: global throttler applies; Twilio account type is cached.
- **What breaks first at 100x users**: nothing here; it is an admin settings screen.

## 7. Tests

- `provider-settings.spec.ts`, new `describe('what the next call really uses', ...)`:
  1. Defaults + all keys + groqEnv → every row `ready`, source `global`, telephony per priority.
  2. Override OFF, `ttsGujarati: 'elevenlabs'`, all keys → Gujarati row engine `'Sarvam'`,
     source `agent`, note mentions "not used while Global is OFF".
  3. Override ON, `stt: 'deepgram'`, no Deepgram key, Sarvam key → `fallback`, `fixKey: 'DEEPGRAM_API_KEY'`.
  4. Same with no Sarvam key → `missing`.
  5. Override ON, `ttsHindi: 'elevenlabs'`, key present, `elevenVoiceId: ''` → `fallback`, no `fixKey`.
  6. `llm: 'openai-compatible'`, base URL set, no `LLM_API_KEY` → engine `'Groq'`, `fallback`, `fixKey: 'LLM_API_KEY'`.
  7. `telephony: 'plivo'`, Plivo number missing → `missing`, `fixKey: 'PLIVO_PHONE_NUMBER'`.
  8. `telephony: 'auto'`, only Exotel keys → engine `'Exotel'`, detail `'chosen automatically'`.
  9. Twilio active and `twilioGather: true` → stt engine `'Twilio speech recognition'`, source `line`.
  10. No groqEnv, override OFF → llm `missing`, no `fixKey`.
- `ai-calling.controller.spec.ts`: `GET providers` has `effective`; with a saved secret value
  like `'sk_test_secret_value'`, `JSON.stringify(response)` does not contain it.
- Call runner spec (Task 3): override OFF + Deepgram key + no Sarvam key → call marked FAILED with
  `SARVAM_API_KEY is not set (Sarvam is needed for Gujarati/Hindi voice or speech-to-text)`.
- Full backend run: `npx jest --maxWorkers=4` (8 GB RAM machine; default workers time out).
- **By hand** (`npm run dev`, dashboard :2886, AI Calling page, as admin; do not place real calls):
  1. Override OFF, ElevenLabs chosen for Gujarati → card says Sarvam / Agent tab, engine fields
     greyed and not clickable, OFF notice shown.
  2. Override ON, remove the ElevenLabs key (or use a setup without it), choose ElevenLabs → amber
     row with "Add key"; clicking it opens API Keys and scrolls to the ElevenLabs input.
  3. Choose Phone company "Plivo" and save → Twilio Phone Call Mode hidden; choose "Twilio" → shown.
  4. Change a dropdown without saving → "Unsaved changes" shown, "Test engines now" disabled.
  5. Save, press "Test engines now" → diagnostics list appears.

## 8. Legal flag

NO. No new personal data, payment or third-party service. Diagnostics already contacts the
same providers.

## 9. Risks and open questions

- **Risk**: `effectiveEngines` drifts from the real call path later (someone changes
  `speechFactoryFor` and not this). Limit: the rules name the exact functions they mirror, and
  the Task 3 fix plus tests pin the override-OFF behaviour. A one-line comment above
  `effectiveEngines` must say "Keep in step with speechFactoryFor, llmEndpointOf and
  call-runner's start check."
- **Risk**: moving the Phone company block breaks its save. It stays in `draft` and is saved by
  the same `saveEngines`; manual check 3 covers it.
- **Risk**: `resolveTwilioMode` failing (Twilio down) must not break `GET providers`. Wrap the call
  and treat a failure as Stream mode (`false`), as the dialer already does on error. TODO: confirm
  in `dialer.service.ts` line ~515-535 what it returns on error and match it.
- **Open question (owner, does not block)**: should agents be able to choose ElevenLabs,
  Chariot or a custom LLM themselves while Global is OFF? Today they cannot. This plan only makes
  that visible; changing it is a separate plan.
