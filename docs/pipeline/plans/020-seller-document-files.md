# Plan 020: Seller Hub: encrypted copies of the papers

| | |
|---|---|
| Status | BUILT by Claude (owner, 2026-12-29: "tuj badhu kari de") on the branch `feature/012-seller-hub-onboarding`. **Not to go live before two answers from the owner** (section 9): does the live server have S3 (or R2) file storage and `GOOGLE_TOKEN_ENCRYPTION_KEY`, and who may open the copies? |
| Branch | `feature/012-seller-hub-onboarding`, together with the other Seller Hub plans |
| Base | `origin/feat/deal-contact-link` at `f6d92210` (the reviewer diffs against this) |
| Size | about 5 hours of work |
| Legal flag | YES (see section 8) |

> The implementer has not seen the planning conversation. Everything needed is in this file,
> `docs/pipeline/PROJECT.md` and the code. Name exact files, functions and values. Leave no
> design choice open. If a fact is not confirmed, write "TODO: confirm" and say who confirms it.

Plan 013 keeps a record of each paper (type, number, expiry date). This plan adds the file itself.
It is separate because it depends on the storage of the live server, touches how a business is
deleted, and is the most sensitive part. The number is 020 because 015 to 019 are taken. Line numbers
are from `f6d92210` and may have moved.

## 1. Goal and user outcome

- **Who**: businesses with the feature `sellerHub`, and the super admin for the Default business.
- **What they can do afterwards**: keep a copy of each paper (PDF, JPG or PNG) with its record, open
  it, replace it and delete it. The next marketplace that asks for the GST certificate gets it from
  one place.
- **Why now**: the request asks to "upload documents once". Without a copy the page only says that the
  paper exists.
- **How we will know it works**:
  1. A PDF can be uploaded, opened, replaced and removed.
  2. The stored file does not start with `%PDF-`: it is encrypted.
  3. Another business gets 404 for it.
  4. Deleting the business removes its files from storage.
  5. On a server without permanent storage the upload is refused with a clear reason, and the record
     can still be saved.

## 2. In scope / Out of scope

**In scope**
- Upload, download, replace and delete of one file per paper record, encrypted.
- Deleting these files when the business is deleted.
- An audit entry for each download.
- The privacy policy text on copies.

**Out of scope** (do not build, even if it looks easy)
- Aadhaar in any form (reason in plan 013, section 8).
- Reading a file with AI or OCR; sending it to a marketplace; sharing it by link; several files per record.
- The files of the Library, which also stay in storage when a business is deleted. That is an older
  gap and gets its own fix.

## 3. Tasks

Small and ordered. Each task leaves lint, typecheck and tests passing.

### Task 1: Encryption for files
- **Files to touch**: `src/modules/integrations/google/google-token-crypto.ts`, its spec
  `google-token-crypto.spec.ts` in the same folder (extend it, or create it), `.env.example`.
- **Change**: next to `encryptSecret`, with the same key and algorithm:
  - `canEncrypt(): boolean`: true when `GOOGLE_TOKEN_ENCRYPTION_KEY` has a value.
  - `encryptBytes(data: Buffer): Buffer`: one byte `0x01`, 12 bytes iv, 16 bytes tag, then the body.
  - `decryptBytes(stored: Buffer): Buffer`: throws on another first byte, on fewer than 29 bytes,
    and when the tag does not match.
  - In `.env.example` the comment above that variable becomes: `# Encrypts stored Google tokens,
    connected account keys and Seller Hub papers. Use a long random string, keep it private and never
    change it: what was saved with the old key cannot be read any more.`
- **Done-check**: `npx jest src/modules/integrations/google/google-token-crypto.spec.ts`: a round
  trip, an empty buffer, one changed byte throws, `encryptBytes` throws without the key.

### Task 2: Columns
- **Files to touch**: `src/modules/seller-hub/entities/seller-document.entity.ts`,
  `src/database/migrations/1794200000000-AddSellerDocumentFiles.ts` (new),
  `src/database/migrations/__tests__/1794200000000-AddSellerDocumentFiles.spec.ts` (new).
- **Change**: three nullable columns on `seller_documents` (section 4). Class
  `AddSellerDocumentFiles1794200000000`. `up` adds each column only when it is missing, `down` drops
  each only when it is there.
- **Pattern to copy**: `src/database/migrations/1793500000000-AddShopifyRecoverySafeguards.ts`; for the
  spec `src/database/migrations/__tests__/1793300000000-AddFeedbackRatingRequest.spec.ts`: run the `up`
  of `AddSellerDocuments1794100000000`, insert a row, run the new `up` twice, check that the row is
  kept and the three columns are null, then `down`.
