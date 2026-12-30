# Plan 012: Seller Hub, part 1: the section, the marketplace list and the onboarding tracker

| | |
|---|---|
| Status | APPROVED (owner, 2026-12-29: "tuj badhu kari de"). Built by Claude, not Antigravity, on the branch `feature/012-seller-hub-onboarding` together with the other Seller Hub plans |
| Branch | `feature/012-seller-hub-onboarding` |
| Base | `origin/feat/deal-contact-link` at `f6d92210` (the reviewer diffs against this). Run `git fetch origin` first: the local branch of that name is older. If plan 009 or 015 is merged by then, use the new tip and write its hash here |
| Size | about 9 hours of work |
| Legal flag | NO (see section 8) |

> The implementer has not seen the planning conversation. Everything needed is in this file,
> `docs/pipeline/PROJECT.md` and the code. Name exact files, functions and values. Leave no
> design choice open. If a fact is not confirmed, write "TODO: confirm" and say who confirms it.

The whole Seller Hub is too big for one plan. The roadmap is `docs/seller-hub/PLAN.md`. This is
its first part. Part 2 is plan 013 (business details, paper records, readiness). Part 3 is plan 014
(the AI Workforce agent). Plan 020 adds encrypted copies of the papers. Numbers 010 and 011 are
reserved by plan 009, 015 to 019 by the SIM phone.

## 1. Goal and user outcome

- **Who**: businesses in India that sell, or want to sell, on ecommerce marketplaces. They are
  customers of Artha with the new feature `sellerHub` on their key, and the super admin.
- **What they can do afterwards**: open a new page **Seller Hub** and
  1. see 14 marketplaces (Amazon India, Flipkart, Meesho, JioMart, Snapdeal, Myntra, AJIO,
     Nykaa, Blinkit, Zepto, Swiggy Instamart, IndiaMART, Etsy, ONDC) with the papers each asks
     for, its fees, its links, and the date this was last checked;
  2. track each application on a board or in a table: not started, documents ready, applied,
     under review, approved, live, suspended; with the date, seller id, contact and notes.
- **The super admin** can also change every marketplace entry, hide one, or add a new one,
  without a code change.
- **Why now**: the owner asked on 2026-12-29 for one place to run a business on all Indian
  marketplaces. Applying is the first step of that, and it needs no marketplace API.
- **How we will know it works**:
  1. A key with the feature `sellerHub` sees **Seller Hub** in the menu; a key without it does
     not, and gets 403 from `GET /api/seller-hub/platforms`.
  2. Moving Meesho to "Applied" on the board, then reloading, keeps it there. Another business
     still sees Meesho as "Not started".
  3. The super admin adds a marketplace "Tata Cliq" in the Marketplaces tab, and it shows on
     the board at once. A customer key gets 403 on the same request.
  4. A marketplace last checked more than 90 days ago shows "Check again".
  5. The tests in section 7 pass, and the dashboard typecheck, lint, tests and build pass.

## 2. In scope / Out of scope

**In scope**
- New backend module `src/modules/seller-hub`, tables `seller_platforms` and `seller_channels`.
- 14 seeded marketplaces, written once to the table when it is empty.
- New feature id `sellerHub`, new page id `/seller-hub`, new menu section.
- Page with two tabs, **Onboarding** (board and table) and **Marketplaces** (list; add and edit
  for the super admin).
- Page text in English, Gujarati and Hindi through `useMt()`.

**Out of scope** (do not build, even if it looks easy)
- Business details, GSTIN, paper records, readiness percent: plan 013. Upload of papers: plan 020.
- The AI Workforce agent: plan 014. Do not touch `ai-workforce` in this plan.
- Any connection to a marketplace, any API key or login of a marketplace, any file export,
  products, prices, stock, orders. The page must say that Artha does not send anything to a
  marketplace yet (text in Task 6).
- A fee calculator. Fees are notes to read here. Rules for calculation come with the pricing plan.
- Drag and drop on the board (there is no library for it; a select moves a card), and
  marketplace logos (names as text only).
- Deleting a marketplace. It is hidden instead, because tracker rows point to it.
- Several seller accounts on one marketplace.
- A business picker for the super admin: like Growth and Library, the super admin's own tracker
  is the Default business.
- Mobile app, SDKs, new roles.

## 3. Tasks

Small and ordered. Tasks 1 to 3 each leave lint, typecheck and tests passing. **Tasks 4, 5 and 6 go
into one commit**: between them two tests of `dashboard/src/utils/features.test.ts` fail (the API and
the dashboard must list the same features and pages), and the dashboard build misses the page.

### Task 1: Constants and the 14 marketplaces
- **Files to touch**: `src/modules/seller-hub/seller-platforms.ts` (new),
  `src/modules/seller-hub/seller-platforms.spec.ts` (new).
- **Change**: export exactly:

  ```ts
  export const PLATFORM_CATEGORIES = ['all', 'fashion', 'quick', 'b2b', 'network'] as const;
  export type PlatformCategory = (typeof PLATFORM_CATEGORIES)[number];

  /** The route listings will take once it is built: marketplace API, its upload file, ONDC, or by hand. */
  export const PLATFORM_MODES = ['api', 'file', 'ondc', 'manual'] as const;
  export type PlatformMode = (typeof PLATFORM_MODES)[number];

  /** What the marketplace's own API offers sellers. Artha uses none of it yet. */
  export const CAPABILITIES = [
    'createListing', 'updatePrice', 'updateStock', 'pullOrders', 'updateOrderStatus',
  ] as const;
  export type Capability = (typeof CAPABILITIES)[number];

  export const REQUIREMENT_KEYS = [
    'gstin', 'gstin_or_enrolment', 'pan', 'bank', 'pickup_address',
    'gst_certificate', 'pan_card', 'cancelled_cheque', 'address_proof', 'business_proof',
    'id_proof', 'signature', 'brand_proof', 'logo', 'barcode', 'fssai', 'manufacturing_licence',
    'legal_metrology', 'iec', 'payoneer', 'tan', 'cin', 'other',
  ] as const;
  export type RequirementKey = (typeof REQUIREMENT_KEYS)[number];
  /** `must`: always asked. `if`: only in the case the note names. `other`: the note is the paper's name. */
  export interface PlatformRequirement { key: RequirementKey; need: 'must' | 'if'; note?: string }

  export const CHANNEL_STATUSES = [
    'not_started', 'documents_ready', 'applied', 'under_review', 'approved', 'live', 'suspended',
  ] as const;
  export type ChannelStatus = (typeof CHANNEL_STATUSES)[number];

  export interface PlatformSeed {
    id: string; name: string; category: PlatformCategory; needsApproval: boolean; mode: PlatformMode;
    capabilities: Capability[]; apiNote: string; requirements: PlatformRequirement[]; feeNotes: string;
    signupUrl: string | null; panelUrl: string | null; feeSourceUrl: string | null; docsSourceUrl: string | null;
    lastVerifiedAt: string;
  }
  export const SEED_PLATFORMS: PlatformSeed[] = [ /* the table in section 10, in that order */ ];
  ```

  Copy the 14 entries from **section 10** word for word. Every `lastVerifiedAt` is
  `'2026-12-29'`. There is no Aadhaar key on purpose: do not add one (reason in plan 013). The block
  above is compressed: names and values are exact, the line breaks are not. Run
  `npx prettier --write "src/modules/seller-hub/**/*.ts"` on the new files.
