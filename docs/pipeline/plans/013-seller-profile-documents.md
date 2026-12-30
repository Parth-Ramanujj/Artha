# Plan 013: Seller Hub, part 2: business details, paper records and readiness

| | |
|---|---|
| Status | APPROVED (owner, 2026-12-29: "tuj badhu kari de"). Built by Claude, not Antigravity, on the branch `feature/012-seller-hub-onboarding` together with the other Seller Hub plans |
| Branch | `feature/012-seller-hub-onboarding`, together with the other Seller Hub plans |
| Base | `origin/feat/deal-contact-link` at `f6d92210` (the reviewer diffs against this) |
| Size | about 7 hours of work |
| Legal flag | YES (see section 8) |

> The implementer has not seen the planning conversation. Everything needed is in this file,
> `docs/pipeline/PROJECT.md` and the code. Name exact files, functions and values. Leave no
> design choice open. If a fact is not confirmed, write "TODO: confirm" and say who confirms it.

Start only when `src/modules/seller-hub` (plan 012) exists on the base branch. The roadmap is
`docs/seller-hub/PLAN.md`. Line numbers below are from `f6d92210` and may have moved.

## 1. Goal and user outcome

- **Who**: businesses with the feature `sellerHub`, and the super admin for the Default business.
- **What they can do afterwards**: write their business details once (GSTIN, PAN, bank, addresses),
  record each paper with its number and expiry date, and see for every marketplace **what is ready and
  what is missing**. Seller Hub shows a warning above its tabs from 30 days before a paper expires.
  Keys that also have the feature `conversations` get an entry in Notifications 30 days before, 7 days
  before, and after.
- **Why now**: every marketplace asks for the same papers again. A missing or expired paper is what
  stops an application.
- **How we will know it works**:
  1. A wrong GSTIN (`27AAPFU0939F1ZO`) is refused with a clear text; `27AAPFU0939F1ZV` is saved.
  2. With GSTIN, bank and pickup address saved, Amazon India shows "Papers 100%". A marketplace that
     also needs a brand letter shows what is missing.
  3. A paper that expires in 20 days shows a warning above the tabs, and gives one notification, not
     one an hour.
  4. Another business sees none of this.

## 2. In scope / Out of scope

**In scope**
- Tables `seller_profiles` and `seller_documents`, with routes, checks and erasure.
- Readiness per marketplace, computed from the `requirements` that plan 012 stores.
- Expiry warnings in Seller Hub and notifications inside Artha.
- Two new tabs, "Business details" and "Documents"; readiness on the Onboarding tab.
- One section in the public privacy policy.

**Out of scope** (do not build, even if it looks easy)
- **Uploading files**: plan 020. A record means "we have this paper".
- **Aadhaar**, in any form: no document type, no field (section 8 says why).
- **The full bank account number.** We keep the holder, the IFSC and the last 4 digits: enough to know
  which account was used, and nothing that has to be encrypted. The person has the number on the
  cheque they give to the marketplace.
- Checking a GSTIN, PAN or bank account with a government or bank service. We check the format.
- Expiry messages by WhatsApp or email.
- More than one legal entity per business.

## 3. Tasks

Small and ordered. Each task leaves lint, typecheck and tests passing.

### Task 1: Checks for Indian business numbers
- **Files to touch**: `src/modules/seller-hub/seller-validators.ts` (new) and
  `seller-validators.spec.ts` (new).
- **Change**: pure functions; the caller passes text already trimmed and upper-cased.
  - `isGstin(v: string): boolean`: the regex `GSTIN` exported by
    `src/modules/wa-business/invoice-pdf.ts` **and** the check character: map `0-9` to 0-9 and
    `A-Z` to 10-35; multiply the first 14 values by 1, 2, 1, 2, … from the left; for each product add
    `Math.floor(p / 36) + (p % 36)`; the check value is `(36 - (sum % 36)) % 36`, mapped back to a
    character, and must equal character 15. Do not limit the state code.
  - `isPan(v)`: `/^[A-Z]{3}[ABCFGHJLPT][A-Z]\d{4}[A-Z]$/`.
  - `isIfsc(v)`: `/^[A-Z]{4}0[A-Z0-9]{6}$/`.
  - `isFssai(v)`: `/^[12]\d{13}$/`.
  - `looksLikeAadhaar(v)`: true when `v` without spaces and dashes is exactly 12 digits.
