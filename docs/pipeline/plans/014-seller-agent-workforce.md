# Plan 014: Seller Hub, part 3: the Seller agent in AI Workforce

| | |
|---|---|
| Status | APPROVED (owner, 2026-12-29: "tuj badhu kari de"). Built by Claude, not Antigravity, on the branch `feature/012-seller-hub-onboarding` together with the other Seller Hub plans |
| Branch | `feature/012-seller-hub-onboarding`, together with the other Seller Hub plans |
| Base | `origin/feat/deal-contact-link` at `f6d92210` (the reviewer diffs against this) |
| Size | about 4 hours of work |
| Legal flag | NO (see section 8) |

> The implementer has not seen the planning conversation. Everything needed is in this file,
> `docs/pipeline/PROJECT.md` and the code. Name exact files, functions and values. Leave no
> design choice open. If a fact is not confirmed, write "TODO: confirm" and say who confirms it.

Start only when both the Onboarding and the Documents tab of Seller Hub are on the base branch
(plan 020, the copies of papers, is not needed): the
selling points below promise what plans 012 and 013 deliver, and nothing more. The roadmap is
`docs/seller-hub/PLAN.md`. Line numbers are from `f6d92210` and may have moved.

## 1. Goal and user outcome

- **Who**: the super admin, partners who resell agents, and their customers.
- **What they can do afterwards**: hire a seventh agent, **Nidhi, Marketplace Seller Agent**, from
  AI Workforce. It shows in all five tabs (Agents, Hired, Partners, Price list, Brochure) and in the
  partner API. The customer's key then opens Seller Hub.
- **Why now**: the owner asked on 2026-12-29 for the Seller Hub to be sold as an agent too.
- **How we will know it works**:
  1. Nidhi shows in the Agents tab at ₹999 a month and can be hired for a customer.
  2. The key of that hire opens Seller Hub and gets 403 on Campaigns.
  3. The Price list tab can change her price; the Brochure shows seven agents.
  4. The **key** of a Full AI Team hire made before this change can open Seller Hub after its next
     renewal.

## 2. In scope / Out of scope

**In scope**
- The new agent `seller` in the server's catalog and in the dashboard.
- Renewal gives a hire's key the features its agent has gained since.
- The hourly expiry job of plan 013 stops when the hire ends.
- A test that the two agent lists agree. Docs for partners.

**Out of scope** (do not build, even if it looks easy)
- Usage limits for this agent: nothing in it costs money per use yet.
- A "coming soon" or hidden state for agents. There is none today, and this plan does not add one.
- A change to the Full AI Team price (₹9,999) or to any other agent.
- Backfill of running team hires (they get the page at renewal).
- Login accounts (Workspaces, Logins): they keep the feature list they were made with.
- `docs/pipeline/PROJECT.md`: it is not in the base commit. The reviewer updates it (six agents become
  seven) after the merge.
- Partner setup routes for the seller agent, and a place in the pipeline overview.
- AI writing of listings: it comes with a later plan, and only then may the texts promise it.
- The PDF brochure in `docs/`: the owner prints it again from the Brochure tab.

## 3. Tasks

Small and ordered. Each task leaves lint, typecheck and tests passing.

### Task 1: The agent on the server
- **Files to touch**: `src/modules/ai-workforce/workforce-catalog.ts`,
  `src/modules/ai-workforce/ai-workforce.dto.ts` (line 101, description text only).
- **Change**:
  - In `AGENTS`, after `google`:
    `{ id: 'seller', name: 'Nidhi', role: 'Marketplace Seller Agent', features: ['sellerHub'], monthlyPrice: 999 },`
  - In the team entry: `` role: `All ${AGENTS.length} agents`, ``. Its features are computed from
    `AGENTS` and pick up `sellerHub` by themselves. Its price stays 9999.
  - The DTO description lists the ids: add `seller` before `google or team`.
- **Pattern to copy**: the `google` entry.
- **Done-check**: `npx jest src/modules/ai-workforce` passes.