- **Done-check**: `npx jest src/modules/seller-hub/seller-platforms.spec.ts` passes: 14 entries;
  ids unique and matching `/^[a-z0-9-]{2,40}$/`; every requirement key is in `REQUIREMENT_KEYS`
  and used once per marketplace; every URL is null or starts with `https://`; every entry has
  at least one `must`; the spec names the categories, modes and capabilities it checks against.

### Task 2: Tables, entities, migration
- **Files to touch**: `src/modules/seller-hub/entities/seller-platform.entity.ts` (new),
  `src/modules/seller-hub/entities/seller-channel.entity.ts` (new),
  `src/database/migrations/1794000000000-AddSellerHub.ts` (new),
  `src/database/migrations/__tests__/1794000000000-AddSellerHub.spec.ts` (new),
  `src/app.module.ts` (the `entities` array of `baseConfig` in the `name: 'data'` connection,
  after the `wa-business` line), `src/database/data-source.ts` (`dataEntities`, after the
  `wa-business` line), `src/modules/business/business-erasure.ts` (`ERASED_TABLES`),
  `scripts/pg-uuid-smoke.js` (`APP_GENERATED_ID_TABLES`: add `'seller_platforms'`, because its id is
  typed by the super admin and has no default; add no other table).
- **Change**: columns in section 4. Class name `AddSellerHub1794000000000`. `up` creates each
  table only when `hasTable` is false and is safe to run twice; `down` drops `seller_channels`,
  then `seller_platforms`. The entity lines are
  `__dirname + '/modules/seller-hub/**/*.entity{.ts,.js}'` and
  `sourceGlob('..', 'modules', 'seller-hub', '**', '*.entity{.ts,.js}')`. Add
  `'seller_channels'` to `ERASED_TABLES`, in alphabetical order (after `'scrape_pages'`).
  `seller_platforms` has no `businessId` and goes in neither list.
- **Pattern to copy**: migration `src/database/migrations/1793730000000-AddChatArchives.ts`;
  its spec `src/database/add-chat-archives.spec.ts`; entity
  `src/modules/chat-archive/entities/chat-archive.entity.ts` (`jsonColumnType()`).
- **Done-check**: `npx jest src/database/migrations/__tests__/1794000000000-AddSellerHub.spec.ts src/modules/business/business-erasure.spec.ts src/database/data-source.spec.ts`
  passes.

### Task 3: Service
- **Files to touch**: `src/modules/seller-hub/seller-hub.service.ts` (new),
  `src/modules/seller-hub/dto/seller-hub.dto.ts` (new),
  `src/modules/seller-hub/seller-hub.service.spec.ts` (new).
- **Change**: `SellerHubService implements OnModuleInit`, repositories
  `@InjectRepository(SellerPlatform, 'data')` and `@InjectRepository(SellerChannel, 'data')`,
  logger `createLogger('SellerHubService')`.
  - `async onModuleInit(): Promise<void>`: `try { await this.seedPlatforms(); } catch (err)`
    logs one error line and goes on. A failed seed must never stop the server from starting.
  - `async seedPlatforms(): Promise<void>`: when `await this.platforms.count()` is 0, insert
    `SEED_PLATFORMS` with `isActive: true` and `sortOrder` 10, 20, 30, … in one `insert`.
    When the table has any row, do nothing: the super admin's edits are never overwritten.
  - `listPlatforms(includeHidden: boolean): Promise<SellerPlatform[]>`: ordered by `sortOrder`,
    then `name`; without hidden ones unless `includeHidden`.
  - `createPlatform(dto: CreatePlatformDto): Promise<SellerPlatform>`: `sortOrder` = highest + 10;
    `insert`, then read back. `isUniqueConstraintError(err)` (from
    `src/common/utils/unique-constraint.util.ts`) →
    `ConflictException('A marketplace with this id already exists')`.
  - `updatePlatform(id: string, dto: SavePlatformDto): Promise<SellerPlatform>`: unknown id →
    `NotFoundException('Marketplace not found')`. Writes every DTO field; `id` and `sortOrder`
    never change.
  - Both writers call a private `clean(dto)`: trims `name`, `feeNotes`, `apiNote`; the same
    requirement key twice, except `other` → `BadRequestException('A document is in the list twice')`;
    `other` without a note → `BadRequestException('Write the name of the paper in the note')`; a
    `lastVerifiedAt` later than tomorrow (UTC) →
    `BadRequestException('The checked date is in the future')`.
  - `listChannels(businessId: string): Promise<SellerChannel[]>`: the business's rows, at most
    200, ordered by `updatedAt` descending.
  - `saveChannel(businessId: string, platformId: string, dto: SaveChannelDto): Promise<SellerChannel>`:
    find the row by `{ businessId, platformId }`. No row: the marketplace must exist and be
    active, else `NotFoundException('Marketplace not found')`; create it with status
    `not_started`. Copy only the DTO fields that are not `undefined`; `null` clears `appliedOn`,
    `sellerId`, `contact` or `notes`; texts are trimmed and an empty text becomes `null`. Save. When two first saves race, the
    unique index refuses one: catch `isUniqueConstraintError`, read the row again and save once
    more on it.
  - DTOs, class-validator, with `@ApiProperty` / `@ApiPropertyOptional` as in
    `src/modules/chat-archive/dto/chat-archive.dto.ts`:
    - `RequirementDto`: `key` `@IsIn(REQUIREMENT_KEYS)`; `need` `@IsIn(['must', 'if'])`;
      `note` optional string, max 200.
    - `SavePlatformDto`: `name` string, 1 to 80, not only spaces (`@Matches(/\S/)`);
      `category` `@IsIn`; `needsApproval` `@ToStrictBoolean() @IsBoolean()`; `mode` `@IsIn`;
      `capabilities` array, max 5, `@ArrayUnique()`, `@IsIn(CAPABILITIES, { each: true })`;
      `apiNote` string, max 1000; `requirements` `@IsArray() @ArrayMaxSize(30)
      @ValidateNested({ each: true }) @Type(() => RequirementDto)`; `feeNotes` string, max 3000;
      `signupUrl`, `panelUrl`, `feeSourceUrl`, `docsSourceUrl` each `string | null`: null, or
      `@IsUrl({ protocols: ['https'], require_protocol: true }) @MaxLength(500)` (use
      `@ValidateIf` for null, as `UpdateChatArchiveDto.phone` does); `lastVerifiedAt`
      `@Matches(/^\d{4}-\d{2}-\d{2}$/) @IsISO8601({ strict: true })`; `isActive`
      `@ToStrictBoolean() @IsBoolean()`.
    - `CreatePlatformDto extends SavePlatformDto`: `id` `@Matches(/^[a-z0-9-]{2,40}$/)`.
    - `SaveChannelDto`, all optional: `status`
      `@ValidateIf((v: SaveChannelDto) => v.status !== undefined) @IsIn(CHANNEL_STATUSES)` (not
      `@IsOptional()`: that lets `null` through to a column that cannot hold it); `appliedOn`
      `string | null`, date as above (`''` is refused with 400, `null` clears it); `sellerId` `string | null`, max 80; `contact`
      `string | null`, max 200; `notes` `string | null`, max 2000.
    - Only `https` is allowed for links because the dashboard puts them in `href`.
