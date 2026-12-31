# Plan 029: Call lists - upload number, name and business, track every call, and AI-call the list

| | |
|---|---|
| Status | APPROVED by owner on 2026-12-31 |
| Branch | `feature/015-sim-phone` (the SIM phone work continues on its own branch; owner asked for one branch) |
| Base | `feature/015-sim-phone` at `9331507f` |
| Size | about 7 hours of work |
| Legal flag | YES (section 8) |

> The implementer has not seen the planning conversation. Everything needed is in this file,
> `docs/pipeline/PROJECT.md` and the code. Plans 030 (phone app) and 031 (AI script button) build on this one.

## 1. Goal and user outcome

- **Who**: a business owner who sells by phone (for example Artha itself, calling shop owners).
- **What they can do afterwards**: upload an .xlsx or .csv list of people (mobile number, name, their business, and
  optionally a description of that business). Artha keeps it as a **call list**, separate from Contacts (owner's
  decision, 2026-12-31). Each person on the list shows a status that follows every call made to them (AI call or a call
  from the paired phone), the last summary, the lead score and the next follow-up. With one button the list is
  called by the AI agent, and the agent talks to each person about their own business.
- **Why now**: the owner wants to call lists of shop owners with AI from the SIM phone and see everything in one place.
- **How we will know it works**:
  1. Uploading a .csv with columns `Mobile, Name, Business, Description` creates a list with one row per valid
     number; a file without a Business or Description column also works.
  2. "AI call this list" queues one AI call per row that is not opted out; each call's briefing names the person's
     business and description.
  3. After an AI call is analysed, the row shows the outcome as status, the summary, the score and the next step.
  4. After a call from the paired phone with a note (plan's `callNote` / dashboard reply), the row shows that note.
  5. Deleting a list deletes its rows; `POST ai-calling/calls/delete-number` also removes the number from every list.

## 2. In scope / Out of scope

**In scope**
- Two new tables, a migration, entities, a service and routes under `ai-calling/lists`.
- Reading `business` and `description` columns in the existing upload parser.
- Per-call briefing for list calls (the `briefing` column of `ai_calls` already exists).
- Status updates on list rows from AI call analysis and from SIM call replies.
- A "Lists" view in the dashboard's AI Calling page (`lists` tab) that shows saved lists and their rows.

**Out of scope** (do not build)
- Merging list rows into Contacts or Leads (a positive call still makes a lead, as today).
- The phone app screens (plan 030) and the AI script button (plan 031).
- Editing a row's number; scheduling a list for later; more than one agent per list run.

## 3. Tasks

### Task 1: read business and description columns
- **Files**: `src/modules/ai-calling/contacts.ts` (`CallContact`, `contactsFromRows`, the header regexes next to
  `PHONE_HEADERS` and `NAME_HEADERS`), `src/modules/ai-calling/contacts.spec.ts` if it exists, otherwise add cases to
  `ai-calling-units.spec.ts`.
- **Change**: `CallContact` gains `company?: string | null` and `about?: string | null`. Add
  `COMPANY_HEADERS = /^(business|company|shop|firm|business name|company name|dukan|dhandho|વ્યવસાય|ધંધો|दुकान|व्यवसाय)$/i`
  and `ABOUT_HEADERS = /^(description|about|details|notes?|business description|વિગત|विवरण)$/i`. When the header row has
  them, read those columns (trim; company max 120 chars, about max 500). With no header row both stay null. The name
  column must not match a business header ("Business Name" is company, not name: test `COMPANY_HEADERS` first and
  exclude that column from `nameCol`).
- **Done-check**: `npx jest src/modules/ai-calling` passes, with a case for each header language and for a file
  without these columns.

### Task 2: tables and entities
- **Files**: new `src/modules/ai-calling/entities/call-list.entity.ts`, new
  `src/modules/ai-calling/entities/call-list-contact.entity.ts`, new migration
  `src/database/migrations/1794550000000-AddCallLists.ts`, `src/modules/ai-calling/ai-calling.module.ts`
  (`TypeOrmModule.forFeature([...], 'data')`), new `src/database/add-call-lists.spec.ts`.
- **Change**: see section 4. Entities are found by the glob in `src/database/data-source.ts` (ai-calling is already
  globbed: check; add it if not). The migration uses `portableTable` and is idempotent (`hasTable` checks).
- **Pattern to copy**: `src/database/migrations/1794500000000-AddSimPhone.ts` and `src/database/add-sim-phone.spec.ts`.
- **Done-check**: `npx jest src/database/add-call-lists.spec.ts` (up twice, down, on SQLite) passes.

### Task 3: list service and routes
- **Files**: new `src/modules/ai-calling/call-lists.service.ts`, new `src/modules/ai-calling/call-lists.controller.ts`
  (or routes added to `ai-calling.controller.ts` under the `// ── lists ──` heading; prefer a new controller with the
  same guards and `businessId()` helper), DTOs in `src/modules/ai-calling/dto/ai-calling.dto.ts`,
  `ai-calling.module.ts`, new `src/modules/ai-calling/call-lists.spec.ts`.
- **Change** (all routes need `aiCalling` feature like the other AI Calling routes; writes need
  `@RequireRole(ApiKeyRole.OPERATOR)`):
  - `POST ai-calling/lists` multipart (`file`, `name`): parse with `parseContactsFile`, save a `call_lists` row and its
    contacts (deduplicated by E.164 number within the list). Max 5,000 rows per list (`MAX_BATCH_CONTACTS` if it is
    that value; check). Returns `{ list, added, invalid, duplicates, notRead }`.
  - `GET ai-calling/lists`: the business's lists, newest first, each with counts by status. Paginated (`page`,
    `limit` max 100).
  - `GET ai-calling/lists/:id/contacts?status=&q=&page=&limit=`: rows of one list; `q` matches name, company or
    number. Max 100 a page.
  - `PATCH ai-calling/lists/:id/contacts/:contactId` body `{ status?, notes? }`: the person on the dashboard changes a
    status by hand or writes a note.
  - `POST ai-calling/lists/:id/call` body `{ agentId?, consentConfirmed: true, only?: 'new' | 'not_done' }`: makes an
    `AiCallBatch` through `AiCallingService.createBatch` with the rows to call (`new`: status `new`; `not_done`: status
    `new`, `no_answer` or `callback`). Each contact carries a briefing built by `listBriefing(company, about)`:
    `This person runs: <company>. About their business: <about>. Talk about how we can help this kind of business.`
    (only the parts that exist; null when both are empty). Rows that were queued get status `calling` and
    `batchId`. Returns the batch.
  - `DELETE ai-calling/lists/:id`: deletes the list and its rows.
  - `createBatch` in `ai-calling.service.ts`: `CallContact` now may carry `briefing`; copy it to the `AiCall` row it
    creates (field `briefing`). Keep every existing check (opt-out, busy, consent in the DTO).