- **Done-check**: `npx jest src/modules/seller-hub/seller-validators.spec.ts` with: valid
  `27AAPFU0939F1ZV` and `29AAICP2912R1ZR`; invalid `27AAPFU0939F1ZO`, an empty text, 14 characters;
  one valid and one invalid PAN, IFSC and FSSAI; `1234 5678 9012` looks like Aadhaar.

### Task 2: Tables, entities, migration, erasure
- **Files to touch**: `src/modules/seller-hub/entities/seller-profile.entity.ts` (new),
  `src/modules/seller-hub/entities/seller-document.entity.ts` (new),
  `src/database/migrations/1794100000000-AddSellerDocuments.ts` (new) and its spec in
  `src/database/migrations/__tests__/`, `src/modules/business/business-erasure.ts`.
- **Change**: columns in section 4. The entity folder is already registered by plan 012. Add
  `'seller_documents'` and `'seller_profiles'` to `ERASED_TABLES`, in alphabetical order.
- **Pattern to copy**: the migration, its spec and the entities of plan 012.
- **Done-check**: `npx jest src/modules/business src/database`.

### Task 3: Business details
- **Files to touch**: `src/modules/seller-hub/seller-profile.service.ts` (new) and its spec,
  `src/modules/seller-hub/dto/seller-profile.dto.ts` (new), `seller-hub.controller.ts`,
  `seller-hub.module.ts`.
- **Change**:
  - `SaveSellerProfileDto`. Every field is optional and may be `null`: left out keeps its value, `null`
    clears it. Every text is trimmed in `@Transform` (only when the value is a string) and an empty
    text becomes `null`, before the checks run. `gstin`, `enrolmentId`, `pan`, `bankIfsc` are also
    upper-cased and lose spaces; `phone` loses spaces.
    Every DTO field, those of an address too, has `@ApiProperty` or `@ApiPropertyOptional`;
    nullable texts use `@ApiPropertyOptional({ type: String, nullable: true, maxLength: … })` as in
    `src/modules/conversation/dto/deal.dto.ts`. Without `type: String` the API guide shows an object.
    - `legalName` max 150, `brandName` max 100, `trademarkNo` max 40, `bankHolder` max 150
    - `businessType` one of `proprietor`, `partnership`, `llp`, `company`, `huf`, `trust`, `other`
    - `gstin` max 15, `enrolmentId` max 30 (no format check: the format is not published), `pan` max
      10, `bankIfsc` max 11, `bankLast4` `^\d{4}$`
    - `email` `@IsEmail()`, max 200; `phone` `^\+?\d{10,15}$`
    - `addresses`: at most 20 of `{ kind: 'registered' | 'pickup' | 'apob', line1 (1-200), line2?
      (max 200), city (1-80), state (1-60), pincode (^[1-9]\d{5}$) }`, `@ValidateNested`. `apob` is an
      extra warehouse on the GST registration (additional place of business). `addresses: null` is
      saved as `[]`.
  - `SellerProfileService`
    - `get(businessId): Promise<SellerProfile>`: the row, or an unsaved row with every field `null` and
      `addresses: []`.
    - `save(businessId, dto): Promise<SellerProfile>`: merge into the row, then check the merged row:
      `BadRequestException` with `This GSTIN is not valid. Check all 15 characters.`,
      `This PAN is not valid.`, `This IFSC is not valid.`, or
      `The PAN does not match the GSTIN. Characters 3 to 12 of the GSTIN are the PAN.` When two first
      saves race, catch `isUniqueConstraintError`, read the row again and save once more, as
      `saveChannel` does.
  - Routes in `SellerHubController`, both `OPERATOR`: `GET profile`, `PUT profile`. Both set
    `Cache-Control: no-store`.
- **Done-check**: `npx jest src/modules/seller-hub/seller-profile.service.spec.ts` (section 7).

### Task 4: Paper records
- **Files to touch**: `src/modules/seller-hub/seller-documents.service.ts` (new) and its spec,
  `src/modules/seller-hub/dto/seller-document.dto.ts` (new),
  `src/modules/seller-hub/seller-platforms.ts`, `seller-hub.controller.ts`, `seller-hub.module.ts`.
