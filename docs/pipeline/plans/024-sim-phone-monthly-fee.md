# Plan 024: Monthly fee per SIM phone, taken from the wallet

| | |
|---|---|
| Status | APPROVED by owner on 2026-12-31 ("do it all yourself"); built by Claude on `feature/015-sim-phone`, see `reports/023-027-impl.md` |
| Branch | `feature/024-sim-phone-monthly-fee` |
| Base | `feature/015-sim-phone` at `991eab19` (the reviewer diffs against this) |
| Size | about 6 hours of work |
| Legal flag | YES (a payment; see section 8) |

> The implementer has not seen the planning conversation. Everything needed is in this file,
> `docs/pipeline/PROJECT.md`, `docs/pipeline/SIM-PHONE-ROADMAP.md` and the code. Leave no design choice open.

## 1. Goal and user outcome

- **Who**: the platform admin sets one price; every business that pays through the wallet is charged it for each
  paired phone, every 30 days.
- **Why now**: owner decision 2026-12-30: SIM phone is sold as "a fee per phone per month". Calls and SMS go out on the
  customer's own SIM, so we pay no telecom cost. Today nothing is charged.
- **How we will know it works**:
  1. Admin sets "SIM phone, per month" to ₹299 in Wallet admin. A wallet business with ₹500 pairs a phone: the wallet
     shows a charge of ₹299 described "SIM phone <name>, 30 days", and the balance is ₹201.
  2. With ₹100 in the wallet, pairing fails with "Not enough wallet balance: ₹299.00 needed, ₹100.00 available.
     Recharge the wallet first." and no phone is added.
  3. 30 days later the hourly job charges again; if the wallet cannot pay, dialing and SMS from that phone answer
     "This phone's monthly fee is due. Recharge the wallet and try again." After a recharge the next dial pays and works.
  4. A business that does not pay through the wallet (`wallet.enabled` false), or a price of 0, is never charged and
     never blocked.
  5. Two hourly runs at once never charge the same phone twice for the same period.

## 2. In scope / Out of scope

**In scope**
- Platform price setting (one number for all businesses), charge at pairing, hourly renewal job, block when unpaid,
  admin input, "Fee due" badge on the phone list, tests, migration.

**Out of scope** (do not build, even if it looks easy)
- Per-business prices, discounts, refunds when a phone is removed mid-month (no refund: say so in the admin hint),
  invoices, a free trial period, charging for AI call minutes.
- Any change to message billing.

## 3. Tasks

### Task 1: migration
- **Files to touch**: `src/database/migrations/1794530000000-AddSimPhoneFee.ts` (new),
  `src/database/add-sim-phone.spec.ts` (extend).
- **Change**: class `AddSimPhoneFee1794530000000`, idempotent like `1794520000000-AddSimPhoneApiKey.ts`:
  - `sim_phones.paidUntil`: date-time, nullable, no default. Use the same date-time type mapping that
    `src/database/portable-table.ts` applies to `'datetime'` (SQLite `datetime`, PostgreSQL `timestamp`); read that
    file and reuse its helper if it exports one.
  - `wallet_settings.simPhoneMonthPaise`: `integer`, not null, default `0`.
  - `down` drops both if present.
  In `add-sim-phone.spec.ts`: run `up` twice (idempotent) and `down`, like the existing `AddSimPhoneApiKey` case.
- **Pattern to copy**: `src/database/migrations/1794520000000-AddSimPhoneApiKey.ts`.
- **Done-check**: `npx jest src/database/add-sim-phone.spec.ts` passes.

### Task 2: entity fields
- **Files to touch**: `src/modules/sim-phone/entities/sim-phone.entity.ts`,
  `src/modules/wallet/entities/wallet-settings.entity.ts`.
- **Change**:
  - `SimPhone.paidUntil: Date | null` — `@Column({ type: dateColumnType(), nullable: true, transformer: DateTransformer })`,
    doc comment: "End of the 30 days already paid for. Null: paired before fees existed, gets one free period."
  - `WalletSettings.simPhoneMonthPaise: number` — `@Column({ type: 'integer', default: 0 })`.
- **Pattern to copy**: `lastSeenAt` in the same entity.
- **Done-check**: `npx tsc --noEmit -p tsconfig.json` exits 0.

### Task 3: price in the wallet service and controller
- **Files to touch**: `src/modules/wallet/wallet.service.ts`, `src/modules/wallet/wallet.controller.ts`,
  `src/modules/wallet/wallet.spec.ts`.
