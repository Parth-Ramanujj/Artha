# Plan 003: Track SLA deadlines and breaches

| | |
|---|---|
| Status | APPROVED by owner on 2026-12-21 ("FUNC-01 do it", with the three answers below); implemented by Claude at the owner's request |
| Branch | `feat/deal-contact-link` (owner's choice: work on the current branch) |
| Base | `feat/deal-contact-link` at `5328845e` |
| Size | About one day: 1 migration, 1 new entity, the SLA service, 2 hooks, the SLA page |
| Legal flag | NO (see section 8) |

> Written for a reader with no context. Source: finding `FUNC-01` of the Support & Quality audit
> (`audit/support-quality/AUDIT_REPORT.md`, not in git): SLA policies can be saved, but nothing records
> an event or a breach, and the page invents numbers.

## 1. Goal and user outcome

- **Who**: a business that promised its customers a reply within N minutes and a solution within M.
- **Owner decisions (2026-12-21)**:
  1. Any reply from the business counts as the first response: a person, the AI, a workflow.
  2. The clock runs 24x7. There are no business hours yet.
  3. A breach creates a dashboard notification and a WhatsApp alert to the registered advisors.
- **How we will know it works**:
  1. With a 15/60 minute policy, a customer message answered after 5 minutes records
     "first response met, 5 min".
  2. A customer left unanswered for 15 minutes produces one breach event, one notification and one
     WhatsApp alert per advisor, once.
  3. Closing the chat records "resolution met" or "resolution breached" with the minutes.
  4. The SLA page shows real targets and times, `—` where there is none, and no compliance figure
     before the first event.

## 2. In scope / Out of scope

**In scope**: tickets, events, the minute check, the breach alert, the page's event table and
compliance figure, filtering events by the key's numbers.

**Out of scope**: business hours, `conditions` on a policy (stored, still ignored; the policy with the
lowest `priority`, then the oldest, applies), telling AI replies apart from people, pausing the clock
while a chat is Pending, SQL statistics for large volumes, deleting SLA rows with a business or person.

## 3. Design

- **Ticket** (`sla_tickets`, new): one per stretch of work on a chat. It starts with the first customer
  message when the chat has no open ticket, the chat is not Closed and the business has an enabled
  policy. It copies the policy's name and minutes, so a later edit does not change a running ticket.
  `openKey` holds the conversation id while the ticket is open and is unique, so two messages at the
  same moment cannot open two tickets; it is cleared when the ticket closes.
- **First response**: the first message from the business after the ticket started.
- **Resolution**: the chat is set to Closed. Pending does not end a ticket.
- **Events** (`sla_events`, existing): at most one first-response event and one resolution event per
  ticket, `*_met` or `*_breached`, with target and actual minutes. A breach found by the minute check
  is written at once with `actualMinutes` empty; the real minutes are filled in when the reply or the
  close comes.
- **Minute check**: every 60 seconds, open tickets past a deadline that has no breach yet, at most 200
  per run, businesses that are not deactivated. Each breach is claimed with an update that only
  succeeds once (`...BreachedAt IS NULL`), so restarts and overlapping runs alert once.
- **Ignored messages**: groups, chats of no business, and messages older than 2 hours (history
  replayed after a reconnect must not open tickets that are already overdue).
- Events and tickets carry `sessionId`, so a key limited to some numbers sees only theirs.

## 4. Data model and API changes

- Migration `1793400000000-AddSlaTickets`: table `sla_tickets` (id, businessId, sessionId,
  conversationId, openKey unique nullable, policyId, policyName, firstResponseMinutes,
  resolutionMinutes, startedAt, firstResponseDueAt, resolutionDueAt, firstRespondedAt, resolvedAt,
  firstResponseBreachedAt, resolutionBreachedAt, createdAt; index on businessId); columns
  `sla_events.sessionId` and `sla_events.ticketId` (nullable). `down` removes them.
- API: no new route. `GET /sla/stats` now gives `complianceRate: null` and `total` = met + breached
  when there is nothing to measure (it said 100). `GET /sla/events` and `/sla/stats` follow the key's
  number limit.

## 5. Security

The business comes from the conversation, never from a message. No new input from users. The advisor
alert names the customer as the chat does; it goes only to advisors the business registered.

## 6. Scale

Per message: one lookup by the unique `openKey`, and on the first customer message one policy lookup.
The minute check reads at most 200 tickets. One process runs the check (PROJECT.md risk 5).

## 7. Tests

`src/modules/conversation/sla-tracking.spec.ts` on SQLite: start, met, late reply, breach alerted once,
close met and breached, reopen starts a new ticket, no policy, disabled policy, priority order,
group, old message, closed chat (a bare rating reply), two messages at once, suspended business,
policy edited during a ticket, stats and number limit. Migration spec. Checked on Postgres (PGlite)
before release.

## 8. Legal flag

NO. Only times and ids are stored; the alert reuses the advisor alerts the business set up.

## 9. Risks

- Automatic messages (a campaign, a follow-up) sent during a ticket count as the first response,
  as decided.
- A night message breaches in the morning (24x7, as decided).
- One server only; a second one would alert twice. Same as the other timers.