- **Change**:
  - `DOCUMENT_TYPES` in `seller-platforms.ts`: every entry of `REQUIREMENT_KEYS` except `gstin`,
    `gstin_or_enrolment`, `pan`, `bank`, `pickup_address`.
  - `SaveSellerDocumentDto`: `type` `@IsIn(DOCUMENT_TYPES)`; `label` max 100, `number` max 60,
    `notes` max 500, `expiresOn` a date as in plan 012. All but `type` are optional and may be `null`.
    API documentation decorators as in Task 3.
  - `SellerDocumentsService`
    - `list(businessId)`: `{ items }`, ordered by `type`, then `createdAt`.
    - `create`: at most 50 per business, else
      `BadRequestException('You can keep 50 documents. Delete one first.')`.
    - `update`: a field that is left out keeps its value and `null` clears it. `label`, `number` and
      `notes` are trimmed and an empty one becomes `null` (also in `create`). An empty `expiresOn` is
      refused with 400, as in plan 012. `notifiedStage` becomes `null` only when `expiresOn` was sent and differs from the saved
      date.
    - `remove`.
    - Create and update, checked on the merged row just before saving (so that changing only `type` is
      checked against the saved number): type `fssai` with a number that fails `isFssai` →
      `This FSSAI number is not valid. It has 14 digits and starts with 1 or 2.` Type `id_proof`,
      `address_proof` or `other` with a number that `looksLikeAadhaar` →
      `Do not save an Aadhaar number here. Use another ID, such as a passport or driving licence.` (A
      12-digit customer number of a bill is refused too; the field may stay empty.)
    - Every lookup is by `{ id, businessId }`; not found → `NotFoundException('Document not found')`.
  - Routes, all `OPERATOR`, `:id` with `ParseUUIDPipe`: `GET documents`, `POST documents` (201),
    `PUT documents/:id`, `DELETE documents/:id` (204).
- **Pattern to copy**: `src/modules/library/library.service.ts`.
- **Done-check**: `npx jest src/modules/seller-hub/seller-documents.service.spec.ts` (section 7).

### Task 5: Readiness
- **Files to touch**: `src/modules/seller-hub/readiness.ts` (new) and `readiness.spec.ts` (new),
  `seller-hub.controller.ts`, `src/modules/auth/role-coverage.spec.ts` (the seven new handlers require
  `OPERATOR`).
- **Change**: a pure function
  `readiness(requirements: PlatformRequirement[], profile: SellerProfile, documents: Pick<SellerDocument, 'type' | 'expiresOn'>[], today: string)`
  returning
  `{ percent: number; items: { key; need; note?; state: 'ready' | 'missing' | 'expired' | 'check' }[] }`.
  - `gstin`: `profile.gstin`. `gstin_or_enrolment`: `gstin` or `enrolmentId`. `pan`: `profile.pan`.
    `bank`: holder, last 4 digits and IFSC. `pickup_address`: an address of kind `pickup`.
  - `other`: always `check`, because it cannot be matched to one record; never counted.
  - Any other key: `ready` when a document of that type has no expiry date or `expiresOn >= today`;
    `expired` when there are only expired ones; `missing` when there is none.
  - `percent` = ready `must` items / all `must` items (without `other`), rounded down; 100 when there is
    none. Items with `need: 'if'` are listed and never counted.
  - Route `GET readiness` (`OPERATOR`): `{ items: [{ platformId, percent, items }] }` for the active
    marketplaces. `today` is `localDay('Asia/Kolkata', new Date()).date` from
    `src/modules/growth/growth-rules.ts`. Three reads in total, no query inside a loop.
- **Done-check**: `npx jest src/modules/seller-hub/readiness.spec.ts src/modules/auth`.

### Task 6: Expiry notifications
- **Files to touch**: `src/modules/seller-hub/document-expiry.service.ts` (new) and its spec,
  `seller-hub.module.ts` (import `ConversationModule`),
  `src/modules/conversation/entities/notification.entity.ts`,
  `dashboard/src/pages/Notifications.tsx`.
