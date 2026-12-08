# India AI Calling — Provider & Rules Research (2026-12-08)

Goal: outbound AI calls to Indian mobiles from an **Indian number**, cheap, easy, good support, and a fit for
OpenWA's AI calling agent (live two-way audio over WebSocket).

Sources: providers' official pricing pages and docs, TRAI regulation PDFs, PIB press releases. Every number
below comes from a source; "—" means not published. Third-party figures are marked **[3P]**.

## 1. Verdict

| Rank | Provider | Pick it when |
|---|---|---|
| 🥇 | **Plivo** | You have **GST, Udyam or a company certificate**. Lowest published price, no minimum, Twilio-like API, μ-law audio like today's code |
| 🥈 | **Vobiz** | You have **no business registration**: individuals can sign up with Aadhaar + PAN. Plivo-style API, published prices |
| 🥉 | **Exotel** | You want an Indian company with phone support and accept a prepaid plan (from ₹9,999) and talking to sales |
| — | Tata Smartflo, Knowlarity, Ozonetel | Sales-only, no public prices; not worth it for 500 calls |

## 2. Side-by-side

| | **Plivo** | **Vobiz** | **Exotel** |
|---|---|---|---|
| Outbound to India | **₹0.38/min** | from ₹0.42/min (destination not stated) | **Not published** (ask sales) |
| Billing pulse | 30 seconds | — | Conflicting: 60 s or per-second |
| Indian number | ₹200/month | $5/month (79-series $6, 92-series $10) | Not published (activation + rental) |
| Minimum / plan | None (pay as you go) | None (Build plan) | Prepaid plans: ₹9,999 / 5 months and up |
| Free trial | $10 credit, ~3 weeks | Free tier, 3 concurrent calls, outbound-only trial numbers | ₹500, 7–15 days, 10 whitelisted numbers |
| Who can sign up | **India-registered businesses only** (GST / CoI / Udyam; PAN alone not accepted) | Businesses (GST) **or individuals (Aadhaar + PAN)** | Businesses (sole proprietor OK) |
| KYC time | Landline 080/022: ~5 min automatic; 140/160: — | — | 1–3 business days (up to 5) |
| Live two-way audio for AI | ✅ μ-law 8k or L16 16k; **free** | ✅ μ-law 8k or L16 8/16k | ✅ raw PCM 8/16/24k; **must be enabled by Exotel**, price not published |
| Code work for OpenWA | Low: same audio format as Twilio; no `stop` event on the socket | Low: Plivo-style | Medium: PCM conversion, no official Node SDK |
| Concurrent calls | 50 by default, 2 calls/sec | 3 on free tier | Not documented |
| Support | Email free; paid plans $250–2,500/month; India office in Bengaluru | Not known | India phone support (080 8891 9888), escalation in 30 min |
| Reviews [3P] | G2 4.5/5 (~746); complaints about support and billing | Not found | G2 4.4/5 (90); slow post-sale support |

## 3. Cost for 500 calls (estimate)

Assumption: ~250 answered, 3 minutes each = 750 minutes (unanswered calls usually not billed). Plus GST 18%.

| | Calls | Number | Plan | **Total approx.** |
|---|---|---|---|---|
| Plivo | ~₹285 (30 s pulse adds a little) | ₹200 | ₹0 | **~₹500–600** |
| Vobiz | ~₹315 | ~₹420 | ₹0 | **~₹750** |
| Exotel | rate unknown | included | ₹9,999 minimum | **₹9,999+** |

Add AI costs (Groq/Sarvam) from `ai-calling-concurrency-audit.md`. These are estimates, not quotes.

## 4. Important catches

- **Plivo media anchoring:** "Both call legs must stay within India." Plivo recommends hosting the voice bot in
  India (Mumbai). OpenWA runs on Render, outside India, so a stream server outside India **may break calls**
  (hangup code 4590). **Ask Plivo before going live**; the fix may be running the server in a Mumbai region.
- **Plivo India account** must be created in the India data region and can then only call within India.
- **Exotel** streaming (AgentStream) is off until Exotel enables it; prices only from sales.
- **Vobiz** is newer, with little review history. Test support before committing.

## 5. TRAI rules (official, short)

| Rule | What it means for you |
|---|---|
| **AI calls are "A2P calls"** (TCCCPR 3rd Amendment, notified 18 Sep 2026) | You must **declare AI/auto calling** and its caller IDs to the operator (recorded on DLT). Undeclared AI calls are treated as **spam** |
| **Promotional** call (any sales pitch) | Only from a **140-series** number, only to people not on DND, unless they gave explicit consent recorded in the operator's **Consent Register** |
| **Service** call (existing customer, or helping complete a purchase) | 160/1600/1601 series. Helping complete a purchase needs explicit consent, valid 7 days |
| **Sender registration** | Register your business on an operator's **DLT** platform (physical/biometric verification) |
| **Personal 10-digit SIM / unregistered number** | 5 complaints in 10 days → **all your numbers barred for 15 days**; second time → **disconnected for 1 year and blacklisted** |
| Foreign number with Indian caller ID | Blocked since Oct 2024; shows as "International Call" |
| Plivo's own rule | "Cold calling is prohibited in India" |

**Correction to earlier advice:** calling customers with AI from a personal SIM (Phone Link + browser test
call) is exactly the "unregistered sender" case above. Do not use it for sales calls.

Not verified: calling-hour limits, the 1601 rollout phases and whether real estate is covered, fines on
senders under the Telecommunications Act 2023.

## 6. Plan to go live

1. **Today:** sign up on **Plivo** (if you have GST/Udyam; Udyam is free and online) or **Vobiz** (Aadhaar + PAN). Use the trial credit.
2. **Today:** email Plivo: "Our AI voice WebSocket server is hosted outside India (Render). Is that allowed under India media anchoring?"
3. **Code (1–2 days):** add a Plivo adapter to OpenWA (call API, stream transport, signature check, status mapping). Vobiz then needs only small changes.
4. **Compliance (days to weeks):** DLT sender registration, 140-series number for promotional calls, declare A2P/AI calling, and upload your leads' consent to the Consent Register.
5. 10 test calls → check transcript and cost → then the 500 calls at concurrency 2–3.

## Sources

- Plivo: plivo.com/voice/pricing/in · plivo.com/docs/voice/concepts/india-calling.md · plivo.com/docs/numbers/rent-india-numbers.md · docs.plivo.com/docs/voice-agents/audio-streaming/concepts/audio-streaming-reference.md · docs.plivo.com/docs/voice/concepts/india-concurrency.md · plivo.com/docs/faq/account/plans.md
- Exotel: exotel.com/pricing/business-phone-system · developer.exotel.com/docs/faqs/pricing-plans · developer.exotel.com/docs/getting-started/kyc-verification · developer.exotel.com/docs/agentstream/stream-voicebot-applet · docs.exotel.com/exotel-agentstream/connect-voice-ai-api
- Vobiz: vobiz.ai/pricing · vobiz.ai/docs/audio-streams.md · vobiz.ai/docs/faq.md
- TRAI: trai.gov.in/sites/default/files/2025-02/Regulation_12022025.pdf · trai.gov.in/sites/default/files/2026-09/Regulation_18092026.pdf · trai.gov.in/sites/default/files/2026-07/PR_No91of2026.pdf · PIB PRID 2102413, 2021676, 2062022
- Reviews [3P]: g2.com (Plivo, Exotel), capterra.com
