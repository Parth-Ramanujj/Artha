# AI Calling Agent — How many calls at once? (Audit, 2026-12-08)

## Short answer

| Situation | Calls at the same time |
|---|---|
| **Right now** (local `.env` Twilio account is an expired Trial) | **0** — Twilio returns 401, the dialer holds the whole queue and retries every 5 min |
| Twilio **Trial** account (active) | **1** (Trial limit; only verified numbers can be called) |
| Twilio **paid** account, one calling agent, default settings | **1** (`concurrency` default = 1) |
| Paid account, one agent set to the max | **10** per agent (hard cap in code) |
| Paid account, several agents / businesses | **10 × number of agents** — there is **no global cap** |

Only phone calls count. Browser test calls never use a line.

## How the limit works (code trail)

1. **Per-agent setting** — `VoiceAgent.concurrency`, default `1`
   ([voice-agent.entity.ts:55-57](../src/modules/ai-calling/entities/voice-agent.entity.ts)).
2. **Clamped to 1–10** on save
   ([ai-calling.service.ts:232](../src/modules/ai-calling/ai-calling.service.ts)); dashboard input is `min=1 max=10`
   ([AgentTab.tsx:263-272](../dashboard/src/components/ai-calling/AgentTab.tsx)).
3. **Dialer** runs every **15 s** (`TICK_MS`, [dialer.service.ts:20](../src/modules/ai-calling/dialer.service.ts)).
   Each tick it counts the agent's phone calls in `dialing | ringing | in_progress`
   ([dialer.service.ts:176-183](../src/modules/ai-calling/dialer.service.ts)) and dials queued calls only while
   that count is below `agent.concurrency` ([dialer.service.ts:237](../src/modules/ai-calling/dialer.service.ts)).
   Extra calls stay queued with "Waiting: the agent is already on N call(s)".
4. A call is **claimed in the DB before dialling** (`queued → dialing` conditional update), so one tick or a
   second instance cannot dial the same row twice ([dialer.service.ts:246-251](../src/modules/ai-calling/dialer.service.ts)).
5. **Other gates** that stop dialling entirely: Twilio not configured, no public URL, outside calling hours,
   plan/call-minutes used up (`WorkforceLimitsService.allowance`), Twilio account refused (401).

## Two call modes (chosen automatically)

| | Trial account → **Gather** | Paid account → **Media Stream** |
|---|---|---|
| How | Turn by turn: Twilio speech recognition, server makes a TTS clip per reply | Live two-way audio over WebSocket |
| Server load per call | Low (HTTP request per turn) | Higher (≈50 audio frames/s in + STT stream + TTS + LLM) |
| Code | `twilio-gather.service.ts` | `call-runner.service.ts`, `call-session.ts` |

Mode is picked in `resolveTwilioMode()` ([dialer.service.ts:364](../src/modules/ai-calling/dialer.service.ts)),
or forced by the `twilioMode` provider setting.

## Real bottlenecks beyond the code cap

The code allows up to 10 per agent, but the real ceiling is the smallest of these:

| Bottleneck | Status | Note |
|---|---|---|
| Twilio account | **Blocking now** | Expired Trial → 0 calls. Paid: Twilio's default outbound rate is 1 new call/sec; extras are queued by Twilio, not dropped |
| Speech provider (default **Sarvam** STT + TTS) | **Not verified** | Each live call holds one STT stream and makes TTS requests. Check the plan's concurrent-stream / rate limit. ElevenLabs/Deepgram (optional) have per-plan concurrency limits too |
| LLM (default **Groq**) | **Not verified** | One request per customer turn. Free-tier requests/tokens-per-minute limits can fail replies at 5–10 parallel calls |
| Server (Render) | **Not measured** | One Node process handles all audio. Never load-tested with more than 1 call; on a small instance, 10 streaming calls is a guess, not a fact |
| Phone number | OK | One `TWILIO_PHONE_NUMBER` can place many parallel outbound calls on a paid account |

## LLM tokens, keys and credits (added 2026-12-08)

### What is configured (local `.env`)
- **One** Groq key (`GROQ_API_KEY`), model `openai/gpt-oss-120b`. The pool supports `GROQ_API_KEY_1…_6`, none set locally.
  Render may have different keys — not checked.
- `SARVAM_API_KEY` (speech: STT + TTS, default provider), `GEMINI_API_KEY` (social automation only).

### Measured Groq limits for this key (response headers, 2026-12-08)
| Limit | Value |
|---|---|
| Requests per day | **1,000** |
| Tokens per minute | **8,000** |

This is Groq's **free tier**. Groq applies limits per organization, so extra keys from the same Groq account
do **not** add capacity.

### Who shares this one key
Everything in `AiService` uses the same key pool: WhatsApp AI auto-reply and voice-note transcription, the AI
calling agent (each reply + the after-call analysis), sales-agent writer and reply handler, workflows (lead
classifier), customer-care assistant, AI workforce pipeline and insights, Google Business replies, growth,
message studio, library, social automation and YouTube studio. Token use is **not stored** anywhere, so the
WhatsApp share could not be measured from data.