- **Change**:
  - `async simPhoneMonthPaise(): Promise<number>` — reads the settings row (`id: SETTINGS_ID`), returns its
    `simPhoneMonthPaise` or 0 when there is no row.
  - `async setSimPhoneMonthPaise(paise: number): Promise<number>` — `this.settings.save({ id: SETTINGS_ID, simPhoneMonthPaise: paise })`
    then returns the stored value. Check that saving only this field keeps `ratesPaise` (TypeORM `save` with a partial
    object updates only given columns on an existing row; add a test that proves it).
  - `overview(...)` response gets `simPhoneMonthPaise` (all callers: the customer sees the price too).
  - Controller: `@Put('admin/sim-phone-fee')`, body DTO `{ monthPaise: number }` with `@IsInt() @Min(0) @Max(1_000_000)`
    (₹10,000 cap), first line `WalletController.assertPlatformAdmin(apiKey)`, exactly like `@Put('admin/rates')`
    at line 195.
- **Pattern to copy**: `setDefaultRates` and the `admin/rates` route.
- **Done-check**: `npx jest src/modules/wallet` passes; new cases: non-admin gets 403, admin sets 29900 and overview
  returns it, rates are unchanged after.

### Task 4: charge at pairing, renew hourly, block when unpaid
- **Files to touch**: `src/modules/sim-phone/sim-phone.service.ts`, `src/modules/sim-phone/sim-phone.module.ts`.
- **Change**:
  - Module: add `WalletModule` to `imports` (it exports `WalletService` and imports none of the SIM modules).
  - Constructor: add `@Optional() private readonly wallet?: WalletService` as the LAST parameter (after `keys`), so the
    hand-built tests keep working.
  - Constants: `const FEE_DAYS = 30; const FEE_TICK_MS = HOUR_MS;`
  - New private method:
    ```ts
    /** Pays the next 30 days of a phone from its business's wallet. False when the wallet cannot pay. */
    private async payMonth(phone: SimPhone, m?: (em: EntityManager) => Promise<void>): Promise<boolean>
    ```
    1. `fee = await this.wallet?.simPhoneMonthPaise() ?? 0`.
    2. If `!this.wallet || fee <= 0 || !(await this.wallet.paysByWallet(phone.businessId))`: set
       `paidUntil = now + FEE_DAYS` (free) and return true. (Run the optional `m` callback in a plain transaction.)
    3. `start = max(phone.paidUntil ?? now, now)`; `until = start + FEE_DAYS days`.
    4. `await this.wallet.spend(phone.businessId, fee, \`SIM phone ${phone.name}, 30 days\`, \`sim-month:${phone.id}:${start.toISOString().slice(0, 10)}\`, async em => { await m?.(em); await em.update(SimPhone, { id: phone.id }, { paidUntil: until }) })`.
       For a phone not inserted yet (pairing) the callback inserts it first (see below).
    5. `BadRequestException` from `spend` → return false. A unique-constraint error (`isUniqueConstraintError` from
       the same place `wallet.service.ts` imports it) → the period was already paid by a parallel run: reload the
       phone and return `paidUntil > now`.
  - `pair(...)`: create the id first with `randomUUID()` (from `crypto`), then call `payMonth` for a phone object that is
    not saved yet, with a callback that inserts the phone row (same fields as today plus `id`). If it returns false,
    throw `BadRequestException` with the wallet's message (let the `spend` error pass through instead of returning
    false in this one caller: add a parameter `throwIfUnpaid = false`). The pairing code is already consumed: that is
    accepted; the customer makes a new code after recharging.
  - New private `async assertPaid(phone: SimPhone): Promise<void>`: if `phone.paidUntil === null` → set it to
    now + FEE_DAYS without charge (the one free period for phones paired before this plan) and return. If
    `phone.paidUntil > now` return. Else `if (!(await this.payMonth(phone))) throw new BadRequestException("This phone's monthly fee is due. Recharge the wallet and try again.")`.
  - Call `assertPaid` in: `startCall` (covers dashboard dial and AI dialer calls through `SimLine`), `sendSms`, and
    `onAiCall` (there: on failure refuse the AI call the same way it is refused when `aiCalling` is not allowed, do not
    throw out of the socket handler).
  - `onModuleInit`: start `this.feeTimer = setInterval(() => void this.renewDue().catch(err => this.logger.warn(...)), FEE_TICK_MS)`
    and `.unref()`; clear it in `onModuleDestroy`.
  - `async renewDue(): Promise<number>` (public for tests): phones with `paidUntil` not null and `<= now`, `take: 200`,
    ordered by `paidUntil`. For each, `payMonth`. On false, once per phone and period (in-memory
    `Set` of `${id}:${paidUntil}`), `this.wallet.notify(businessId, 'SIM phone fee due', \`${name} stops calling and sending SMS until the wallet is recharged.\`)`.
    Returns how many were paid.
- **Pattern to copy**: the `setInterval` + `unref` in `src/modules/ai-calling/call-outcome.service.ts:67`; the
  idempotent ledger reference in `WalletService.chargeMessage`.
- **Done-check**: `npx jest src/modules/sim-phone` passes (old tests unchanged, wallet absent there = free).

### Task 5: dashboard
- **Files to touch**: `dashboard/src/components/WalletAdmin.tsx`, `dashboard/src/services/api.ts`,
  `dashboard/src/components/sim-phone/Phones.tsx`, `dashboard/src/types` (where `SimPhone` is typed; grep
  `lastSeenAt` in `dashboard/src` to find it), all 14 files in `dashboard/src/i18n/locales/`.
