# Plan 004: Import old WhatsApp phone chats and read them like WhatsApp

| | |
|---|---|
| Status | APPROVED by owner on 2026-12-22 |
| Branch | `feature/004-old-chat-archive` |
| Base | `feat/deal-contact-link` at `84475486` (the reviewer diffs against this) |
| Size | About one day: 1 migration, 2 entities, a parser, 1 controller (5 routes), 1 dashboard page, 1 erase-person step |
| Legal flag | YES (see section 8) |

> The implementer has not seen the planning conversation. Everything needed is in this file,
> `docs/pipeline/PROJECT.md` and the code. Name exact files, functions and values. Leave no
> design choice open. If a fact is not confirmed, write "TODO: confirm" and say who confirms it.

## 1. Goal and user outcome

- **Who**: the owner (and any business on Artha) whose WhatsApp number was used in the
  WhatsApp Business **phone app**. The owner must delete the phone app account to move the
  number fully to the Cloud API, and the phone chats would be lost. Chats that Artha already
  stored (table `messages`) are NOT lost by that and are NOT part of this plan.
- **What they can do afterwards**: on the phone, export each chat with WhatsApp's own
  "Export chat" (a `.txt`, or a `.zip` holding `_chat.txt`), upload it on a new dashboard page
  **Old chats**, and read it there per contact, with bubbles like WhatsApp (their own messages
  on the right, the other person's on the left, dates between days). Imports are saved in the
  database and stay until the user deletes them.
- **Why now**: the owner asked on 2026-12-22. An Excel export was hard to read, and the
  phone account will be deleted.
- **How we will know it works**:
  1. Uploading `src/modules/chat-archive/__fixtures__/android-dmy.txt` on the page shows a new
     chat in the list with the right message count, and opening it shows the bubbles in order.
  2. After choosing "I am: <name>", that author's messages move to the right.
  3. A `.zip` with `_chat.txt` inside imports the same as the `.txt`.
  4. A key of business A gets 404 for an archive id of business B.
  5. `npx jest src/modules/chat-archive` passes; dashboard typecheck, lint and build pass.

## 2. In scope / Out of scope

**In scope**
- Parser for WhatsApp "Export chat" text, Android and iPhone formats, 12 h and 24 h time,
  day-first and month-first dates, multi-line messages, system lines, media placeholders.
- Upload of `.txt` or `.zip` (only the chat text inside the zip is read).
- Saving each import as one archive plus its messages, per business.
- List, read (paged), set "I am" and the contact's number, delete.
- Dashboard page **Old chats** with import button, chat list with search, WhatsApp-style view.
- erase-person (`src/modules/privacy`) also deletes archives of that person's number.

**Out of scope** (do not build, even if it looks easy)
- Media files (photos, voice notes, documents) from the zip. Show only the file name.
- Importing into the live `messages` table or the Chats page. Archives stay separate.
- Importing Artha's own Excel export.
- Editing messages, replying, forwarding, or sending anything from an archive.
- Google Drive / iCloud WhatsApp backups (encrypted, not readable).
- Translating the page text into the 14 locales (only the menu label is translated; page text
  is English inline, like `dashboard/src/pages/WhatsAppLogs.tsx`).
- Mobile app.

## 3. Tasks

Small and ordered. Each task leaves lint, typecheck and tests passing.

### Task 1: Parser (pure function) with tests
- **Files to touch**: `src/modules/chat-archive/whatsapp-export-parser.ts` (new),
  `src/modules/chat-archive/whatsapp-export-parser.spec.ts` (new),
  `src/modules/chat-archive/__fixtures__/android-dmy.txt`, `android-mdy-12h.txt`,
  `iphone.txt` (new, made-up names and numbers only, about 15 lines each).
- **Change**: export
  ```ts
  export interface ParsedLine { seq: number; sentAt: Date | null; author: string | null; body: string; mediaName: string | null; isSystem: boolean }
  export interface ParsedChat { messages: ParsedLine[]; authors: string[] }
  export function parseWhatsAppExport(text: string): ParsedChat
  export function chatNameFromFile(fileName: string): string
  export function phoneFromName(name: string): string | null
  ```
  Rules, in this order:
  1. Remove a leading BOM. Delete the characters U+200E, U+200F and U+202A to U+202E. Replace
     U+202F and U+00A0 with a normal space. Split on `\r?\n`.
  2. A line starts a new message when it matches one of:
     - Android: `^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4}),? (\d{1,2}):(\d{2})(?::(\d{2}))? ?([AaPp]\.? ?[Mm]\.?)? - (.*)$`
     - iPhone: `^\[(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4}),? (\d{1,2}):(\d{2})(?::(\d{2}))? ?([AaPp]\.? ?[Mm]\.?)?\] (.*)$`
  3. In the rest of a starting line, `^([^:]{1,100}): (.*)$` gives `author` and `body`.
     Otherwise the line is a system line: `author = null`, `isSystem = true`, body = rest.
  4. A line that does not start a message is appended to the previous message's body with
     `\n`. Lines before the first message are dropped.
  5. Date order is decided once per file: if any first number is over 12, day-first; else if
     any second number is over 12, month-first; else day-first (India). A 2-digit year is
     2000 + year. With AM/PM, 12 AM is hour 0 and 12 PM is hour 12.
  6. The export has no time zone. Read times as India time:
     `new Date(Date.UTC(y, m - 1, d, h, min, s) - 330 * 60_000)`. An impossible date (month 13,
     day 32) gives `sentAt = null` and keeps the message.
  7. `mediaName`: the first match of `([\w-]+\.(?:jpe?g|png|webp|gif|mp4|3gp|opus|ogg|mp3|m4a|aac|pdf|docx?|xlsx?|pptx?|vcf|txt|zip))`
     in a body that also contains `(file attached)` or `<attached:`; otherwise `null`.
     `<Media omitted>` keeps `mediaName = null` and the body as is.
  8. `body` is cut to 10,000 characters, `author` to 100. `seq` counts from 1 in file order.
  9. `authors`: the distinct non-null authors in order of first appearance.
  10. Throw `BadRequestException('This does not look like a WhatsApp chat export')` when no
      line starts a message, and `BadRequestException('Too many messages in one file (max 200,000)')`
      over 200,000 messages.
  - `chatNameFromFile`: strip folders and the `.txt`/`.zip` extension; if it matches
    `^WhatsApp Chat (?:with |- )(.+)$` (case-insensitive) return the captured name; else the
    stripped name; cut to 200 characters; `'Chat'` when empty.
  - `phoneFromName`: remove spaces, `-`, `(`, `)` and a leading `+`; if what is left is 10 to
    15 digits return it, with `91` put in front of a 10-digit number; else `null`.
- **Pattern to copy**: pure functions with a spec beside them, like
  `src/modules/message-costs/delivery-errors.ts` and `src/modules/message/message-export.ts`.
- **Done-check**: `npx jest src/modules/chat-archive/whatsapp-export-parser.spec.ts` passes
  with the cases in section 7.

### Task 2: Entities and migration
- **Files to touch**: `src/modules/chat-archive/entities/chat-archive.entity.ts`,
  `src/modules/chat-archive/entities/chat-archive-message.entity.ts` (new),
  `src/database/migrations/1793730000000-AddChatArchives.ts` (new), `src/app.module.ts` (add
  `__dirname + '/modules/chat-archive/**/*.entity{.ts,.js}'` to the data `entities` list,
  next to the `whatsapp-logs` line) and `src/database/data-source.ts` (add
  `sourceGlob('..', 'modules', 'chat-archive', '**', '*.entity{.ts,.js}')` to `dataEntities`).
- **Change**: columns exactly as in section 4. Entity date columns use
  `dateColumnType()` with `DateTransformer`; `authors` uses `jsonColumnType()`.
- **Pattern to copy**: entity `src/modules/conversation/entities/sla-event.entity.ts`;
  migration `src/database/migrations/1793400000000-AddSlaTickets.ts` (`portableTable`,
  `hasTable` guard, `down` drops the tables).
- **Done-check**: `npx tsc --noEmit -p tsconfig.json` passes. A migration spec
  `src/database/add-chat-archives.spec.ts` (copy `src/database/add-growth.spec.ts`) runs
  `up` and `down` on in-memory SQLite and passes.

### Task 3: Service
- **Files to touch**: `src/modules/chat-archive/chat-archive.service.ts`,
  `src/modules/chat-archive/chat-archive.service.spec.ts` (new).
- **Change**: `@Injectable() ChatArchiveService` with the `data` repositories of both
  entities and the `data` `DataSource`:
  - `importFile(businessId, file: { buffer: Buffer; originalname: string })`:
    - `.zip` (by name, case-insensitive): open with `adm-zip`; pick the entry named
      `_chat.txt`, else the first entry ending in `.txt` (skip folders and names containing
      `..`); read it with `readEntryData(entry, 50 * 1024 * 1024)` (export that function
      from `src/modules/plugins/plugin-installer.ts`; do not copy it). No `.txt` inside, or a
      broken zip → `BadRequestException('No chat text (.txt) found in this zip')`.
    - `.txt`: the buffer as UTF-8. Over 50 MB → `BadRequestException('File too large')`.
    - Any other name → `BadRequestException('Upload the .txt or .zip from WhatsApp "Export chat"')`.
    - Parse (Task 1). `chatName = chatNameFromFile(originalname)`,
      `phone = phoneFromName(chatName)`.
    - Duplicate: if an archive of this business has the same `chatName`, `messageCount` and
      `firstAt`, throw `ConflictException('This chat was already imported')`.
    - In one transaction: insert the archive, then the messages in chunks of 500 with
      `manager.insert`. Return the archive (section 4 shape).
  - `list(businessId, { search?, limit = 50, offset = 0 })`: where `businessId`; `search`
    matches `chatName` or `phone` with `ILike` on Postgres / `Like` on SQLite (copy how
    another service in the repo does a portable case-insensitive search; if none, use `Like`
    with the term lower-cased on both sides via `LOWER()` in a query builder); order
    `lastAt DESC`, then `createdAt DESC`; returns `{ items, total }`; `limit` max 100.
  - `messages(businessId, id, { beforeSeq?, limit = 200 })`: first `findOne` the archive by
    `{ id, businessId }` or `NotFoundException('Chat not found')`. Then messages where
    `archiveId = id` and `seq < beforeSeq` (when given), order `seq DESC`, take `limit`
    (max 500), then reverse to ascending. Return `{ messages, olderFrom }` where `olderFrom`
    is the smallest `seq` returned when more exist below it, else `null`.
  - `update(businessId, id, { myName?, phone? })`: archive must belong to the business
    (else 404). `myName` must be `null` or one of `authors`, else
    `BadRequestException('Pick one of the names in this chat')`. Save and return the archive.
  - `remove(businessId, id)`: 404 check, then in one transaction delete messages by
    `archiveId`, then the archive.
- **Pattern to copy**: repository and transaction use in
  `src/modules/conversation/sla.service.ts`.
- **Done-check**: `npx jest src/modules/chat-archive` passes (cases in section 7).

### Task 4: Controller, DTOs, module, feature map
- **Files to touch**: `src/modules/chat-archive/chat-archive.controller.ts`,
  `src/modules/chat-archive/dto/chat-archive.dto.ts`,
  `src/modules/chat-archive/chat-archive.module.ts` (new); `src/app.module.ts` (import
  `ChatArchiveModule` next to `WhatsAppLogsModule`); `src/modules/auth/features.ts` (add
  `'chat-archives'` to `CORE_CONTROLLER_PATHS`, with a one-line comment "Old phone chats a
  business imported; not tied to a number"); `openapi.json` (regenerate).
- **Change**: `@Controller('chat-archives')`, `@RequireActiveBusiness()`,
  `@RequireUnscopedKey()` on the class (a key limited to some numbers cannot use it). The
  business id is `apiKey?.businessId ?? (await this.businessService.getOrCreateDefaultBusiness()).id`
  (same as `visibleSessionIds` in `src/modules/whatsapp-logs/whatsapp-logs.controller.ts`).
  Routes as in section 4. Upload uses
  `@UseInterceptors(FileInterceptor('file', { limits: { fileSize: 25 * 1024 * 1024 } }))`
  and `BadRequestException('Choose the .txt or .zip file')` when no file. `:id` uses
  `ParseUUIDPipe`. DTOs: `ListChatArchivesDto` (`search` optional string max 100, `limit`
  optional int 1-100, `offset` optional int ≥ 0, with `@Type(() => Number)`),
  `ArchiveMessagesDto` (`beforeSeq` optional int ≥ 1, `limit` optional int 1-500),
  `UpdateChatArchiveDto` (`myName` optional, `string | null`, max 100, `@ValidateIf(v => v.myName !== null)`;
  `phone` optional, `string | null`, `@Matches(/^\d{8,15}$/)` when not null).
- **Pattern to copy**: upload `src/modules/ai-calling/ai-calling.controller.ts` (line about 233,
  `previewUpload`); controller/business shape `src/modules/whatsapp-logs/whatsapp-logs.controller.ts`;
  module `src/modules/whatsapp-logs/whatsapp-logs.module.ts` (import `BusinessModule`).
- **Done-check**: `npx jest src/modules/auth` passes (the feature, role and route-fence coverage
  specs see the new controller); `npm run openapi:export` adds only the 5 routes and DTOs.

### Task 5: erase-person removes the person's archives
- **Files to touch**: `src/modules/privacy/person-erasure.service.ts`,
  `src/modules/privacy/person-erasure.spec.ts`, `src/modules/privacy/privacy.module.ts` if
  entities are registered there.
- **Change**: in `eraseIn`, when `phone` is known, find archives with
  `{ businessId (the same In(owners)), phone }`, delete their messages by `archiveId`, then
  the archives, and add `chatArchives: <count>` to the counts the method returns (follow how
  the other counts are named and returned). A person found only by name is not matched
  (archives without a number are left).
- **Pattern to copy**: the other `del(...)` steps in the same method.
- **Done-check**: `npx jest src/modules/privacy` passes with one new case: an archive with the
  person's phone is deleted, one with another phone and one of another business stay.

### Task 6: Dashboard page "Old chats"
- **Files to touch**: `dashboard/src/pages/OldChats.tsx`, `dashboard/src/pages/OldChats.css`
  (new); `dashboard/src/services/api.ts` (add `chatArchiveApi` and types);
  `dashboard/src/App.tsx` (lazy route `old-chats`, next to `sla`);
  `dashboard/src/components/Layout.tsx` (import `History` from `lucide-react`; nav item `{ to: '/old-chats', icon: History, key: 'oldChats' as const, adminOnly: false }`
  after `/chats` in `allNavItems`, and `'/old-chats'` after `'/chats'` in the `messaging`
  section paths); the 14 files in `dashboard/src/i18n/locales/` (`nav.oldChats`: en "Old
  chats", gu "Juna chats", hi "पुरानी चैट", others in their language).
  Do NOT add `/old-chats` to `ROUTE_FEATURE` (it is core).
- **Change**:
  - `chatArchiveApi`: `upload(file)` (FormData field `file`, POST, copy `pluginsApi.install`),
    `list(search, offset)`, `messages(id, beforeSeq?)`, `update(id, body)`, `remove(id)`.
  - Page root `<div className="old-chats-page">`; every CSS rule in `OldChats.css` starts with
    `.old-chats-page`.
  - Header (`PageHeader`): title "Old chats", subtitle "Chats exported from the WhatsApp phone
    app". An "Import chat" button opens a hidden `<input type="file" accept=".txt,.zip">`.
    Below it a short help line: "On the phone: open a chat → ⋮ → More → Export chat → Without
    media. Then import the file here. One chat per file." Errors show with `useToast`.
  - Left: search box and the list (chat name, number if any, message count, last date). Empty
    state: "No old chats yet. Import a chat exported from WhatsApp."
  - Right, when a chat is picked: top bar with the chat name; the number (click "Add number" /
    the number to edit, saves with `update`); a select "I am:" listing `authors` (saves
    `myName`); a Delete button that asks `window.confirm('Delete this old chat? This cannot be undone.')`.
  - Messages: a date line ("22 Dec 2026") when the day changes; system lines centered and
    grey; messages from `myName` right-aligned with a green bubble, others left with a white
    bubble (dark theme: use the same CSS variables `Chats.css` uses for bubbles); the author
    name above a left bubble when the chat has more than 2 authors; time (HH:MM) in the bubble
    corner; `mediaName` shown as "📎 <name> (file not imported)"; text keeps line breaks
    (`white-space: pre-wrap`). A "Load older messages" button at the top while `olderFrom` is
    not null. Opens scrolled to the bottom.
  - When `myName` is null, show a hint above the messages: "Choose who you are in 'I am' to put
    your messages on the right."
  - Data fetching with `@tanstack/react-query`, like `dashboard/src/pages/WhatsAppLogs.tsx`.
- **Pattern to copy**: `dashboard/src/pages/WhatsAppLogs.tsx` (query, toast, inline English
  text); bubble look from `dashboard/src/pages/Chats.css`; download/upload calls in
  `dashboard/src/services/api.ts`.
- **Done-check**: `cd dashboard && npm run typecheck && npm run lint && npm run build` pass;
  `node --experimental-strip-types --test src/i18n/locales.test.ts` passes; checked by hand
  as in section 7.

## 4. Data model and API changes

- **Entities** (data database):
  - `chat_archives`: `id` varchar(36) PK uuid; `businessId` varchar(36) not null, index;
    `chatName` varchar(200) not null; `phone` varchar(20) null; `myName` varchar(100) null;
    `fileName` varchar(255) not null; `messageCount` integer not null; `firstAt` datetime
    null; `lastAt` datetime null; `authors` text (simple-json array of strings) not null;
    `createdAt` datetime default CURRENT_TIMESTAMP. Index `IDX_chat_archives_business_last`
    on (`businessId`, `lastAt`).
  - `chat_archive_messages`: `id` varchar(36) PK uuid; `archiveId` varchar(36) not null;
    `businessId` varchar(36) not null; `seq` integer not null; `sentAt` datetime null;
    `author` varchar(100) null; `body` text not null; `mediaName` varchar(255) null;
    `isSystem` boolean not null default false. Unique index `UQ_chat_archive_messages_seq` on
    (`archiveId`, `seq`). No foreign keys (repo convention).
- **Migration**: `src/database/migrations/1793730000000-AddChatArchives.ts`. Creates both
  tables with `portableTable` (datetime becomes timestamp on PostgreSQL, uuid default
  `gen_random_uuid()`), guarded by `hasTable`. Check that `1793730000000` is still higher than
  every file in the folder when you start; if not, use the next free value above the highest.
- **Rollback**: `down` drops both tables. All imported old chats are lost.
- **API** (all under `/api`, JSON errors in Nest's shape `{ statusCode, message }`):
  - `POST /chat-archives` (multipart, field `file`), role OPERATOR → 201
    `{ id, chatName, phone, myName, fileName, messageCount, firstAt, lastAt, authors, createdAt }`.
    400 wrong file / not a chat / too many messages / too large; 409 duplicate; 413 over 25 MB
    (multer).
  - `GET /chat-archives?search=&limit=&offset=` → 200 `{ items: Archive[], total }`.
  - `GET /chat-archives/:id/messages?beforeSeq=&limit=` → 200
    `{ messages: { seq, sentAt, author, body, mediaName, isSystem }[], olderFrom: number | null }`; 404.
  - `PATCH /chat-archives/:id` body `{ myName?: string | null, phone?: string | null }`, role
    OPERATOR → 200 Archive; 400; 404.
  - `DELETE /chat-archives/:id`, role OPERATOR → 204; 404.
  - Regenerate `openapi.json` with `npm run openapi:export`.

## 5. Security

- **Authorization**: every route needs an API key (global `ApiKeyGuard`). Reads need any
  role; import, update and delete need OPERATOR. Every query filters by the caller's
  business id; an id of another business gives 404, never the data. Keys limited to some
  numbers (`allowedSessions`) are refused by `@RequireUnscopedKey()`, because archives are
  not tied to a number. Platform admin keys (no `businessId`) work on the default business,
  as in `whatsapp-logs`.
- **Input validation**: file size 25 MB (multer) and 50 MB after unzip (bounded
  `readEntryData`, protects against zip bombs); only `.txt`/`.zip`; at most 200,000 messages;
  body 10,000 and author 100 characters; DTOs as in Task 4 (unknown fields are already
  rejected globally). Zip entry names are never used as file paths; nothing is written to
  disk.
- **Secrets**: none.
- **Personal data**: stores third parties' messages, names and phone numbers from the phone
  export, in plain text like `messages`. Never log message bodies, names or numbers; log only
  archive id, business id and message count. Deleting an archive deletes its messages.
  erase-person removes archives of that person's number (Task 5).
- **Abuse cases**: big or many uploads filling the database. Limited by the sizes above and by
  OPERATOR role; the global throttler applies. The page renders text as text (React escapes),
  so a message containing HTML cannot run script; do not use `dangerouslySetInnerHTML`.

## 6. Scale

- **Queries**: list uses (`businessId`, `lastAt`); messages use the unique (`archiveId`,
  `seq`) index with `seq < beforeSeq ORDER BY seq DESC LIMIT n`. Delete by `archiveId` uses
  the same index.
- **Pagination**: list max 100 per page; messages max 500 per page.
- **Import**: one request parses the whole file in memory (≤ 50 MB text, ≤ 200,000 rows) and
  inserts in chunks of 500 in one transaction. A 200,000-message import takes some seconds
  and blocks one request; acceptable for a rare, manual action.
- **At 100x**: many large imports at once would load memory and the database. Acceptable for
  now; move parsing to the queue if imports become common.

## 7. Tests

- `whatsapp-export-parser.spec.ts`:
  - Android day-first 24 h (`31/12/2024, 21:41 - Asha: Hi`), month-first 12 h with U+202F
    before `PM` (`12/31/24, 9:41 PM - …`), iPhone (`[31/12/24, 9:41:05 PM] Asha: Hi`), each
    giving the right `sentAt` in UTC (India time minus 5:30).
  - Multi-line message joined with `\n`; system line (`Messages and calls are end-to-end
    encrypted…`) has `isSystem` and no author; a body containing `: ` keeps everything after
    the first `: ` (`Asha: time: 5pm` → body `time: 5pm`).
  - `IMG-20241231-WA0001.jpg (file attached)` → `mediaName`; `<Media omitted>` → null.
  - Ambiguous file (all numbers ≤ 12) reads day-first.
  - Impossible date → `sentAt` null, message kept.
  - Not a chat → 400 text; 200,001 messages → 400 text (build the text in the test).
  - `chatNameFromFile('WhatsApp Chat with Asha.txt')` → `Asha`;
    `phoneFromName('+91 98765 43210')` → `919876543210`; `phoneFromName('9876543210')` →
    `919876543210`; `phoneFromName('Asha')` → null.
- `chat-archive.service.spec.ts` (in-memory SQLite DataSource with the two entities, like
  `src/database/add-growth.spec.ts`):
  - import `.txt` saves archive and messages; import a zip built in the test with `adm-zip`
    holding `_chat.txt`; zip without `.txt` → 400; `.pdf` name → 400; duplicate → 409.
  - list of business A does not show business B; search by name and by number.
  - messages paging: 450 messages, first call returns 200 with `olderFrom` 251, second with
    `beforeSeq: 251` returns 200, third returns 50 with `olderFrom` null.
  - messages/update/remove with an id of another business → 404.
  - update `myName` not in `authors` → 400; `null` clears it.
  - remove deletes the messages too.
- `src/database/add-chat-archives.spec.ts`: `up` then `down` on SQLite.
- `src/modules/privacy/person-erasure.spec.ts`: case from Task 5.
- **By hand** (local, with `AUTO_START_SESSIONS=false`, see PROJECT.md 5.2, never against
  production): import the three fixtures and one zip, check bubbles, dates, "I am", number
  edit, load older, delete; dark mode; a 20,000-line made-up file imports and scrolls.

## 8. Legal flag

YES. It adds a new store of personal data: third parties' WhatsApp messages, names and
numbers taken from the phone export, kept until the business deletes them. No payment and no
new third-party service. Add it to `docs/legal/data-map.md` when `/legal` runs, and say in the
privacy policy that a business may import its own old chats. Run `/legal` before releasing to
customers other than the owner.

## 9. Risks and open questions

- **Risk: export formats vary** by phone language and settings. The plan covers Android and
  iPhone in English-style formats with `/`, `.` or `-` dates. Other languages may write
  "AM/PM" in their own words, so 12-hour times in those languages may read wrongly. The parser
  then still keeps the text (worst case wrong hour). Limit: fixtures for the 3 known formats.
- **Risk: wrong side for "me"**: the export does not mark the owner's own messages. The user
  picks "I am" once per chat. Until then all bubbles are on the left.
- **Risk: time zone**: times are read as India time. A business abroad sees shifted times.
  Acceptable for the current users (India).
- **Risk: privacy**: old chats of people who never used Artha now sit on the server. Covered
  by erase-person by number and by delete; see section 8.
- **Open question (owner, not blocking)**: should imported chats also appear inside the normal
  Chats page later? Not in this plan.
- **Open question (owner, not blocking)**: one chat per file means many uploads for many
  chats. A multi-file upload (several `.txt`/`.zip` at once) is a small follow-up if wanted.