- **Done-check**: `npx jest src/database`.

### Task 3: Upload, download, delete
- **Files to touch**: `src/modules/seller-hub/seller-documents.service.ts` and its spec,
  `src/modules/seller-hub/seller-hub.controller.ts`,
  `src/modules/audit/entities/audit-log.entity.ts`, `src/modules/auth/role-coverage.spec.ts`.
- **Change**: inject `StorageService` (its module is global).
  - `list` returns `{ items, canUpload, uploadBlockedReason }`. `list`, `create`, `update` and `attach`
    all return a row through one private `view(row)`: every column except `fileKey`, plus
    `hasFile: boolean`. `attach` reads the row again after its update and returns that view (201).
  - `canUpload` is true when `canEncrypt()` and (`storage.isS3Available()` or
    `NODE_ENV` is `development` or `test`; unset counts as live, because the Docker image sets none).
    **Do not use `storage.isRemote`**: it stays true while files go to the local folder, which Render
    wipes. Otherwise `attach` throws
    `ServiceUnavailableException` with the reason: without a key
    `This server cannot encrypt files yet. Set GOOGLE_TOKEN_ENCRYPTION_KEY.`; without S3
    `This server has no permanent file storage yet. You can still record the paper and its expiry date.`
  - `attach(businessId, id, buffer)`: `sniff(buffer)` decides the type from the first bytes:
    `%PDF-` → `application/pdf`; `FF D8 FF` → `image/jpeg`; `89 50 4E 47 0D 0A 1A 0A` →
    `image/png`; else `BadRequestException('Upload a PDF, JPG or PNG file.')`. The name and type sent
    by the browser are ignored. Then encrypt,
    `storage.putFile('seller-docs/<businessId>/<randomUUID()>.bin', …)`, then
    `documents.update({ id, businessId, fileKey: row.fileKey ?? IsNull() }, { fileKey, mimeType, sizeBytes })`.
    Never `save` the row: that brings back a paper that was deleted while the file was being stored, and
    writes back an old expiry date. If the update throws, delete the new file and rethrow. If `affected`
    is 0, delete the new file and throw
    `ConflictException('This paper was changed in the meantime. Reload the page and try again.')`.
    Delete the old file last; if that fails, log a warning without the paper's number or label and go
    on: that file goes when the business is deleted.
  - `file(businessId, id)`: read and decrypt; returns `{ buffer, mimeType, name }` with `name` =
    `<type>.pdf|jpg|png`. No `fileKey` → `NotFoundException('This paper has no copy yet.')`.
    `storage.isRemote && !storage.isS3Available()` → the same `ServiceUnavailableException` as in
    `remove`, because a read would look only in the local folder. Only an error with code `ENOENT` or
    name `NoSuchKey` → `NotFoundException('The file is no longer on the server. Upload it again.')`; any
    other error is thrown on.
  - `remove` deletes the file, then the row with
    `documents.delete({ id, businessId, fileKey: row.fileKey ?? IsNull() })`; `affected` 0 → the same
    `ConflictException`. While S3 is down, `deleteFile` only looks in the local
    folder and reports success, so before any delete of a file:
    `if (storage.isRemote && !storage.isS3Available()) throw new ServiceUnavailableException('File storage is not reachable. Try again in a few minutes.')`,
    and the row stays.
  - Every lookup is by `{ id, businessId }`; not found → `NotFoundException('Document not found')`.
  - Routes, both `OPERATOR`, `:id` with `ParseUUIDPipe`: `POST documents/:id/file` (multipart field
    `file`, `FileInterceptor` limit 5 MB; no file → 400 `Choose a file`) and `GET documents/:id/file`.
    The download sets `Content-Type` (the sniffed type),
    `Content-Disposition: attachment; filename="<name>"`, `X-Content-Type-Options: nosniff`,
    `Content-Security-Policy: default-src 'none'; sandbox`, `Cache-Control: no-store`.
  - Successful GETs are not in the audit trail, so the download records
    `AuditAction.SELLER_DOCUMENT_VIEWED = 'seller_document_viewed'` with
    `{ metadata: { documentId, type } }` through `AuditService.logInfo`. Never the number or label.
- **Pattern to copy**: upload `src/modules/chat-archive/chat-archive.controller.ts`; storing and
  replacing a file `src/modules/library/library.service.ts` (near line 128); download headers
  `getMessageMedia` in `src/modules/message/message.controller.ts`; audit `record()` in
  `src/modules/ai-workforce/ai-workforce.service.ts`.