- **Change**:
  - `NotificationType.DOCUMENT_EXPIRING = 'document_expiring'`; in `TYPE_CONFIG` of
    `Notifications.tsx`: label "Document Expiry", icon 📄, the colours of `budget_alert`, route
    `/seller-hub`.
  - A timer every hour (`setInterval`, `unref`, cleared in `onModuleDestroy`, a `running` flag) calls
    `tick(now = new Date()): Promise<number>`, which returns how many it sent. With `today` as in Task
    5, for each `[stage, firstDay, lastDay]` in this order: `[0, none, today - 1]`,
    `[7, today, today + 7]`, `[30, today + 8, today + 30]`: take up to 200 rows with `expiresOn` from
    `firstDay` to `lastDay` and (`notifiedStage IS NULL` or `notifiedStage > stage`), without suspended
    businesses (put the `notSuspended(businesses)` part into both `where` branches), ordered by
    `expiresOn`. For each row call `NotificationService.notify`, then
    `documents.update({ id: row.id, expiresOn: row.expiresOn }, { notifiedStage: stage })`. Do not
    `save` the row: that would write back an expiry date the customer changed in the meantime. One
    failing row logs a warning and does not stop the others.
  - Texts: title `<type name> expires on <DD-MM-YYYY>` (stages 30 and 7) or
    `<type name> expired on <DD-MM-YYYY>` (stage 0), with `<type name>` from a small English map in
    this file; message `<label>: renew it and update it in Seller Hub, Documents.`, or
    `Renew it and update it in Seller Hub, Documents.` without a label. The label stays out of the
    title because `notify` writes the title to the log. The number is in neither.
- **Pattern to copy**: `src/modules/conversation/reminder.service.ts` for the timer.
- **Done-check**: `npx jest src/modules/seller-hub/document-expiry.service.spec.ts`.

### Task 7: Dashboard
- **Files to touch**: `dashboard/src/types/sellerHub.ts`, `dashboard/src/services/api.ts`
  (`sellerHubApi`), `dashboard/src/pages/SellerHub.tsx`, `dashboard/src/pages/SellerHub.css`, in
  `dashboard/src/components/seller-hub/`: `ProfileTab.tsx` (new), `DocumentsTab.tsx` (new),
  `DocumentForm.tsx` (new), `OnboardingTab.tsx`, `ChannelModal.tsx`, `MarketplacesTab.tsx`,
  `PlatformForm.tsx`, `labels.ts`, `labels.test.ts`; the
  two `seller-hub.json` files of plan 012; `openapi.json` (generated).
- **Change**: tabs in this order: Onboarding, Business details, Documents, Marketplaces.
  - `sellerHubApi`: `profile`, `saveProfile`, `documents`, `createDocument`, `updateDocument`,
    `deleteDocument`, `readiness`.
  - **Warning**: the documents query runs on every tab. When a document has `expiresOn` on or before
    today + 30 days (India time), show one line above the tabs with `role="status"`:
    `mt('{{count}} papers expire within 30 days or have expired', { count })` and a button `mt('Show')`
    that opens the Documents tab.
  - **ProfileTab** and **DocumentForm** are real `<form onSubmit>` forms with native checks: in
    production the server hides the messages of the DTO rules and answers only `Bad Request`. So:
    `type="email"` with `pattern="[^@\s]+@[^@\s]+\.[^@\s]+"` and the `title` "name@company.com",
    `type="date"` with `max="2099-12-31"`, `maxLength` as in the DTO, `required` on line1, city, state and
    pincode, and `pattern` with a `title` that states the rule: pincode `[1-9][0-9]{5}` (6 digits),
    last digits of the account `[0-9]{4}` (4 digits), phone `\+?( *[0-9]){10,15} *` (10 to 15 digits).
    The four texts of Task 3 and those of Task 4 come from the server and are shown as a toast. An
    emptied field is sent as `null`. Send only changed fields; `DocumentForm` always sends `type` as well, because
    the API requires it on every save.
  - **ProfileTab**: four groups (Business, Tax, Bank, Addresses); addresses can be added and removed; one
    "Save" button; `useUnsavedWarning(dirty)`. That hook asks only when the page is left, not on a change
    of tab, so ProfileTab also reports its state with a prop `onDirty(dirty: boolean)`, and in
    `SellerHub.tsx` every change of tab (the tab row, "Show", the links of ChannelModal) goes through
    `openTab(next)`:
    `if (profileDirty && !window.confirm(mt('Close without saving? Your changes will be lost.'))) return; setProfileDirty(false); setTab(next);`.
    Under the bank fields: "Only the last 4 digits. Artha
    does not need the full account number."
  - **DocumentsTab**: a table with Document, Label, Number, Expires on, and buttons "Edit" and "Delete"
    (delete asks first: `window.confirm(mt('Delete this paper from the list?'))`, as in
    `components/growth/LinksTab.tsx`), and "Add document", which opens
    `DocumentForm` in a `Modal` with the `close` function of plan 012. Expired and soon-expiring (30
    days) rows get a chip. Above the table: "Write down the papers you have. Never enter an Aadhaar
    number."
  - **OnboardingTab**: "Papers {{percent}}%" on each card and in the table. **ChannelModal**: each paper
    shows Ready, Missing, Expired or "Check yourself", and links to the tab where it is added.
  - After every save or delete on this page, the super admin's changes to a marketplace included,
    invalidate `['seller-hub']`: the papers table, the warning and readiness all depend on it.
  - `labels.ts`: `export const DOCUMENT_LABEL` = the entries of `REQUIREMENT_LABEL` whose key is a
    document type; leave `REQUIREMENT_LABEL` as it is. Texts, labels, CSS scope and accessible names
    follow the rules of Task 6 of plan 012.