### Task 2: Renewal brings new features
- **Files to touch**: `src/modules/ai-workforce/ai-workforce.service.ts` (`renewOne`, the first
  `this.auth.update`, near line 660), `src/modules/ai-workforce/ai-workforce.controller.spec.ts`.
- **Change**: a hire's key keeps the feature list of the day it was made, so a team hire would never
  get Seller Hub, and buying Nidhi separately is refused while the team runs. In that one update
  send, besides `expiresAt`, `allowedFeatures`: the key's list plus those features of
  `findAgent(hire.agentId)` it does not have. Only add, never remove: the super admin may have added
  some by hand. When the key has no list (`null` or `undefined`), is limited to pages
  (`pagesOf(key.allowedFeatures)` from `../auth/features` is not `null`), or nothing is missing, leave
  `allowedFeatures` out of the call, so the update changes only the date. If the
  payment then fails, the date goes back and the added features stay until the old end date;
  that is accepted, say so in a comment of one line.
- **Pattern to copy**: the code around it.
- **Done-check**: `npx jest src/modules/ai-workforce/ai-workforce.controller.spec.ts` with four new
  cases: a team key without `sellerHub` has it after a renewal and keeps an extra feature added by
  hand; a key with nothing missing gets an update with `expiresAt` only; a key with `null` stays
  `null`; a key with `['/campaigns']` keeps exactly that list. The fake
  `findOne` in that spec returns only `id` and `isActive`: let it also return the `allowedFeatures` that
  `createApiKey` received.

### Task 2b: The expiry job stops with the plan
- **Files to touch**: `src/modules/seller-hub/document-expiry.service.ts` and its spec (both from plan
  013).
- **Change**: last constructor parameter `@Optional() private readonly limits?: WorkforceLimitsService`
  (from `../ai-workforce/workforce-limits.service`; `AiWorkforceModule` is global, so no module import
  is needed). In `tick`, for each row: when
  `await this.limits?.planEnded(row.businessId, 'seller')` is true, do not call `notify` and do not
  count the row, but still save `notifiedStage`: otherwise the rows of ended customers fill the 200 of
  every run. A customer who hires again later does not get the skipped notice; accepted. `planEnded` is
  false for a business that never had this agent, the team or a trial, so customers with a direct key
  keep their notifications.
- **Pattern to copy**: `src/modules/google-business/google-business.service.ts` (`tick`, near line 95)
  and the test "the timer leaves a business alone once Kirti's hire has ended" in
  `google-business-sync.spec.ts`.
- **Done-check**: `npx jest src/modules/seller-hub/document-expiry.service.spec.ts` with a new case: plan
  ended gives no notification and the stage is saved; plan running gives one.

### Task 3: The agent in the dashboard
- **Files to touch**, all in `dashboard/src/components/ai-workforce/`: `agents.ts`, `costs.ts`,
  `agents.test.ts`, `Brochure.tsx`, `Brochure.css`.
- **Change**:
  - `agents.ts`, after `google`:

    ```ts
    {
      id: 'seller',
      name: 'Nidhi',
      role: 'Marketplace Seller Agent',
      tagline: 'Gets you ready to sell on Amazon, Flipkart, Meesho and more.',
      emoji: '🛒',
      color: '#0D9488',
      highlights: [
        'Amazon, Flipkart, Meesho, Myntra, Blinkit, ONDC and more in one place',
        'Shows which papers each marketplace asks for and what is missing',
        'One board for all your applications, from papers to live',
        'Warns you in Seller Hub before a licence or certificate expires',
      ],
      monthlyPrice: 999,
    },
    ```

    Team: the comment above it becomes
    `/** All agents together, priced about 37% below buying them one by one. */`; `` role: `All ${WORKFORCE_AGENTS.length} agents` ``;
    tagline "Saarthi, Mira, Arjun, Vani, Smriti, Kirti and Nidhi working together."
  - `costs.ts`: `seller: 200,` in `PER_MONTH` (server share, a guess like the others).
  - `agents.test.ts`: the length 6 becomes 7. New test "the dashboard and the API sell the same
    agents at the same price": read `src/modules/ai-workforce/workforce-catalog.ts` as text up to
    `export interface CatalogPlan`, take id and price with
    `/\bid: '([a-z]+)',[\s\S]*?monthlyPrice: (\d+)/g`, and compare with `DEFAULT_HIREABLE`.
  - `Brochure.tsx`: "Six trained specialists" becomes `{team.length} trained specialists`. Leave
    "How it works" as it is: nobody sets up marketplaces for the customer.
  - `Brochure.css`: `.brochure-agent:last-child:nth-child(odd) { grid-column: 1 / -1; }`, so the
    seventh card fills its row.