- **Done-check**: `npx jest src/modules/seller-hub src/modules/audit src/modules/auth`.

### Task 4: Deleting a business deletes its files
- **Files to touch**: `src/modules/business/business.service.ts` (`remove`),
  `src/modules/business/business-erasure.spec.ts`, `src/modules/business/deleted-business.spec.ts`.
- **Change**: after the numbers are deleted and **before** the transaction, delete the files of
  `seller-docs/<id>/`: get `this.moduleRef?.get(StorageService, { strict: false })`; without a
  `moduleRef` (narrow tests) skip. First, only for a business that has copies:
  `const hasCopies = await this.tableRepo(this.businessRepo.manager, 'seller_documents')?.existsBy({ businessId: id, fileKey: Not(IsNull()) });`
  `if (hasCopies && storage.isRemote && !storage.isS3Available()) throw new ServiceUnavailableException('File storage is not reachable, so the business was switched off, not deleted. Try again later.');`
  (import `Not` from `typeorm`; `IsNull` is there). A business without copies stays deletable while S3 is down: creating a partner, a customer or a trial
  removes its new business when a later step fails, and a 503 there would hide the real error.
  Then collect the keys of `iterateFiles('seller-docs/<id>/')` into an array, and `deleteFile` each.
  Do it once more after the transaction, for an upload that finished meanwhile.
  An error is thrown on only with `hasCopies`: the business is already switched off, and deleting it
  again resumes, as the comment above `remove` says. Without copies it is logged as a warning. Add one line on files to that comment.
  The two specs give `remove` a fake `moduleRef` that returns the gateway for every unknown token:
  return a small storage fake for `StorageService` there. `business-removal.spec.ts` passes no
  `moduleRef` and stays as it is.
- **Done-check**: `npx jest src/modules/business` with three new cases: the files of the deleted business
  are gone and those of another stay (a fake storage holding keys in a `Map`); with `isRemote: true`
  and `isS3Available()` false, a business with a `seller_documents` row that has a `fileKey` is refused
  and its rows are still there, and a business without such a row is deleted.

### Task 5: Dashboard
- **Files to touch**: `dashboard/src/types/sellerHub.ts`, `dashboard/src/services/api.ts`
  (`sellerHubApi`), `dashboard/src/components/seller-hub/DocumentsTab.tsx`,
  `dashboard/src/pages/SellerHub.css`, the two `seller-hub.json` files,
  `docs/ai-agents-api-guide.md`, `openapi.json` (generated).