### Tokens used by one call (measured prompt size, estimated turns)
- System prompt: 5,340 chars ≈ **1,400 tokens**, sent on every reply, plus history (up to 24 turns).
- Each reply: ≈ **1,600–2,500 tokens** (input + up to 300 output + low reasoning).
- A live call makes about **6 replies a minute** → ≈ **12,000 tokens/minute per call**.
- A 3-minute call: about 13 requests (12 replies + 1 analysis with up to 900 output) ≈ 30,000 tokens.
- A WhatsApp AI reply: ≈ 1,500–3,000 tokens (prompt + knowledge base + 10 messages history).

### Capacity — the real number
| Setup | Calls at the same time | Calls per day |
|---|---|---|
| Today (Twilio expired) | **0** | 0 |
| Twilio paid + **current free Groq key** | **1, and even that stutters** (one call needs ~12k TPM, limit is 8k) | **~70 max** (1,000 req/day ÷ 13), and then WhatsApp AI has nothing left for the day |
| Twilio paid + **Groq Developer (paid) tier** | **~10** (code cap), keeping 30% of tokens for WhatsApp etc. | Not the bottleneck |

While a call runs on the free key, WhatsApp AI replies and the call fight over the same 8k tokens/minute:
a busy WhatsApp minute can make the call agent fail to reply. With one key there is no other key to rotate to
on a 429, so the request fails at once; after 2 failed replies the call agent apologises and hangs up
(`MAX_REPLY_FAILURES`, `call-session.ts:73`).

### With 5 Groq keys + Gemini (production setup, as stated by the owner; not visible from this machine)

**How the 5 keys are used:** round-robin. Each request goes to the next key; on a 429 it moves on to the
next key at once (`ai.service.ts:617-663`). The keys do not wait for one to run out before the next is used.

**Gemini is not a fallback.** `AiService` (WhatsApp, calling, sales, workflows…) only ever uses Groq.
`GEMINI_API_KEY` is used only by social automation. When every Groq key is rate limited, WhatsApp and calls
still fail.

| If the 5 keys are… | Tokens/min | Requests/day | Calls at once (30% kept for WhatsApp) | Calls/day |
|---|---|---|---|---|
| From **5 different Groq accounts** | 40,000 | 5,000 | **2** (3 if WhatsApp is idle) | ~270 by requests; **~33 if Groq's 200K tokens/day free limit applies** |
| From **one Groq account** | 8,000 (shared) | 1,000 | **1, stutters** | ~70 |

The 200K tokens/day figure is Groq's published free limit for this model; the response headers only show
requests/day and tokens/minute, so check it at console.groq.com → Settings → Limits. A 3-minute call uses
about 30K tokens, so that limit would allow only ~6 calls per key per day.

**Gemini can be put to use for calling:** AI Calling setup → LLM provider `openai-compatible`, base URL
`https://generativelanguage.googleapis.com/v1beta/openai`, a Gemini model, and the Gemini key as `LLM_API_KEY`
(`call-runner.service.ts:225-230`). The live call then stops competing with WhatsApp for Groq. The after-call
analysis still uses Groq (`call-outcome.service.ts:50`). Gemini free-tier limits were not checked.

Paid Groq tier limits and prices change; check console.groq.com → Settings → Limits after upgrading.
Rough LLM cost on paid Groq: well under ₹1 per 3-minute call. Sarvam and Twilio per-minute costs are the
bigger cost and were not checked.

## Findings

| # | Severity | Finding | Impact |
|---|---|---|---|
| 1 | **High** | Twilio account is an expired Trial | Zero calls go out until the account is upgraded |
| 2 | Medium | **No global limit** across agents/businesses | 3 businesses × 10 = 30 parallel calls on one server and one Twilio/Sarvam/Groq account — provider rate limits and CPU can break calls mid-conversation |
| 3 | Medium | Capacity never load-tested | The "10" cap is not backed by a measurement of CPU, memory or provider limits |
| 4 | Low | Freed line is refilled only on the next tick | Up to 15 s idle per slot between calls |
| 5 | Low | A process crash between "claim" and "Twilio accepted" leaves a call `dialing` without a Twilio SID | That line stays blocked up to 20 min (`STALE_ACTIVE_MS`) before recovery frees it |
| 6 | Low | A lost Twilio status callback keeps a line busy | Reconciled with Twilio after 90 s of silence, so it self-heals |
| 7 | Low | Gather mode keeps max 120 audio clips in memory (all calls together) | Oldest clips dropped first; only a risk at many parallel trial calls, and trial allows 1 |
| 8 | Info | Concurrency only has one test (`ai-calling-flow.spec.ts`) | No test for "two agents don't share a slot" or the 10 cap |

## Recommendations (in order)

1. **Upgrade the Twilio account** — nothing else matters until this is done.
2. Start each agent at **2–3** parallel calls, watch the AI Calling log for STT/TTS/LLM errors, then raise.
3. Check Sarvam and Groq plan limits; size concurrency to the smaller of them.
4. If several businesses will call at once, add a **global cap** (e.g. env `AI_CALLING_MAX_CONCURRENT`) checked
   next to the per-agent check in `dialForAgent`.
5. Run one load test (e.g. 5 real calls at once) on the production instance and record CPU/memory.

## Not checked

- Provider plan limits (Sarvam, Groq, ElevenLabs, Deepgram) — need your account dashboards.
- Actual Render instance size and CPU/memory under load.
- Inbound calls — the module is outbound-only; no inbound call handling was found.
