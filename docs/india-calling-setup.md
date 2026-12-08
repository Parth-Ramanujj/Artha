# AI calling from an Indian number: Plivo or Exotel

The AI calling agent can place calls through **Twilio, Plivo or Exotel**. You switch provider by entering its keys. No code change or redeploy is needed.

## How the provider is picked

Go to **Dashboard → AI Calling → Setup → Phone company**:

| Setting | What happens |
|---|---|
| `auto` (default) | The first provider whose keys are all filled in is used, checked in the order **Plivo → Exotel → Twilio**. |
| `plivo` / `exotel` / `twilio` | That provider is used. If its keys are missing, no calls go out and the queue shows "Waiting: no phone company is set up". |

The badge at the top of Setup shows which provider is active. If the keys are wrong, it also shows the provider's error.

Each call remembers the provider it was dialled with (`ai_calls.telephonyProvider`). You can switch providers mid-queue: calls already ringing still finish and report correctly through their own provider.

## Keys

Enter keys in **Setup → API keys**. You can also set environment variables with the same names; dashboard values take priority. Keys are stored encrypted and are never sent back to the browser.

### Plivo

| Key | Where to find it |
|---|---|
| `PLIVO_AUTH_ID` | Plivo console → Overview (starts `MA…` or `SA…`) |
| `PLIVO_AUTH_TOKEN` | Same page |
| `PLIVO_PHONE_NUMBER` | A voice-enabled Plivo number you own, e.g. `+9180…` |

### Exotel

| Key | Where to find it |
|---|---|
| `EXOTEL_ACCOUNT_SID` | Exotel dashboard → API settings |
| `EXOTEL_API_KEY` | Same page |
| `EXOTEL_API_TOKEN` | Same page |
| `EXOTEL_CALLER_ID` | Your ExoPhone, e.g. `0804…` / `+9180…` |

Also set **Exotel region**:
- `api.in.exotel.com` for an India (Mumbai) account. This is the default.
- `api.exotel.com` for a Singapore account.

## Where keys and settings are stored (Render without a disk)

Nothing for calling is kept in files. Everything lives in the **data database**:

| What | Table |
|---|---|
| Provider keys (encrypted) | `ai_calling_settings` |
| Phone company, Exotel region, Public URL | `ai_calling_settings` |
| Calls, including which provider placed each one | `ai_calls` |

On Render, `./data` is wiped on every restart. These rows survive only if both of these are true:

1. **The data DB is Postgres.** `DATABASE_TYPE=postgres` must be set in the Render environment, pointing at Render Postgres or Supabase. With the default SQLite, the database file sits in `./data` and is lost on every restart, keys included.
2. **`GOOGLE_TOKEN_ENCRYPTION_KEY` is set in the Render environment and never changed.** Keys are encrypted with it. If it is missing, saving a key fails. If it changes, saved keys can no longer be decrypted and must be entered again.

New columns, such as `ai_calls.telephonyProvider`, are added automatically by the migrations that run on every boot. This works on both Postgres and SQLite.

**The most durable option** is to put the keys in Render's environment variables, using the same names as the key tables above. Environment variables survive restarts and database moves. A key saved in the dashboard takes priority over the environment variable.

## One-time account requirements

- **Public URL**: the server must be reachable over HTTPS/WSS, either the Render URL or a tunnel when running locally. Set it in Setup. The phone company calls back to this URL for both the call status and the live audio.
- **Exotel**: ask Exotel support to enable **AgentStream / Connect Voice AI (bidirectional streaming)** on your account. Until they do, every call fails with *403 … ask Exotel to enable Connect Voice AI*.
- **Plivo India**: completing KYC is required before Plivo gives you an Indian number. Ask Plivo whether your server's region needs media anchoring in India.
- **TRAI**: outbound commercial calls must use a registered header/number and respect DND. Call only people who expect the call.

## Security

- Every callback URL carries a per-call HMAC key, and the audio stream carries a short-lived token. Forged webhooks get `403`; unknown providers get `404`.
- A webhook from one provider cannot change a call that was placed through a different provider.
- Plivo's hangup call is never sent without a call id, because Plivo's API would otherwise hang up *every* live call on the account.

## Still to do / watch out for

| Item | What it means | What to do |
|---|---|---|
| Exotel AgentStream | Every Exotel call fails with `403` until Exotel turns on bidirectional streaming for your account. | Ask Exotel support to enable **AgentStream / Connect Voice AI**. |
| Exotel has no hangup API | The AI ends an Exotel call by closing the audio stream, not through an API call. | Nothing to do. If a call stays open after the AI says goodbye, report it. |
| Plivo KYC | Plivo gives you an Indian number only after KYC is done. | Finish KYC in the Plivo console. |
| Plivo media anchoring | If the server is outside India, Plivo may require the audio to be anchored in India. | Ask Plivo whether your server region needs it. |
| Plivo stream signature | The Plivo audio WebSocket's own signature is not checked. The short-lived token in the stream URL is the only protection. | Acceptable for now. Add signature checking if Plivo traffic grows. |
| Plivo call id arrives later | Plivo returns a request id when a call is placed. The real call id comes in the first callback. Until that callback arrives, the background status check cannot look the call up and logs a warning. | Nothing to do. It settles once the callback arrives. |
| Not tested end to end | No real Plivo or Exotel call has been placed. The Setup screen (Phone company select, Exotel region, Phone badge) has not been checked visually because no admin key was available locally. | Make one test call per provider and open Setup once after deploying. |
| Unrelated failing test | The `AddSocialAutomation` migration test already failed before this change. | Separate fix. Not caused by the calling work. |

## Provider differences the code handles

| | Twilio | Plivo | Exotel |
|---|---|---|---|
| Audio | μ-law 8 kHz | μ-law 8 kHz | PCM16 8 kHz (converted) |
| Agent hangs up | REST API | REST API | Closes the stream (no hangup API) |
| Status callbacks | form | form | JSON |
| Gather (no-stream) mode | yes | no | no |