- **Change**:
  - `uploadDocument(id, file, onProgress)` with `uploadWithProgress`, `documentFile(id)` with
    `requestBlob`. Upload with `form.append('file', file, 'document')`, so the file name on the
    person's computer is not sent.
  - A column "Copy" and buttons "Upload" or "Replace", and "View". When `canUpload` is false the upload
    buttons are hidden and the reason is shown once above the table. Above the table: "Do not upload
    Aadhaar. Marketplaces that need it ask for it on their own site."
  - "View": open an empty tab first inside the click, then set its location to the object URL of the
    blob, and revoke the URL once that tab is closed (the browser's Download button reads it again). Not in an `iframe`: the content policy blocks that.
    On an error close the empty tab and show the message as a toast.
  - `ai-agents-api-guide.md`: if the section "Nidhi" (plan 014) is there, add below its row "Papers":
    `| Copy of a paper | POST /seller-hub/documents/:id/file (multipart, field file; PDF, JPG or PNG, at most 5 MB; replaces the old copy) · GET /seller-hub/documents/:id/file. Save the paper first. 503 (also on deleting a paper that has a copy) means the server cannot store or reach copies right now; the message says why |`.
    If it is not there, say so in the report: plan 014 then adds the row.
  - Texts, CSS scope and accessible names: the rules of Task 6 of plan 012.
- **Done-check**: `npm run openapi:export` in the root; in `dashboard/`: `npm run lint`,
  `npm run typecheck`, `npm test`, `npm run i18n:check`, `npm run build`.

### Task 6: Privacy policy
- **Files to touch**: `dashboard/public/privacy-policy.html`.
- **Change**: in the section `seller-hub` of plan 013, today's date in "Last updated", and a new last
  paragraph, word for word:

  > A business can also keep copies of these papers in Seller Hub. They are encrypted before they are
  > stored with our file storage provider. Artha does not send them to a marketplace or an AI provider.
  > Everyone who can open the Seller Hub of that business (its staff, and a reseller that manages Artha
  > for it), and the operator of Artha when needed for support, can open them. A copy is deleted when
  > the business deletes the paper or when its workspace is deleted.

  TODO: confirm: the owner checks this text before release.
- **Done-check**: the paragraph shows on `/privacy-policy.html`.

### Task 7: Report
- **Files to touch**: `docs/pipeline/reports/020-impl.md`.
- **Change**: as `AGENTS.md` describes, with the real output of every command.
- **Done-check**: the file exists and covers every task.

## 4. Data model and API changes

- **Columns** on `seller_documents` (data database), all nullable: `fileKey` varchar 200, `mimeType`
  varchar 40, `sizeBytes` integer.
- **Migration**: `1794200000000-AddSellerDocumentFiles.ts`, the same on SQLite and PostgreSQL.
- **Rollback**: `down` drops the columns. The encrypted files stay under `seller-docs/` until someone
  deletes that folder, and nothing says any more which paper each one was.
- **API**: 2 new routes, and `canUpload`, `uploadBlockedReason`, `hasFile` in the list. Errors: 400 wrong
  file, 404 unknown or another business's document or no copy, 409 changed in the meantime, 413 over 5 MB, 503 cannot be stored safely.

## 5. Security

- **Authorization per endpoint**: `OPERATOR` and the feature `sellerPapers` (until 2026-12-30: `sellerHub`); the business comes from the
  key; another business's document answers 404.
- **Who inside a business sees the copies**: every operator login and key with `sellerPapers`, and a
  reseller that holds the business's agent key. A login with only `sellerHub` gets the tracker, not the
  papers. The owner decides whether a reseller may open them (section 9).
- **Input validation**: the type from the first bytes, never from the name; 5 MB per file, 50 records
  per business, so at most about 250 MB.
- **Secrets**: no new variable. If `GOOGLE_TOKEN_ENCRYPTION_KEY` is changed or lost, the saved files
  cannot be read any more.
- **Personal data**: copies of papers with names, PAN, addresses, bank details. Never logged, never
  sent to an AI. The storage company holds them in encrypted form only.
- **Abuse cases**: a file with a script inside is a download with `nosniff` and a sandbox policy.
- **What encryption does not do**: whoever has both the server's environment and its storage can read
  the files.

## 6. Scale

- **Queries**: by primary key and `businessId`. **N+1 and pagination**: none.
- **Caching**: none for files (`no-store`). **Rate limits**: the global throttler.
- **What breaks first at 100x users**: file bytes pass through the server's memory (5 MB each).
  Acceptable for now; later, direct uploads to S3.

## 7. Tests

- Crypto and business deletion: as in Tasks 1 and 4.
- `seller-documents.service.spec.ts`, with a fake storage (`Map`): HTML renamed to `.pdf` is refused;
  the stored bytes do not start with `%PDF-` and the read gives the original; replacing deletes the old
  file; a failed row update leaves no file; a paper deleted while its file is being stored stays deleted
  and leaves no file; an expiry date changed meanwhile is kept; two uploads at once leave one file; a
  missing file and a record without a file give 404; another business gets 404 on upload,
  download and delete; `fileKey` is never in a result; both 503 reasons; in production with
  `isRemote: true` and `isS3Available()` false, `attach` and `file` give 503 and `remove` keeps the row.
- `role-coverage.spec.ts`: both handlers require `OPERATOR`.
- **By hand (reviewer or owner)**: the five statements of section 1, once on the live server.

## 8. Legal flag

YES: copies of PAN cards, cheques, address and business papers are a new use of personal data, and the
file storage company is a new third party if S3 is switched on for this plan. Run `/legal` before
release. For the lawyer: is the text of Task 6 enough, and how long may the copies be kept after a
customer stops paying? The code keeps them until someone deletes them.

## 9. Risks and open questions

- **Open question (owner), before approval**: is S3 or R2 on for the live server, and is
  `GOOGLE_TOKEN_ENCRYPTION_KEY` set there? Not checked. Without both, every upload there is refused and
  this plan brings nothing.
- **Open question (owner), before approval**: may every operator login with Seller Hub, and a reseller,
  open the copies? If not, the papers need a feature of their own first.
- **Risk: S3 fails.** Not reachable since the server started: uploads are refused with the "no permanent
  file storage" text. Failing later: the upload answers with an error and nothing is saved.
- **Risk: conflicts** in `privacy-policy.html`, `services/api.ts` and `openapi.json` with other open
  plans. Regenerate `openapi.json`, never merge it by hand.