- **Done-check**: `npx jest src/modules/ai-calling` passes, with tests for: upload creates rows; another business
  cannot read, change, call or delete the list (404); call queues only non-opted-out rows with their briefings.

### Task 4: status follows the calls
- **Files**: `src/modules/ai-calling/call-outcome.service.ts` (`process`, after the call is saved),
  `src/modules/sim-phone/sim-phone.service.ts` (`saveReply`, and `finish` for unanswered calls),
  `call-lists.service.ts` (`recordCall`), `ai-calling.service.ts` (`eraseCalls` / delete-number path).
- **Change**: `CallListsService.recordCall(businessId, phone, update)` updates every row of the business with that
  E.164 number: `status` (from the AI outcome or the SIM reply: `interested`, `callback`, `not_interested`,
  `wrong_number`, `do_not_call`; an AI call with `no_conversation`, or a SIM call not answered, sets `no_answer` only
  when the row is `new` or `calling`), `lastCallAt`, `lastSummary` (AI summary or SIM note), `nextStep`, `score`,
  `temperature`, `leadId`, `calls = calls + 1`. Never move a row out of `do_not_call`. Delete-number also deletes the
  number from `call_list_contacts`.
- **Done-check**: tests: an analysed AI call updates the row; a SIM reply updates it; `do_not_call` sticks.