- **Pattern to copy**: the `google` entry; `dashboard/src/utils/features.test.ts` for a test that
  reads the API file.
- **Done-check**: in `dashboard/`: `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`.

### Task 4: Docs
- **Files to touch**: `docs/partner-api.md`, `docs/ai-agents-api-guide.md`,
  `docs/ai-workforce-setup-steps.md`, `openapi.json` (generated).
- **Change**:
  - `partner-api.md`: a row
    `` | `seller` | Nidhi | Marketplace papers, applications and expiry warnings | `` before
    `team`; "All six agents with one key" becomes "All agents with one key". One sentence below the
    table: "An agent that gains new features gives them to running hires at their next renewal."
  - `ai-agents-api-guide.md`: before "Full AI Team", a section "🛒 Nidhi — Marketplace Seller Agent
    (`agentId: seller`)" with a table like Kirti's:
    - Marketplaces: `GET /seller-hub/platforms`
    - Tracker: `GET /seller-hub/channels` · `PUT /seller-hub/channels/:platformId`
      `{ status?, appliedOn?, sellerId?, contact?, notes? }`
    - Details: `GET /seller-hub/profile` · `PUT /seller-hub/profile` `{ legalName?, businessType?,
      gstin?, enrolmentId?, pan?, brandName?, trademarkNo?, bankHolder?, bankLast4?, bankIfsc?, email?,
      phone?, addresses?: [{ kind, line1, line2?, city, state, pincode }] }`
    - Papers: `GET /seller-hub/documents` · `POST /seller-hub/documents`
      `{ type, label?, number?, expiresOn?, notes? }` · `PUT` and `DELETE /seller-hub/documents/:id`
    - What is missing: `GET /seller-hub/readiness`

    Below the table: "`status` is one of `not_started`, `documents_ready`, `applied`, `under_review`,
    `approved`, `live`, `suspended`; dates are `YYYY-MM-DD`. `businessType` is one of
    `proprietor`, `partnership`, `llp`, `company`, `huf`, `trust`, `other`; an address `kind` is
    `registered`, `pickup` or `apob` (extra warehouse on the GST registration). A paper's `type` is one
    of the `requirements` keys of `GET /seller-hub/platforms`, except `gstin`, `gstin_or_enrolment`,
    `pan`, `bank` and `pickup_address`, which belong in the details. Nidhi does not send products, prices or
    stock to a marketplace. Never send an Aadhaar number."
  - `ai-workforce-setup-steps.md`: "all 7 agents" and "the 7 hires" become 8 (they count the team);
    a row in the table of section B: `🛒 Nidhi | Nothing: the customer fills in Seller Hub | Seller Hub`.
  - `npm run openapi:export`.
- **Done-check**: `git grep -n -i "six agents\|6 agents\|six trained" -- src dashboard/src docs/*.md ':!docs/pipeline'`
  finds nothing that means the number of agents.

### Task 5: Report
- **Files to touch**: `docs/pipeline/reports/014-impl.md`.
- **Change**: as `AGENTS.md` describes, with the real output of every command.
- **Done-check**: the file exists and covers every task.

## 4. Data model and API changes