- **Pattern to copy**: native checks and rows in `dashboard/src/components/wa-tools/InvoiceForm.tsx`.
- **Done-check**: `npm run openapi:export` in the root; in `dashboard/`: `npm run lint`,
  `npm run typecheck`, `npm test`, `npm run i18n:check`, `npm run build`.

### Task 8: Privacy policy
- **Files to touch**: `dashboard/public/privacy-policy.html`.
- **Change**: a new section before `<h2>Other public pages</h2>`, and today's date in "Last updated". The
  text, word for word:

  > `<h2 id="seller-hub">Seller Hub: business details and papers</h2>`
  >
  > A business that uses Seller Hub can save its own details (such as its legal name, GSTIN, PAN,
  > addresses, and the holder, IFSC and last 4 digits of its bank account) and a list of its business papers
  > with their numbers and expiry dates. We use them only to show the business which papers a
  > marketplace asks for and to warn it before one expires. Artha does not send them to a marketplace or
  > an AI provider.
  >
  > Everyone who can open the Seller Hub of that business (its staff, and a reseller that manages Artha
  > for it), and the operator of Artha when needed for support, can see them. A business can change or
  > delete them while it can open Seller Hub, and can ask us to delete them after its plan has ended. All
  > of them are deleted when its workspace is deleted. Please do not
  > enter an Aadhaar number: Artha does not ask for it.

  Use `<p>` as in the sections around it. TODO: confirm: the owner checks this text before release.
- **Done-check**: the section shows on `/privacy-policy.html`.

### Task 9: Report
- **Files to touch**: `docs/pipeline/reports/013-impl.md`.
- **Change**: as `AGENTS.md` describes, with the real output of every command.
- **Done-check**: the file exists and covers every task.

## 4. Data model and API changes

- **Entities and columns** (data database):

  `seller_profiles` (one row per business): `businessId` varchar 36 primary. Null allowed, all varchar:
  `legalName` 150, `businessType` 20, `gstin` 15, `enrolmentId` 30, `pan` 10, `brandName` 100,
  `trademarkNo` 40, `bankHolder` 150, `bankLast4` 4, `bankIfsc` 11, `email` 200, `phone` 20.
  `addresses` text (`jsonColumnType()`), not null, the entity writes `[]`. `updatedAt` datetime, not
  null, default CURRENT_TIMESTAMP (`@UpdateDateColumn()`): without that default the first save fails
  on PostgreSQL and passes on SQLite.

  `seller_documents`

  | Column | Type | Null | Default |
  |---|---|---|---|
  | `id` | varchar 36, primary, uuid | no | |
  | `businessId` | varchar 36, index `IDX_seller_documents_business` | no | |
  | `type` | varchar 40 | no | |
  | `label` | varchar 100 | yes | |
  | `number` | varchar 60 | yes | |
  | `expiresOn` | varchar 10, index `IDX_seller_documents_expires` | yes | |
  | `notifiedStage` | integer | yes | |
  | `notes` | text | yes | |
  | `createdAt`, `updatedAt` | datetime | no | CURRENT_TIMESTAMP |