- **Pattern to copy**: `src/modules/library/library.service.ts` (lookup by id **and**
  `businessId`); spec set-up from `src/modules/chat-archive/chat-archive.service.spec.ts`
  (in-memory SQLite, `synchronize: true`).
- **Done-check**: `npx jest src/modules/seller-hub` passes with the cases of section 7.

### Task 4: Controller, module, feature gate
- **Files to touch**: `src/modules/seller-hub/seller-hub.controller.ts` (new),
  `src/modules/seller-hub/seller-hub.module.ts` (new), `src/app.module.ts` (import line and
  `SellerHubModule,` after `CommerceModule`), `src/modules/auth/features.ts`,
  `src/modules/auth/role-coverage.spec.ts`, `test/tenant-isolation.e2e-spec.ts`, `openapi.json`
  (generated).
- **Change**:
  - Class: `@ApiTags('seller-hub') @Controller('seller-hub') @RequireActiveBusiness()
    @RequireUnscopedKey()`, with the private `businessId(apiKey?)` helper exactly as in
    `ChatArchiveController`. Methods:

    | Method | Route | Role | Body | Returns |
    |---|---|---|---|---|
    | `platforms` | `GET platforms` | `OPERATOR` | | `{ items: SellerPlatform[] }` |
    | `createPlatform` | `POST platforms` | `ADMIN` | `CreatePlatformDto` | the row, 201 |
    | `updatePlatform` | `PUT platforms/:id` | `ADMIN` | `SavePlatformDto` | the row |
    | `channels` | `GET channels` | `OPERATOR` | | `{ items: SellerChannel[] }` |
    | `saveChannel` | `PUT channels/:platformId` | `OPERATOR` | `SaveChannelDto` | the row |

  - `platforms` passes `includeHidden = apiKey?.role === ApiKeyRole.ADMIN && !apiKey.businessId`.
  - The two `ADMIN` routes do **not** get `@OwnBusinessAdmin()`: the list belongs to the whole
    server, so only the super admin may change it. `ApiKeyGuard` then refuses every customer key.
  - `:id` and `:platformId` are plain strings (`@Param('id') id: string`), not UUIDs.
  - Module: `TypeOrmModule.forFeature([SellerPlatform, SellerChannel], 'data')`,
    `BusinessModule`, controller, service.
  - `features.ts`: in `FEATURE_CONTROLLER_PATHS`, after `commerce`, add
    `sellerHub: ['seller-hub'],` with the same two-space indent (a dashboard test reads this
    file with a regular expression). In `PAGE_ROUTES`, after `'/commerce'`, add
    `'/seller-hub': ['seller-hub/*'],`.
  - `role-coverage.spec.ts`: one test: on `SellerHubController`, `platforms`, `channels` and
    `saveChannel` require `OPERATOR`; `createPlatform` and `updatePlatform` require `ADMIN` and
    have no `OWN_BUSINESS_KEY`.
  - `test/tenant-isolation.e2e-spec.ts` puts a marked row in every table and fails when a customer key
    can read one. The marketplace list is for everybody, so in `beforeAll` replace
    `if (meta.tableName === 'businesses') continue;` with

    ```ts
    // seller_platforms is one list for the whole server: every key may read it, so a marked row there is no leak.
    if (meta.tableName === 'businesses' || meta.tableName === 'seller_platforms') continue;
    ```

    Change nothing else in that file: `seller_channels` must stay covered by it.
  - Run `npm run openapi:export` **before** the auth specs: `features.spec.ts` reads
    `openapi.json` to check that the routes of a page exist.
- **Pattern to copy**: `src/modules/chat-archive/chat-archive.controller.ts` and
  `chat-archive.module.ts`.
- **Done-check**: `npx jest src/modules/auth src/modules/seller-hub` passes, and
  `npx jest --config ./test/jest-e2e.json test/tenant-isolation.e2e-spec.ts` passes 7 of 7, as on the
  base commit. The diff of
  `openapi.json` adds only the 5 routes, their DTOs, and the new values `sellerHub` and
  `/seller-hub` in the lists of allowed features and pages. If it shows anything else, stop and
  write it in the report.

### Task 5: Dashboard wiring
- **Files to touch**: `dashboard/src/utils/features.ts`, `dashboard/src/utils/features.test.ts`,
  `dashboard/src/components/navItems.ts`, `dashboard/src/App.tsx`, the 14 files in
  `dashboard/src/i18n/locales/`, `dashboard/src/types/sellerHub.ts` (new),
  `dashboard/src/services/api.ts`.
