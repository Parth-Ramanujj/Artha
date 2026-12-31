# Report: the AI agent answers calls that ring on the paired phone

Asked for by the owner on 2026-12-31 ("when a call comes to my SIM, my AI agent picks it up and talks"), built by
Claude directly on `feature/015-sim-phone`, without a separate plan file (the owner had Claude build all SIM phone
work). Owner decision the same day: every choice is a setting the admin switches in the dashboard.

## What it does

In AI Calling → agent → "Calls go out from" a paired phone, new settings appear:

| Setting | Values |
|---|---|
| Calls that ring on this phone | Off (default) · AI answers if I don't pick up · AI answers every call · AI answers numbers not in my contacts |
| Seconds to ring before the AI answers | 5 to 60 (default 20), for "if I don't pick up" |
| When | Any time (default) · Only in the agent's calling hours |
| First words on a call it answers | Free text; empty: "Namaste! {company} … {persona}, how can I help?" in the agent's language |

When a call starts ringing, the server finds the agent whose SIM phone it is and whose setting is not Off. It
checks the hours, the contact rule, whether the phone is online, whether the call sound helper runs, whether the
phone's key allows AI calls, whether the phone is free and whether its monthly fee is paid. Then it creates an AI
call record (as a ringing SIM call) and sends the phone `call-action` `answer` with a `sound` path. The app answers
and connects the sound exactly as it does for calls it dials. The AI is told the person called the business.
Transcript, summary, lead and WhatsApp follow-up work as for any AI call.

If the phone refuses (for example, the helper stopped), the AI call is marked failed and the call keeps ringing
for the person.

## Files

Server: `ai-calling/entities/voice-agent.entity.ts` (4 columns), `dto/ai-calling.dto.ts`, `ai-calling.service.ts`
(`incomingGreeting` may be empty), `call-brain.ts` (defaults), `dialer.service.ts` (`answerOnSim`,
`incomingWelcome`), `sim-phone/device-protocol.ts` (`sound` on `call-action`), `sim-phone/sim-phone.service.ts`
(`maybeAnswer`, `answer`, `whyNotAnswer`, `giveBackToPerson`); migration
`1794540000000-AddSimIncomingAnswer.ts`; tests in `sim-phone.service.spec.ts` (7) and `add-sim-phone.spec.ts`.

App: `Link.kt`, `Calls.kt` (`act` takes `sound` for answer), a log line in three `strings.xml`.

Dashboard: `AgentTab.tsx` (settings), `services/api.ts` (`VoiceAgent` fields), 12 keys in 14 locales (English
outside gu/hi, as the rest of this form), a test in `AgentTab.test.tsx`.

## Limits

- "Not in my contacts" means not saved in Artha's contacts. The phone's own contact book is not read.
- A hidden (private) number is answered too and kept as the raw text the phone reported.
- The settings are on the agent; if two agents use the same phone, the first one in the list answers.
- One call at a time: a call ringing while the phone is in another call is left to the person.

## Not checked

Not tried on a real phone or the emulator: Android's answer followed by the helper's sound on an incoming call
is the same path as for a dialled call, but has not been heard on one.