### Task 5: dashboard Lists view
- **Files**: `dashboard/src/components/ai-calling/BatchesTab.tsx` (the `lists` tab today), `dashboard/src/services/api.ts`,
  14 locale files under `aiCalling.lists`, `dashboard/src/components/ai-calling/BatchesTab.test.tsx` (new or extend).
- **Change**: on top of the tab, "Saved lists": upload (file + list name), a table of lists with counts by status,
  and for the opened list a table of rows (name, business, number, status pill, score, last summary, next step,
  last call time) with a status filter and search, a "Call with AI" button (agent picker, the existing consent
  checkbox and its text) and "Delete list". The existing one-off upload stays as it is below.
- **Done-check**: `cd dashboard; npm run lint; npm run typecheck; npm test` pass.

### Task 6: docs and OpenAPI
- `npm run openapi:export`; a short section in `docs/pipeline/PROJECT.md` data model list; report
  `docs/pipeline/reports/029-impl.md`.

## 4. Data model and API changes

Database: data.

`call_lists`: `id` uuid pk; `businessId` varchar(36) not null, index; `name` varchar(150) not null;
`source` varchar(10) not null default `'dashboard'` (`dashboard` | `phone`); `createdAt` datetime default now.

`call_list_contacts`: `id` uuid pk; `businessId` varchar(36) not null; `listId` varchar(36) not null;
`phone` varchar(20) not null (E.164); `name` varchar(120) null; `company` varchar(120) null; `about` varchar(500)
null; `status` varchar(16) not null default `'new'` (`new`, `calling`, `no_answer`, `interested`, `callback`,
`not_interested`, `wrong_number`, `do_not_call`); `score` integer null; `temperature` varchar(10) null;
`lastSummary` text null; `nextStep` text null; `notes` text null; `calls` integer not null default 0;
`lastCallAt` datetime null; `batchId` varchar(36) null; `leadId` varchar(36) null; `createdAt` default now;
`updatedAt` default now (entity `@UpdateDateColumn`).
Indexes: unique (`listId`, `phone`); (`businessId`, `phone`); (`listId`, `status`).

Rollback: `down` drops both tables; list data is lost (calls, leads and summaries stay in `ai_calls`).

API: section 3, task 3. Errors: 400 with `message` for a bad file or no valid numbers; 404 for a list of another
business.

## 5. Security

- Every route reads `businessId` from the API key like the other AI Calling routes and filters every query by it,
  including `PATCH` and `DELETE` by both `listId` and `contactId`.
- Viewer keys may read only. Upload size 5 MB (the existing `MAX_UPLOAD_BYTES`), .xlsx/.csv only (the parser already
  refuses others). Status in `PATCH` is checked against the list above; notes max 1000 chars.
- Personal data: names, numbers and business descriptions of third parties. Not logged (log only list id and counts).
- Abuse: AI-calling a bought list. The consent checkbox (`consentConfirmed: true`) is required for every `call`, as
  for batches, and the log line that records the API key (copy from `createBatch` in the controller) stays.

## 6. Scale

- Rows per list up to 5,000; saved in chunks of 200 in one transaction (copy `createBatch`).
- `recordCall` runs once per call: one indexed update on (`businessId`, `phone`).
- Lists and rows are paginated. Counts by status: one `GROUP BY` per page of lists.

## 7. Tests

Units in `call-lists.spec.ts`, parser cases, migration spec. `npx jest --maxWorkers=4` must stay at the known baseline
(the CRLF failures of `feature-flags.spec.ts` on Windows are known).

## 8. Legal flag

YES. Calling people from an uploaded list with an AI voice. Kept: consent confirmation per run, opt-out (DND) skip,
"do not call" sticks on the row. Not done: checking the national DND register (TRAI). Privacy policy and data map
must mention call lists (owner/lawyer).

## 9. Risks and open questions

- A number on two lists updates both rows: intended.
- `company` header words in Gujarati/Hindi are a best guess; more can be added later.