- **Change**:
  - `features.ts`: `'sellerHub'` in `FEATURE_IDS` after `'commerce'`;
    `'/seller-hub': 'sellerHub',` in `ROUTE_FEATURE` after `'/commerce'`; `'/seller-hub'` in
    `OPERATOR_ROUTES` (the API refuses viewers). In `features.test.ts` add `'/seller-hub'` to
    the list of the test "viewers do not get the pages the API refuses them; operators keep them".
  - `navItems.ts`: import `Boxes` from `lucide-react`;
    `{ to: '/seller-hub', icon: Boxes, key: 'sellerHub' as const, adminOnly: false },` after the
    `/commerce` item; in `NAV_HINTS`
    `'/seller-hub': 'Sell on Amazon, Flipkart, Meesho, Myntra, Blinkit, ONDC and more: papers, fees and applications',`;
    in `navSections`, after the `marketing` section, `{ id: 'sellerHub', paths: ['/seller-hub'] },`.
  - `App.tsx`: `const SellerHub = lazy(() => import('./pages/SellerHub').then(m => ({ default: m.SellerHub })));`
    beside the other pages, and
    `{canOpen('/seller-hub') && <Route path="seller-hub" element={<SellerHub />} />}` after the
    `/commerce` route.
  - Locales: three new keys in every file. Edit by key, not by line number.

    | Locale | `nav.sellerHub` and `apiKeys.featureNames.sellerHub` | `nav.sections.sellerHub` |
    |---|---|---|
    | en | Seller Hub | Online Selling |
    | gu | સેલર હબ | ઓનલાઇન વેચાણ |
    | hi | सेलर हब | ऑनलाइन बिक्री |
    | te | సెల్లర్ హబ్ | ఆన్‌లైన్ అమ్మకాలు |
    | ar | Seller Hub | البيع عبر الإنترنت |
    | de | Seller Hub | Online-Verkauf |
    | es | Seller Hub | Venta en línea |
    | fr | Seller Hub | Vente en ligne |
    | he | Seller Hub | מכירה מקוונת |
    | it | Seller Hub | Vendita online |
    | ko | Seller Hub | 온라인 판매 |
    | pt-BR | Seller Hub | Venda online |
    | zh-CN | Seller Hub | 在线销售 |
    | zh-HK | Seller Hub | 網上銷售 |

  - `types/sellerHub.ts`: `SellerPlatform` (the columns of section 4, `category`, `mode`,
    `capabilities`, `requirements` as string unions with the values of Task 1; dates as
    strings), `SavePlatform` (what `SavePlatformDto` takes), `SellerChannel`,
    `SaveChannel = Partial<Pick<SellerChannel, 'status' | 'appliedOn' | 'sellerId' | 'contact' | 'notes'>>`.
  - `services/api.ts`: at the end of the file, a section comment like the others and

    ```ts
    export const sellerHubApi = {
      platforms: () => request<{ items: SellerPlatform[] }>('/seller-hub/platforms'),
      createPlatform: (body: SavePlatform & { id: string }) =>
        request<SellerPlatform>('/seller-hub/platforms', { method: 'POST', body: JSON.stringify(body) }),
      updatePlatform: (id: string, body: SavePlatform) =>
        request<SellerPlatform>(`/seller-hub/platforms/${encodeURIComponent(id)}`, {
          method: 'PUT',
          body: JSON.stringify(body),
        }),
      channels: () => request<{ items: SellerChannel[] }>('/seller-hub/channels'),
      saveChannel: (platformId: string, body: SaveChannel) =>
        request<SellerChannel>(`/seller-hub/channels/${encodeURIComponent(platformId)}`, {
          method: 'PUT',
          body: JSON.stringify(body),
        }),
    };
    ```
- **Done-check**: in `dashboard/`: `npm run i18n:check` passes and
  `node --experimental-strip-types --test "src/utils/features.test.ts"` passes (with the
  typecheck once the page of Task 6 exists).

### Task 6: The page
- **Files to touch** (all new): `dashboard/src/pages/SellerHub.tsx`,
  `dashboard/src/pages/SellerHub.css`, and in `dashboard/src/components/seller-hub/`:
  `labels.ts`, `labels.test.ts`, `OnboardingTab.tsx`, `ChannelModal.tsx`, `MarketplacesTab.tsx`,
  `PlatformForm.tsx`; `dashboard/src/i18n/marketing/gu/seller-hub.json`,
  `dashboard/src/i18n/marketing/hi/seller-hub.json`.