- **Migration**: `src/database/migrations/1794100000000-AddSellerDocuments.ts`, the same on SQLite and
  PostgreSQL, safe to run twice.
- **Rollback**: `down` drops both tables: details and records are lost. Nothing else changes.
- **API**: 7 routes: `GET` and `PUT profile`, four `documents` routes, `GET readiness`. Errors: 400
  validation, 403 role or feature, 404 unknown or another business's document.

## 5. Security

- **Authorization per endpoint**: all routes need `OPERATOR` and the feature `sellerHub`; `businessId`
  comes from the key; a document of another business answers 404, not 403.
- **Who inside a business sees this**: every operator login and key with the feature `sellerHub`,
  employees included, and, once plan 014 is live, a reseller that holds the business's agent key.
  Operator is the highest role a customer can have, so no role separates the tracker from the details.
- **Input validation**: the DTOs above; 50 documents and 20 addresses per business.
- **Secrets**: none. No bank account number, no password, no key.
- **Personal data**: name, PAN, addresses, email, phone, paper numbers. The audit trail keeps field
  names only on these routes, and the notification title has only the type and the date. No AI call.
- **Abuse cases**: storage is bounded by the limits above; the global throttler applies.

## 6. Scale

- **Queries**: by primary key or by `businessId` (indexed); the hourly check uses the index on
  `expiresOn`, at most 600 rows per run.
- **N+1 and pagination**: at most 50 documents per business, so the list has no pages.
- **Caching and rate limits**: the global throttler applies.
- **What breaks first at 100x users**: nothing in this part.

## 7. Tests

- `seller-profile.service.spec.ts`: an empty profile for a new business; a partial save keeps the rest;
  `null` and `''` clear a field; `addresses: null` gives `[]`; each of the four errors; two first saves
  at once leave one row; two businesses do not see each other's row.
- `seller-documents.service.spec.ts`: create, list, update, delete; the 51st is refused; an update with
  only `type` and `notes` keeps `number`, `expiresOn` and `notifiedStage`; a changed date clears
  `notifiedStage`, the same date does not; another business gets 404 on update and delete; a wrong
  FSSAI number and an Aadhaar-like number (also on an address proof) are refused; a record with a
  12-digit number whose type alone is changed to `id_proof` is refused; an empty `expiresOn` gives 400.
- `readiness.spec.ts`: empty profile 0%; each profile key; expired, valid and both together; `if` items
  and `other` do not count; no `must` gives 100; expiring today is still ready.
- `document-expiry.service.spec.ts`: 31 days left nothing; 30 days one; a second run none; 7 days one
  more; after the date one more; a paper first seen after its date gives exactly one; when stage 0 fails
  once, that run sends nothing for it and the next sends exactly one "expired on"; a changed date starts
  again; suspended businesses get none; one failing row does not stop the next.
- DTO cases: 21 addresses, an unknown document type, an extra field, a bad date, `bankLast4: '123'`.
- **By hand (reviewer or owner)**: the four statements of section 1.

## 8. Legal flag

YES: PAN, addresses, contact details and paper numbers are a new use of personal data. No new third
party, no payment. Run `/legal` before release. Points for the lawyer:
- **Aadhaar is left out on purpose.** Section 8A of the Aadhaar Act forbids an offline-verification
  entity to store the number; whether this covers a company that only keeps a photocopy is not settled
  in what we read. This is a reading by an engineer, not legal advice.
- **DPDP Rules 2025**: most duties (notice, security, breach report, erasure) are reported to start on
  13 May 2027. Is the privacy text of Task 8 enough until then?

## 9. Risks and open questions

- **Limit**: Notifications belongs to the feature `conversations`, which a hire of the seller agent
  alone (plan 014) does not have. Such a customer sees expiry warnings only inside Seller Hub. Email
  comes with step M of the roadmap.
- **Risk: conflicts with plans 009 and 015** in `business-erasure.ts`, `privacy-policy.html`,
  `services/api.ts` and `openapi.json`. Regenerate `openapi.json`, never merge it by hand.
- **Open question**: none that blocks this plan. The two about copies of papers are in plan 020.