- **Change**:
  - `walletApi.adminSetSimPhoneFee(monthPaise: number)` → `PUT /wallet/admin/sim-phone-fee`; wallet overview type gets
    `simPhoneMonthPaise: number`.
  - WalletAdmin: below the rates, one number input in rupees "SIM phone, per month (₹)" with hint "Charged for each
    paired phone every 30 days, only to businesses that pay through the wallet. 0 = free. No refund when a phone is
    removed." and its own Save button; converts with `Math.round(Number(v) * 100)`.
  - Phones list: SimPhone type gets `paidUntil: string | null`; when `paidUntil` is in the past, show a red pill
    "Fee due — recharge the wallet" next to the phone's name.
  - i18n keys: `wallet.simPhoneFee`, `wallet.simPhoneFeeHint`, `simPhone.feeDue` in all 14 locales (English text in
    locales nobody translated, the way other keys are done; Gujarati and Hindi translated).
- **Pattern to copy**: the rates block in `WalletAdmin.tsx`; status pills in `Phones.tsx`.
- **Done-check**: in `dashboard/`: `npm run typecheck`, `npm run lint`, `npx vitest run src/pages/SimPhone.test.tsx`,
  `npm run build` all pass; i18n parity script/test (if `npm test` has one) passes.

### Task 6: OpenAPI
- **Change**: `npm run openapi:export` (new route).
- **Done-check**: `openapi.json` contains `/wallet/admin/sim-phone-fee`.

## 4. Data model and API changes

- **Entities and columns** (data database): `sim_phones.paidUntil` datetime/timestamp nullable;
  `wallet_settings.simPhoneMonthPaise` integer not null default 0.
- **Migration**: `src/database/migrations/1794530000000-AddSimPhoneFee.ts`, adds both columns on SQLite and
  PostgreSQL, idempotent.
- **Rollback**: `down` drops both columns. Losing `paidUntil` means every phone gets one free period again; ledger
  entries stay.
- **API**: `PUT /api/wallet/admin/sim-phone-fee` body `{ "monthPaise": 29900 }` → 200 `{ "monthPaise": 29900 }`;
  400 on invalid number; 403 for non platform admin. `GET /api/wallet` gains `simPhoneMonthPaise`. Pairing
  (`POST /api/sim-phone/pair`) can now answer 400 "Not enough wallet balance…". Dial/SMS can answer 400
  "This phone's monthly fee is due…". `GET /api/sim-phone/live` phones gain `paidUntil`.

## 5. Security

- **Authorization**: only the platform admin sets the price (`assertPlatformAdmin`). Charges use the phone's own
  `businessId`, never a value from the request.
- **Input validation**: `monthPaise` integer 0..1,000,000.
- **Secrets**: none.
- **Personal data**: none new; the ledger description holds the phone's name the customer chose.
- **Abuse cases**: double charge from parallel runs is stopped by the unique `(type, reference)` index on
  `wallet_transactions` and the conditional decrement in `spend`. Pair/unpair loops: each pairing is a new phone id,
  so it pays again — intended (no refunds).

## 6. Scale

- **Queries**: hourly `sim_phones WHERE paidUntil <= now` take 200; add no index (at most 10 phones per business;
  thousands of rows scan fast). If it grows past ~50k phones, add an index on `paidUntil`.
- One extra settings read per dial/SMS only when the phone is overdue.
- **100x**: fine; the job is O(due phones).

## 7. Tests

- `sim-phone.service.spec.ts` (with a fake `WalletService` object: `simPhoneMonthPaise`, `paysByWallet`, `spend`,
  `notify`): pairing charges once with reference `sim-month:<id>:<date>`; pairing with `spend` throwing → 400 and no
  phone row; fee 0 → no `spend` call; non-wallet business → no `spend`; null `paidUntil` → first dial sets a free
  period and no charge; overdue + `spend` throws → dial rejected with the fee message; overdue + `spend` ok → dial goes
  on; `renewDue` twice with `spend` throwing a unique-constraint error the second time → one charge; notify only once
  per period.
- `wallet.spec.ts`: Task 3 cases.
- By hand: local server, wallet enabled with ₹500, price ₹299, pair a phone (emulator), see the ledger entry.

## 8. Legal flag

YES: a new recurring charge. Terms (`dashboard/public/terms.html`) must say SIM phone costs a fee per phone per 30
days from the wallet, no refund for a removed phone. That text change is in plan 025. Run `/legal` before release.

## 9. Risks and open questions

- **Risk**: a business pays through the wallet but has `blockWhenEmpty` false; this plan blocks the phone anyway when
  `spend` fails (it never lets the balance go below zero). Intended: the phone is a subscription, not a message.
- **Open question** (owner, not blocking): the price itself (set in the admin screen after release, starts at 0 = free).