- **Change**:
  - **`SellerHub.tsx`**: root `<div className="seller-hub-page">`; `PageHeader` title
    "Seller Hub", subtitle "Apply to every marketplace and see where each application stands";
    `useDocumentTitle('Seller Hub')`; `PageTabs` with `prefix="sh"` and tabs `onboarding`
    ("Onboarding") and `marketplaces` ("Marketplaces"); one
    `<div role="tabpanel" id="page-panel" aria-labelledby={`tab-${tab}`}>`. Two queries:
    `['seller-hub', 'platforms']` and `['seller-hub', 'channels']`, passed to the tabs. While
    loading, one paragraph "Loading…"; on an error, `LoadError` with a retry.
    Above the tabs one note: **"Artha does not send products, prices or stock to a marketplace
    yet. Use this page to apply and to keep track."**
  - **`labels.ts`**: `STATUS_LABEL`, `CATEGORY_LABEL`, `MODE_LABEL`, `CAPABILITY_LABEL`,
    `REQUIREMENT_LABEL` as `Record<…, string>` in English, and
    `isStale(lastVerifiedAt: string, today: Date): boolean` (more than 90 days). Labels:
    - statuses: Not started, Documents ready, Applied, Under review, Approved, Live, Suspended
    - categories: All categories, Fashion and beauty, Quick commerce, B2B and export, Open network
    - modes: API, Excel upload, ONDC, By hand
    - capabilities: Create listings, Change prices, Change stock, Read orders, Update orders
    - requirements: GSTIN; GSTIN or Enrolment ID/UIN; PAN; Bank account; Pickup address; GST certificate; PAN card;
      Cancelled cheque; Address proof; Business proof (registration, Udyam or Shop Act);
      ID proof (not Aadhaar); Signature of the owner or authorised person; Trademark certificate or
      brand letter; Brand logo;
      Barcodes (EAN or UPC); FSSAI licence; Cosmetics manufacturing licence; Legal Metrology
      certificate; Import Export Code (IEC); Payoneer account; TAN; CIN; Other paper (for `other`,
      show the note as the name instead)
  - **`OnboardingTab.tsx`**: uses only marketplaces with `isActive` true, also for the super admin (the
    API sends them the hidden ones too, and a first save on a hidden one gives 404). A line "{{live}} live, {{busy}} in progress, {{total}} marketplaces"
    (in progress = documents_ready, applied, under_review, approved); buttons "Board" and
    "Table" (`aria-pressed`), the choice kept in `localStorage` key `seller-hub-view` inside
    `try/catch`. A marketplace without a tracker row counts as `not_started`.
    - Board: seven columns with a heading and a count, side by side in a box that scrolls
      sideways. A card shows the name, "Needs approval" when `needsApproval`, the applied date,
      a `<select aria-label="Status of {{name}}">` that saves at once, and a button "Details".
    - Table: columns Marketplace, Group, Approval, Status (the same select), Applied on, Seller
      id, and "Details".
    - A changed select shows the new status at once (`onMutate` writes the query cache) and
      goes back with an error toast when the request fails. On the board the card then sits in another
      column, so its select is a new element and the keyboard focus is lost: give each select
      `id={`sh-status-${platform.id}`}`, remember the id of the select that was just changed (again
      when a failed change goes back). In an effect on the channel data, focus that id when
      `document.activeElement` is `document.body`, and forget it in either case, so that a later refetch
      or a save in the Details window never moves the focus to an old card.
  - **`ChannelModal.tsx`** (uses `components/Modal.tsx`): status, applied on
    (`type="date"`), seller id, contact, notes, and below the papers this marketplace asks for
    ("Always asked" and "Asked in some cases", with their notes) and its links "Sign up" and
    "Seller panel". Buttons "Cancel" and "Save". An empty date is sent as `null`, never as `''`.
    `useUnsavedWarning(dirty)` covers leaving the page; for Escape, a click outside, the X and
    "Cancel" use one function for the `onClose` of the Modal:
    `const close = () => { if (!dirty || window.confirm(mt('Close without saving? Your changes will be lost.'))) onClose(); };`.
    The note under the contact field: "Name, email or phone of your account manager at the marketplace."
  - **`MarketplacesTab.tsx`**: a card per marketplace, grouped by category: name, chips for
    approval and mode ("Route: Excel upload"), papers, fees with the text "Indicative. Check in
    the seller panel.", the API note, the capabilities under "Its API can" (left out when
    empty), links "Fees page", "Papers page", "Sign up", and "Checked on {{date}}". When
    `isStale`, an orange chip "Check again". Links get `target="_blank" rel="noreferrer"`.
    With `isOwnerKey(role, allowedFeatures)` (from `useRole()`), a button "Add marketplace" and
    "Edit" on each card, and hidden ones shown dimmed with the chip "Hidden".
  - **`PlatformForm.tsx`** (in a `Modal`): every field of `SavePlatformDto`; for a new one also
    the id, filled from the name (lower case, other characters become `-`) and editable. Papers:
    one row per requirement with a select for the paper, a select "Always" / "Only if", a note
    and a remove button, plus "Add paper". A button "I checked this today" sets
    `lastVerifiedAt` to today's date in India (`Asia/Kolkata`). Empty link fields are sent as
    `null`. For an existing one, a checkbox "Show to customers" (`isActive`) with the text
    "Hiding it also removes it from customers' boards. Their notes stay saved." A new one starts with
    category `all`, approval no, mode `manual`, no capabilities, no papers, empty texts and links,
    `isActive: true` and today as the checked date. Build the request field by field from
    `SavePlatform` (plus `id` for a new one); never spread the loaded row, because the API refuses
    `id`, `sortOrder`, `createdAt` and `updatedAt`. Same `useUnsavedWarning(dirty)` and
    `close` function as in `ChannelModal`.
  - **Text**: every text goes through `const mt = useMt();` (`dashboard/src/i18n/marketing.ts`)
    as a literal, `mt('Board')`; labels from `labels.ts` as `mt(STATUS_LABEL[s])`. Names, fee
    notes, paper notes and API notes come from the server and are shown as they are, in English.
    Add every new English text, including all labels, to `gu/seller-hub.json` and
    `hi/seller-hub.json`. All files of a language are loaded together, so a text that already
    has a translation in another file there is **not** added again. Read that
    translation first: if it means something else there (`Signature` is the name at the end of a Google
    review reply), use a different English text here. Keep `{{…}}` tokens unchanged.
  - **CSS**: `SellerHub.css` opens with `.seller-hub-page { … }`; every other selector starts
    with `.seller-hub-page`, also inside `@media` (a test checks it). Colours only through the
    theme variables, so dark mode needs nothing extra. Copy the tab styles `.aw-tabs`,
    `.aw-tab`, `.aw-tab.active` from `components/ai-workforce/workforce.css` as
    `.seller-hub-page .sh-tabs` and so on. The global `select` rule is `width: 100%` with large
    padding: give the selects in cards and cells their own size.
  - Every `input`, `select` and `textarea` has a `<label>` around it or an `aria-label`.
  - **`labels.test.ts`** (node test, like `utils/features.test.ts`): every value of the five
    label maps has a translation in the gu and in the hi files; the keys of the label maps equal
    the arrays in `src/modules/seller-hub/seller-platforms.ts` (read as text, as
    `features.test.ts` reads the API file); `isStale` is false on day 90 and true on day 91.
- **Pattern to copy**: page `dashboard/src/pages/AiWorkforce.tsx`; query, mutation and toasts
  `dashboard/src/components/wa-tools/InvoicesTab.tsx`; CSS `dashboard/src/pages/WaTools.css`;
  rows that can be added and removed `dashboard/src/components/wa-tools/InvoiceForm.tsx`.
- **Done-check**: in `dashboard/`: `npm run lint`, `npm run typecheck`, `npm test`,
  `npm run i18n:check` and `npm run build` pass with no failure that was not there before.

### Task 7: Report
- **Files to touch**: `docs/pipeline/reports/012-impl.md`.
- **Change**: as `AGENTS.md` describes, with the real output of every command. Commit with it this plan
  file: it is not in the base commit, so copy it from the owner's folder `D:\testing\OpenWA`. Do not
  commit `docs/seller-hub/`: the GitHub repository is public and those files are the owner's plans.
- **Done-check**: the file exists and covers every task.

## 4. Data model and API changes

