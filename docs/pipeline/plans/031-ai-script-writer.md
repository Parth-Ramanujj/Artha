# Plan 031: "Write with AI" for an AI calling agent's script

| | |
|---|---|
| Status | APPROVED by owner on 2026-12-31 |
| Branch | `feature/015-sim-phone` |
| Base | `feature/015-sim-phone` at `9331507f` (independent of 029 and 030) |
| Size | about 3 hours of work |
| Legal flag | NO |

## 1. Goal and user outcome

- **Who**: a business owner setting up an AI calling agent on the dashboard.
- **What they can do afterwards**: press "Write with AI", type in a few words what they sell, to whom, and the goal
  of the call; the AI fills the agent's script, opening line and verified-lead rule in the agent's language. They
  can edit before saving. Per-person tailoring on each call already comes from the call briefing (plan 029).
- **How we will know it works**:
  1. With "We sell Artha, WhatsApp auto-reply for small shops. Calling shop owners in Gujarat to book a demo",
     the form fills a script that names the product, asks discovery questions, handles "price?" and ends with a
     demo booking; an opening line under 30 words; and a lead rule.
  2. Nothing is saved until the person presses the form's Save.
  3. A viewer key gets 403; more than 10 drafts a minute gets 429.

## 2. In scope / Out of scope

**In scope**: one route, one prompt and parser, a button and small dialog in the agent form, texts in 14 locales.
**Out of scope**: writing one script per person on a list; the phone app (agents are edited on the dashboard).

## 3. Tasks

### Task 1: route and prompt
- **Files**: `src/modules/ai-calling/call-brain.ts` (new `scriptDraftPrompt(input)` and `parseScriptDraft(raw)`),
  `ai-calling.service.ts` (new `draftScript(businessId, input)`), `ai-calling.controller.ts`
  (`@Post('agents/draft-script') @RequireRole(ApiKeyRole.OPERATOR) @Throttle({ medium: { limit: 10, ttl: 60_000 } })`),
  `dto/ai-calling.dto.ts` (`DraftScriptDto`: `companyName` string 1..120, `sells` string 10..1000, `audience`
  string max 300 optional, `goal` string max 300 optional, `language` `gu-IN` | `hi-IN`), specs in
  `ai-calling-units.spec.ts` and `ai-calling.controller.spec.ts`.
- **Change**: the prompt asks for strict JSON `{ "script": string (max 4000 chars, plain text with short sections:
  who we are, what we offer, questions to ask, answers to common objections, how to close), "greeting": string (max
  300, in the chosen language and script, says it is an AI assistant), "verifiedLeadCriteria": string (max 500, in
  English) }` and repeats the rules already in `systemPrompt`: no invented prices, offers or guarantees beyond
  what the owner wrote; no promise of returns; never claim to be human. Call the model the way
  `CallOutcomeService.analyse` does (`llmEndpointOf(await providers.resolve(), model)` else `AiService.complete`,
  temperature 0.4, max tokens 1500, 30 s timeout). `parseScriptDraft` trims to the limits and throws 502 "The AI
  did not answer, try again" when JSON or `script` is missing.
- **Done-check**: tests for the parser (good JSON, text around JSON, missing fields), the role check and the throttle
  decorator present.

### Task 2: button in the agent form
- **Files**: `dashboard/src/components/ai-calling/AgentTab.tsx`, `dashboard/src/services/api.ts`
  (`aiCallingApi.draftScript`), 14 locale files under `aiCalling.agent.draft`, `AgentTab.test.tsx`.
- **Change**: next to the Script field label, a button "Write with AI" opens a small inline panel with three
  inputs (What do you sell, To whom, Goal of the call) prefilled from the agent's company name; "Write" calls the
  route and fills script, greeting and lead rule in the form state; shows a spinner and the error message. A note
  says "Check the text before saving; the AI can make mistakes."
- **Done-check**: `cd dashboard; npm run lint; npm run typecheck; npm test` pass.

## 4. Data model and API changes

No tables. `POST ai-calling/agents/draft-script` → 200 `{ script, greeting, verifiedLeadCriteria }`; 400 bad
input; 403 viewer; 429 throttle; 502 AI failed. `openapi.json` regenerated.

## 5. Security

Business from the API key; nothing stored. The owner's text goes to the configured LLM provider (same as calls).
Throttle stops cost abuse. Output is shown in form fields (text, not HTML).

## 6. Scale

One LLM request per press, throttled. None else.

## 7. Tests

Section 3.

## 8. Legal flag

NO.

## 9. Risks and open questions

The free Groq key's daily limit (memory: about 100 requests a day per model) is shared with calls.