- **Entities, columns, migration**: none. `agentId` is a text column without a fixed list.
- **Rollback**: before reverting: (1) stop every hire of `seller` in the Hired tab, also those that have
  run out. After the revert the server does not know the agent but still renews its hires, and without a
  saved or fixed price a partner pays ₹0 for up to 3650 days. (2) If the saved price list contains
  `seller`, save it without that entry with `PUT /ai-workforce/catalog` (the Price list tab cannot
  remove an agent). (3) In the Partners tab, untick `seller` for every partner with a fixed agent list
  and clear its fixed price. Without 2 and 3 every later save of the list or of such a partner answers
  `Unknown agent id: seller`. Then revert the commit. Team keys that got `sellerHub` at a renewal keep it.
- **API**: no new route. `seller` becomes a valid `agentId`; `GET /ai-workforce/partner/me` lists it.

## 5. Security

- **Authorization per endpoint**: unchanged. The hire's key gets only the feature `sellerHub`, for
  one business.
- **Task 2 widens keys**: only by the features the server's catalog gives that agent, only at a
  renewal, never from a value in the request. A feature of the agent that the super admin took off a key
  by hand comes back at the next renewal, also when a partner renews: the key does not record why a
  feature is missing. Accepted.
- **Input validation, secrets, personal data**: nothing new.
- **Abuse cases**: none found beyond those of hiring in general.

## 6. Scale

- **Queries**: one small read of the hires per due paper in the hourly expiry job (at most 600 per run);
  otherwise none. **N+1 and pagination, caching, rate limits**: unchanged.
- **What breaks first at 100x users**: nothing in this plan.

## 7. Tests

- The four renewal cases of Task 2, the plan-ended case of Task 2b and the list comparison of Task 3.
- The existing test "every agent sells at a profit" must still pass: team 9,999 is above 2 x 4,450.
- **By hand (reviewer or owner)**: the four statements of section 1; the Brochure on the screen and
  in the print preview (it may grow from two pages to three).

## 8. Legal flag

NO: no new data use, no new payment flow, no new third party. The selling points describe only what
exists.

## 9. Risks and open questions

- **It is on sale the moment it is deployed**, in all five tabs, on the public brochure, and for
  every partner without a fixed agent list. There is no switch to hide it. If it should not be sold
  yet, do not merge this plan yet.
- **Honest value**: at this point Nidhi is a guided checklist with expiry warnings; no AI is in
  it. The
  recommendation is ₹999 now or to wait with selling, and a higher price once the catalog and the
  listing files exist (`docs/seller-hub/PLAN.md`).
- **Open questions (owner)**: the name Nidhi and ₹999 (defaults used here); whether the Full AI
  Team keeps ₹9,999 with one more agent; whether to merge now or after the listing files.
- **Running team hires** get Seller Hub at their next renewal. Sooner: there is no edit button in API
  Keys. Read the key with `GET /api/auth/api-keys/<hire id>` (a hire has the id of its key), then
  `PUT` it there with `{ "allowedFeatures": [<the whole old list>, "sellerHub", "sellerPapers"] }`: the
  list is replaced, not extended. (Since 2026-12-30 Nidhi has both features, see the report of plan 020.)
- **Customers who sign in with a login ID** do not get Seller Hub at a renewal. The super admin sends
  `PATCH /api/accounts/<id>` with the whole old `allowedFeatures` list plus `sellerHub` and `sellerPapers` (this logs the
  person out), or deletes the login and makes it again.
- **A customer with Nidhi alone does not see the Notifications page**: it belongs to the feature
  `conversations` (Smriti or the full team). That customer sees the warning inside Seller Hub. Do not
  add `conversations` to this agent.
- **Saved price list**: if the live price list was saved before, Nidhi shows with her price from the
  code until somebody edits it; the public `GET /ai-workforce/public/catalog` returns the saved
  list, without her. Saving the list once with her price adds her. The live list was not checked.
- **Partner software** may have a fixed list of six agents; it was not checked.