- **Entities and columns** (data database):

  `seller_platforms` (one list for the whole server)

  | Column | Type (migration) | Null | Default |
  |---|---|---|---|
  | `id` | varchar 40, primary | no | |
  | `name` | varchar 80 | no | |
  | `category` | varchar 20 | no | |
  | `needsApproval` | boolean | no | false |
  | `mode` | varchar 10 | no | |
  | `capabilities` | text (`jsonColumnType()`) | no | |
  | `apiNote` | text | no | |
  | `requirements` | text (`jsonColumnType()`) | no | |
  | `feeNotes` | text | no | |
  | `signupUrl`, `panelUrl`, `feeSourceUrl`, `docsSourceUrl` | varchar 500 | yes | |
  | `lastVerifiedAt` | varchar 10 (`YYYY-MM-DD`) | no | |
  | `isActive` | boolean | no | true |
  | `sortOrder` | integer | no | 0 |
  | `createdAt`, `updatedAt` | datetime | no | CURRENT_TIMESTAMP |

  `seller_channels` (one row per business and marketplace)

  | Column | Type (migration) | Null | Default |
  |---|---|---|---|
  | `id` | varchar 36, primary, uuid | no | |
  | `businessId` | varchar 36 | no | |
  | `platformId` | varchar 40 | no | |
  | `status` | varchar 20 | no | `'not_started'` |
  | `appliedOn` | varchar 10 | yes | |
  | `sellerId` | varchar 80 | yes | |
  | `contact` | varchar 200 | yes | |
  | `notes` | text | yes | |
  | `createdAt`, `updatedAt` | datetime | no | CURRENT_TIMESTAMP |

  Unique index `UQ_seller_channels_business_platform` on (`businessId`, `platformId`), the same
  name in the entity's `@Index`. `createdAt` / `updatedAt` are `@CreateDateColumn()` and
  `@UpdateDateColumn()`.
- **Migration**: `src/database/migrations/1794000000000-AddSellerHub.ts`. Plan 009 uses
  1793900000000. `portableTable` makes the same code work on SQLite and PostgreSQL.
- **Rollback**: `down` drops both tables; the trackers and any edited marketplace data are lost.
  Nothing else changes.
- **API**: the 5 routes of Task 4 under `/api/seller-hub`. Errors have Nest's default shape: 400
  validation, 401 no key, 403 role or feature, 404 unknown marketplace, 409 id already used.

## 5. Security

- **Authorization per endpoint**: reads and the tracker need `OPERATOR` and the feature
  `sellerHub` (or the page `/seller-hub`); changing the marketplace list needs the super admin.
  `businessId` always comes from the key, never from the request, and every tracker query
  filters by it. Keys limited to chosen WhatsApp numbers are refused (`@RequireUnscopedKey`).
- **Input validation**: the DTOs of Task 3; unknown fields are refused by the global pipe. Links
  must be `https`, so `javascript:` can never reach an `href`.
- **Secrets**: none. The page has no field for a marketplace password or key. Do not add one.
- **Personal data**: `contact` may hold the name, email or phone of an account manager at a
  marketplace. It is erased with the business. It is not written to logs: the audit trail keeps
  only field names for these routes.
- **Abuse cases**: a customer can save at most one row per marketplace, so storage is bounded.
  The server fetches none of the links.

## 6. Scale

- **Queries**: `seller_platforms` is read whole (about 14 rows). `seller_channels` is read by
  `businessId`, the first column of the unique index.
- **N+1 and pagination**: none; the tracker list is capped at 200 rows.
- **Caching and rate limits**: the global throttler applies; React Query caches for 30 seconds.
- **What breaks first at 100x users**: nothing in this part.

## 7. Tests

- `seller-platforms.spec.ts`: as in Task 1.
- `1794000000000-AddSellerHub.spec.ts`: `up` twice; save and read both entities (JSON columns
  come back as arrays); a second row with the same business and marketplace is refused; `down`
  drops both tables.
- `seller-hub.service.spec.ts`:
  - the seed fills an empty table once; after an edit, a second `seedPlatforms()` changes nothing;
  - `onModuleInit` does not throw when the table is missing;
  - hidden marketplaces are left out unless `includeHidden`;
  - create refuses an id in use (409), update refuses an unknown id (404); a doubled paper, `other`
    without a note and a date in the future are refused (400); two `other` papers with notes pass;
  - business A's tracker row is not in business B's list, and B saving the same marketplace
    makes its own row and leaves A's as it was;
  - a partial save keeps the other fields; `null` and `''` clear a text, `null` clears `appliedOn`;
  - a first save on an unknown or hidden marketplace gives 404, and on a hidden one that already
    has a row works;
  - two first saves at the same time (`Promise.all`) leave one row and both resolve.
- DTO cases with `plainToInstance` + `validate`, as in
  `src/modules/ai-workforce/ai-workforce.controller.spec.ts`: `javascript:alert(1)`, `http://…`,
  a 31st of February, `appliedOn: ''`, `status: null`, an unknown status, an unknown paper and an extra
  field are refused; a valid body, `signupUrl: null` and `appliedOn: null` pass.
- `role-coverage.spec.ts` and `test/tenant-isolation.e2e-spec.ts`: as in Task 4.
- Dashboard: `labels.test.ts`, `features.test.ts`; the CSS scope, label and translation tests
  that already exist cover the new files.
- **By hand (reviewer or owner)**: the five statements of section 1; the board at 375 px width;
  dark mode; the page in Gujarati; tabs and selects with the keyboard only.

## 8. Legal flag

NO. No new third party gets data, no payment, no identity documents. The one personal detail is a
contact name typed by the customer. Plan 013 stores tax and bank details and has the flag YES.

## 9. Risks and open questions

- **Risk: fees and rules go out of date.** They are notes with a source and a date, marked
  "Indicative", editable by the super admin, and flagged after 90 days.
- **Risk: existing keys do not get the page.** The feature list of a key is copied when the key is
  made. The super admin adds "Seller Hub" to a customer in API Keys or Workspaces.
- **Risk: merge conflicts with plans 009 and 015** in `dashboard/src/services/api.ts`,
  `openapi.json`, `src/app.module.ts`, `src/database/data-source.ts`, `src/modules/auth/features.ts`
  and `business-erasure.ts`.
  Merge one first, then regenerate `openapi.json` on the other with `npm run openapi:export`;
  never merge that file by hand. Migration numbers do not clash: 009 has 1793900000000, this plan
  1794000000000, plan 013 1794100000000, plan 015 1794500000000.
- **Not checked**: some facts of section 10 come from secondary sources and say so; nothing
  behind a seller login was seen.
- **Open question for the owner** (does not block this plan): may the roadmap in `docs/seller-hub/` be
  committed to the public repository? Until they say so it stays local.

## 10. The 14 marketplaces (seed)

Checked on 2026-12-29 from the marketplaces' own pages where possible. "secondary" means a guide
by another company said it. In the lists, `key` alone is `need: 'must'`; `key?` is `need: 'if'`
with the note in brackets as `note`. A note in brackets after a `must` key is also its `note`. A line
break inside a text is a space, and `\"` is a plain quote.

**1. `amazon-in`, Amazon India**: `all`, approval no, mode `api`
- capabilities: createListing, updatePrice, updateStock, pullOrders
- requirements: gstin; bank; pickup_address (In the state of your GSTIN); pan? (Instead of a
  GSTIN, only for GST-exempt goods such as books); gst_certificate? (If the GST check fails: form
  REG-06 with Annexures A and B)
- apiNote: "Selling Partner API. Artha must first register with Amazon as a public developer and
  pass a security review. Until then: Amazon's own upload file in Seller Central."
- feeNotes: "Referral fee 0% under ₹1,000 in most categories since 16 March 2026, and a percentage above that.
  In some categories 0% stops earlier (books at ₹250; many phone and PC accessories, pet food and
  supplements at ₹300; many beauty products at ₹500), and in some, such as mobiles and laptops,
  the fee starts from the first rupee. Closing fee and shipping are extra. 18% GST on all fees."
- signupUrl `https://sellercentral.amazon.in/seller/onboarding`, panelUrl
  `https://sellercentral.amazon.in`, feeSourceUrl `https://sell.amazon.in/fees-and-pricing`,
  docsSourceUrl `https://sell.amazon.in/sell-online/seller-registration-guide`

**2. `flipkart`, Flipkart**: `all`, approval no, mode `api`
- capabilities: createListing, updatePrice, updateStock, pullOrders
- requirements: gstin (Books may start without it); bank; pickup_address; signature;
  gst_certificate (Named in Flipkart's 2024 guide; its 2026 guide asks only for the GSTIN); pan_card
  (Named in Flipkart's 2024 guide); address_proof (Named in Flipkart's 2024 guide); id_proof? (Some Flipkart guides ask for it);
  cancelled_cheque? (Some Flipkart guides ask for it)
- apiNote: "Marketplace Seller API. Artha must first become an approved Flipkart API partner;
  sellers then connect by login. Never share your own Flipkart API key with anyone: Flipkart
  forbids it. The API can only list products that already have a Flipkart product id."
- feeNotes: "Commission 0% below ₹1,000 in every category, and 0% on all fashion. A fixed fee by
  seller tier and shipping are extra. A collection fee is named by secondary sources only. 18%
  GST on fees."
- signupUrl and panelUrl `https://seller.flipkart.com`, feeSourceUrl
  `https://seller.flipkart.com/fees-and-commission`, docsSourceUrl
  `https://seller.flipkart.com/seller-blog/flipkart-seller-registration`

**3. `meesho`, Meesho**: `all`, approval no, mode `file`
- capabilities: updateStock, pullOrders
- requirements: gstin_or_enrolment (With an Enrolment ID/UIN or a Composition GSTIN you sell
  only within your own state, up to a yearly sales limit: ₹40 lakh and ₹1.5 crore, half of that in
  north-eastern states); bank
- apiNote: "No public API. Meesho gives order and stock access to approved partners on request (secondary
  source); creating a catalogue by API was not found."
- feeNotes: "0% commission. Shipping is charged, with 18% GST on it."
- signupUrl `https://supplier.meesho.com/panel/v3/new/auth/signup`, panelUrl
  `https://supplier.meesho.com/panel/v3/new/root/login`, feeSourceUrl
  `https://supplier.meesho.com/pricing`, docsSourceUrl `https://supplier.meesho.com/dont-have-gst`

**4. `jiomart`, JioMart**: `all`, approval no, mode `file`
- capabilities: updateStock, pullOrders
- requirements: gstin (Books are exempt); pan_card; address_proof; cancelled_cheque; brand_proof?
  (If you sell a brand); fssai? (For food)
- apiNote: "API logins come from JioMart's category manager (secondary source). No public documentation was
  found."
- feeNotes: "Commission 0% up to ₹1,000 in most departments; above that 1% to 33.5% by category (phone cases
  about 25%), so check yours. Under 'Local Shops' and for some goods such as pharmacy, plants,
  flowers and cakes it starts above ₹300 or from the first rupee. Fixed fee ₹0 up to ₹1,000, ₹30
  above. Shipping from ₹38 for the first 0.5 kg. GST is extra."
- signupUrl and panelUrl `https://seller.jiomart.com`, feeSourceUrl
  `https://identity.seller.jiomart.com/jiomartseller/fees-and-payments`, docsSourceUrl
  `https://identity.seller.jiomart.com/jiomartseller/faqs`

**5. `snapdeal`, Snapdeal**: `all`, approval no, mode `file`
- capabilities: createListing, updatePrice, updateStock, pullOrders
- requirements: gstin; bank; pickup_address; pan (Secondary source); tan? (Where it applies);
  cancelled_cheque? (If asked); brand_proof? (If asked)
- apiNote: "Snapdeal documents a seller API for listings, price, stock and orders; the key is
  given on request."
- feeNotes: "The sign-up page says \"0% Commission*\" and does not explain the star. Logistics,
  payment collection and packaging charges may apply (secondary source)."
- signupUrl `https://setu.snapdeal.com/`, panelUrl null, feeSourceUrl `https://setu.snapdeal.com/`,
  docsSourceUrl `https://unicommerce.com/blog/how-to-sell-on-snapdeal-guide/`

**6. `myntra`, Myntra**: `fashion`, approval **yes**, mode `file`
- capabilities: createListing, updateStock, pullOrders
- requirements: pan_card; gst_certificate; cancelled_cheque; signature; brand_proof (Or a NOC on
  the brand owner's letterhead)
- apiNote: "Myntra has a partner API, given through the account manager after approval. Its
  listing API takes Myntra's own file format."
- feeNotes: "By agreement. Myntra asks no onboarding fee or deposit, but takes a one-time 'growth enablement
  charge' from a new seller's payouts and gives it back as ad credits; the amount is in its
  agreement. New Indian D2C brands can apply for a 0% commission programme (Rising Stars,
  announced January 2026)."
- signupUrl and panelUrl `https://partners.myntrainfo.com`, feeSourceUrl
  `https://partners.myntrainfo.com`, docsSourceUrl
  `https://partners.myntrainfo.com`

**7. `ajio`, AJIO**: `fashion`, approval **yes**, mode `file`
- capabilities: updateStock, pullOrders
- requirements: gstin (Regular GSTIN only, not composition); pan_card; bank; address_proof;
  cancelled_cheque; brand_proof; cin? (For companies); tan? (Where it applies)
- apiNote: "The account manager switches on API access for orders and stock. Listings are made by
  hand (secondary source)."
- feeNotes: "By agreement when you register: it depends on category and brand. Shipping by
  number, volume and distance. GST is extra."
- signupUrl and panelUrl `https://seller.ajio.com/ajiocommerce/`, feeSourceUrl and docsSourceUrl
  `https://seller.ajio.com/ajiocommerce/faq/`

**8. `nykaa`, Nykaa**: `fashion`, approval **yes**, mode `file`
- capabilities: updateStock, pullOrders
- requirements: gst_certificate (This list is from secondary sources); pan_card; cancelled_cheque; address_proof; signature (With
  stamp); brand_proof; legal_metrology; manufacturing_licence? (For cosmetics); fssai? (For
  products that are eaten); iec? (For imported products, not confirmed for Nykaa; imported
  cosmetics also need the import registration certificate, Form COS-2, which Nykaa's list still calls
  Form 43)
- apiNote: "Nykaa's team gives the API login for orders and stock. New listings use Nykaa's Excel templates
  (secondary source). Nykaa Fashion has its own sign-up:
  https://www.nykaafashion.com/cp/sellonnykaa"
- feeNotes: "By agreement. Third-party guides say 15% to 30%; no official rate card was found."
- signupUrl `https://www.nykaa.com/sellonnykaa/lp`, panelUrl `https://seller.nykaa.com/login`,
  feeSourceUrl and docsSourceUrl `https://unicommerce.com/blog/how-to-sell-on-nykaa/`

**9. `blinkit`, Blinkit**: `quick`, approval no, mode `manual`
- capabilities: none
- requirements: gst_certificate; bank; signature; logo; barcode; brand_proof? (For a brand);
  fssai? (For food); pan_card? (Secondary source); cancelled_cheque? (Secondary source)
- apiNote: "Listing is by hand in Blinkit's Seller Hub. An API exists only for purchase orders of
  chosen vendors (secondary source)."
- feeNotes: "Registration is free, but Blinkit charges a Product ID activation fee for each product you
  activate; it comes back as credit for Blinkit ads (secondary sources say about ₹25,000 per
  product and area). Then: commission by category (about 2% to 18%), about ₹5 per unit to bring
  stock in, storage per unit per day, a fulfilment fee per order, and fees for customer returns
  and for taking stock back. The amounts are from secondary sources; the exact ones show after
  login."
- signupUrl and panelUrl `https://seller.blinkit.com`, feeSourceUrl
  `https://seller.blinkit.com/fees-commission`, docsSourceUrl `https://seller.blinkit.com/faq`

**10. `zepto`, Zepto**: `quick`, approval **yes**, mode `manual`
- capabilities: none
- requirements: pan_card; gst_certificate; cancelled_cheque; signature; brand_proof (Or a NOC);
  fssai? (For food; secondary source)
- apiNote: "An API exists only for purchase orders of approved vendors (secondary source)."
- feeNotes: "By agreement. No official rate card was found."
- signupUrl `https://brands-onboarding.zepto.co.in`, panelUrl null,
  feeSourceUrl null, docsSourceUrl `https://brands.zepto.co.in`

**11. `instamart`, Swiggy Instamart**: `quick`, approval **yes**, mode `manual`
- capabilities: none
- requirements: gst_certificate (This list is from secondary sources; Swiggy's page names no papers); pan_card; cancelled_cheque; brand_proof; fssai? (For food)
- apiNote: "An API exists only for purchase orders of approved vendors (secondary source)."
- feeNotes: "By agreement. No official rate card was found."
- signupUrl `https://www.swiggy.com/instamart-partner`, panelUrl null, feeSourceUrl null,
  docsSourceUrl `https://base.com/en-IN/blog/?p=24097`

**12. `indiamart`, IndiaMART**: `b2b`, approval no, mode `manual`
- capabilities: none
- requirements: gstin (Asked on the form; the page does not say it is compulsory);
  gst_certificate? (For paid plans); cancelled_cheque? (For paid plans)
- apiNote: "Leads only: paid sellers can have their leads sent to a CRM. There is no API for
  products."
- feeNotes: "Basic listing is free. Paid plans for one year, before tax (October 2026): Mini
  Dynamic Catalog ₹40,000, TrustSEAL Pro ₹60,000, Maximiser Pro ₹85,000."
- signupUrl and panelUrl `https://seller.indiamart.com`, feeSourceUrl
  `https://help.indiamart.com/knowledge-base/paid-services-of-indiamart`, docsSourceUrl
  `https://help.indiamart.com/knowledge-base/how-to-start-selling`

**13. `etsy`, Etsy**: `b2b`, approval no, mode `manual`
- capabilities: none
- requirements: gstin (Regular and active); pan (Your personal PAN, also for a business);
  payoneer
- apiNote: "Etsy's API is closed to new apps that serve many sellers; a seller can only make an
  app for their own shop."
- feeNotes: "$10 once to open a shop, $0.20 per listing for 4 months, 6.5% transaction fee, 5% +
  ₹25 per order for payments, 0.05% regulatory fee. Orders that come from
  Etsy's own ads elsewhere cost 15% more (12% for shops over $10,000 a year); smaller shops can switch
  this off. 2.5% if Etsy has to convert the currency. New shops in India can sell only outside
  India."
- signupUrl `https://www.etsy.com/sell`, panelUrl null, feeSourceUrl
  `https://help.etsy.com/hc/en-us/articles/115014483627`, docsSourceUrl
  `https://help.etsy.com/hc/en-us/articles/6742925359255`

**14. `ondc`, ONDC (through a seller app)**: `network`, approval **yes**, mode `ondc`
- capabilities: none
- requirements: pan; bank; gstin? (Where it applies; Zoho Vikra and Fynd ask for it);
  gst_certificate? (Zoho Vikra); address_proof? (Zoho Vikra); cancelled_cheque? (Zoho Vikra);
  business_proof? (Zoho Vikra: Shop and Establishment certificate); signature? (Fynd); logo?
  (Fynd); fssai? (For food)
- apiNote: "You join through a seller app such as Mystore, Zoho Vikra or Fynd; each has its own
  sign-up. Mystore also asks for Aadhaar: give it to Mystore directly, not to Artha."
- feeNotes: "The seller app sets its own fee (Fynd advertises 3%), plus the buyer app's fee and
  delivery."
- signupUrl `https://www.mystore.in/en/seller/register`, panelUrl null, feeSourceUrl
  `https://fynd.com/ondc-seller-app`, docsSourceUrl
  `https://www.zoho.com/commerce/help/vikra-seller/`
