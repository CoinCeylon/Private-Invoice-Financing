# invoice-veil: Progress

Where the project stands right now. `TASKS.md` is the plan; this file is the state.
**Update it at the end of every work session** (what changed, what is next, what is blocked).

Last updated: **14 Dec 2026**

## 14 Dec 2026 — End-to-end run after the wallet/Cardano fixes (`ca62c4f`)

Ran the built app (`docker compose --profile app up --build`, http://localhost:8080) against the cloud database
in `CHAIN_MODE=fake` (what `.env` sets). Test accounts: Gampaha Packaging, Market Buyer, Lender A, Lender B
(`*.test` emails). One invoice (`INV-2026-0103`, sample `invoice_0043.pdf`) went the whole way to **Closed**.

- **Works:** registration (pending) → admin approve and Approve all → upload and Gemini extraction → buyer approve
  (registered) → Midnight proof (minimum LKR 5,000) → list → two sealed quotes → select → pledge → advance →
  payment instruction (Lender A's decrypted bank details) → slip upload matched → lender confirm → balance → Closed.
  Payments 6,372,000 / 8,496,000 / 1,911,600 LKR match the offer maths. Privacy checks held: lender sees amount hidden
  and no supplier before selection, Lender B cannot see Lender A's offer or documents (404), buyer sees no offers or fees.
- **Wallet:** connect works with a CIP-30 wallet (tested with a simulated extension in the browser and a script
  against Mesh): hex→bech32 address matches Mesh for base and enterprise addresses, mainnet refused, address bound
  to the account, duplicate/mainnet/invalid addresses refused by `POST /auth/cardano-wallet`. No-wallet menu shows
  Eternl/Lace links. **Not wired:** `CardanoSigningIntent`, the `cardano` action field and the web `signTx` are unused,
  so transactions are still signed with server role keys (pledge recorded the placeholder lender key, not the
  connected wallet). Wallet balance now comes from CIP-30 `getBalance()` (CBOR coin decoded in
  `lovelaceFromBalance`, `apps/web/src/lib/wallet.ts`); it was hard-coded to 0. Checked in the rebuilt app.
- **Not tested:** real chain mode (no role mnemonics or Midnight seed in `.env`).
- **Slow:** each request takes 1–5 s against the cloud database; pledge and close took about 1.5 min each. The
  Midnight proof and buyer approval took about 30 s.
- **Tests (fixed):** API builds after regenerating Prisma (the old generated folder was root-owned and stale).
  Stale tests updated for the LKR 5,000 minimum and the `syncing` first proof stage; the below-minimum proof check
  now asserts that approval refuses an amount under LKR 5,000 (such an amount can no longer reach the proof step).
  API 78/78, web 38/38, web build and lint pass (2 old warnings).
- **Database was not cleared:** the existing admin, manager, `test01*` accounts and older invoices are still there.

## P3 Phase 7.2 — pledge/default harness implemented; live acceptance pending

Added one `preprod:lifecycle` CLI for planning, explicitly approving/executing,
verifying and reconciling fresh synthetic registration and amendment. Versioned
ignored manifests retain exact plans, public context, current state, confirmations
and attempt history. Atomic file updates, exclusive locks, current-ledger checks,
verified witness assembly and durable pre-POST intent prevent accidental retries
of ambiguous attempts. Existing builders/providers/encoders/history are reused;
contracts, frozen interfaces, Phase 6C invoice/evidence and existing wallets are
preserved. No live transaction was signed or submitted.

Local validation: Cardano 86/86 tests (78 baseline plus 8 lifecycle tests), API
10/10, frontend 12/12; typecheck/build, shared/API/frontend builds and frontend
lint pass. Aiken format/check/build pass (67/67 checks), as do CLI syntax and
Git whitespace checks. The reviewed blueprint checksum is unchanged.
The [lifecycle guide](packages/cardano-registry/README.md#phase-71-lifecycle-acceptance-locally-implemented-live-acceptance-pending)
contains exact pnpm 12.21.0 commands and recovery constraints.

Phase 7.1 registration and amendment were live verified in the supplied run
evidence. Phase 7.2 adds pledge and default to that same manifest without
rewriting earlier plans or hashes. Provider credentials are not exported here,
so Phase 7.2 live planning was not run. Next, the developer reviews, executes
and verifies pledge, then separately approves, executes and verifies default.
Closure, cancellation and concurrent pledge acceptance remain later work.

## 12 Dec 2026 — Approval dashboards and login fixes

Run with `CHAIN_MODE=fake` (set in `.env`; teammates are fixing the real-chain errors).

- **Approvals:** buyers and lenders now register `PENDING` like suppliers, so a manager or admin approves every
  organization account. Managers and admins see an Approvals tab with approve, reject and "Approve all", plus
  `POST /management/accounts/approve-pending`. Reason: a buyer's approval registers invoices on Cardano and a lender's
  payout details end up in payment instructions, so both are worth a human check. **Decision:** management does not
  approve or override invoices; that stays with the buyer (`docs/interfaces.md` step 3) and management never sees
  offers, fees or documents (privacy rule). The Invoices tab is read only.
- **Login fixes:** sign-out left the typed password, setup token, errors and notices in the form, kept the previous
  user's cached data, and left the old URL. The sign-in page now remounts clean after every sign-out, mode switches
  clear fields and messages, the query cache is cleared on sign-in and sign-out, and the status page and dashboard are
  rendered by the route instead of inside `AuthPage`.
- **Sign-out layout:** the workspace's dark theme stayed on the page after sign-out and mis-coloured the light-only sign-in screen. Sign-in, status and management screens now pin the light theme (`lib/use-light-theme.ts`; saved preference untouched) and sign-out scrolls to the top. Inferred from the CSS, not reproduced in a browser.
- **Docker:** `apps/api/Dockerfile` has a `midnight` stage (Compact 0.36.1) that builds `proof-verifier`; it needs
  network access and has not been built here (no Docker).
- **Checked:** web typecheck and lint clean; API build clean; API tests 33 pass (3 new approval tests), the one
  failure is the database-backed suite that needs Postgres and failed before this change too. Web has 5 failing tests
  (mock-api second financing, buyer and supplier workflow) that fail identically without my changes. Not clicked
  through in a browser. Existing databases keep their already-active buyers and lenders.

## Stage

**Stage 1 (independent build).** Stage 0 interfaces were fixed on 28 Nov without a meeting: `docs/interfaces.md`. Roles were rearranged on 27 Nov:
P1 owns all AI work and integrates everyone's modules; P2 backend, P3 Cardano, P4 Midnight,
P5 frontend and research. Hand-off of every module is due **3 Dec, 11:59 PM**.

## By area

| Area | Owner | State |
|---|---|---|
| Dev environment | – | Done. Compose runs Postgres 16, Midnight proof server (6300) and the extraction service. Dev container pins all tools and keeps `node_modules` / `.venv` in Docker volumes. An optional `CLOUD_DATABASE_URL` overrides the local API/Prisma connection. `apps/api/Dockerfile` and `apps/web/Dockerfile` (Caddy) build; `docker compose --profile app up --build` runs the built app on http://localhost:8080. Versions table in the README. |
| Frontend `apps/web` | P5 | Connected to the authenticated API. Login/register replaces role switching; organization account data is shown per session. Super admin and manager dashboards have tabs (Overview, Approvals, Accounts, Invoices; Managers for admin): approve or reject any pending account, approve all at once, restrict or restore, filter by role; admin also creates and restricts managers. Login story and animation remain visible across narrow and short viewports with page scrolling. No live sample invoice or slip controls. |
| Backend `apps/api` | P2 | Session auth and role authorization added. No runtime seed; account-created organizations, approval gate for every organization role (supplier, buyer, lender register pending), Manager restrictions, Admin manager creation, organization-scoped finance routes, and encrypted lender payout details. Restricted management summary aggregates accounts, organizations, invoices, payments, offers, documents, and recent activity. Finance endpoints require an authenticated role-matching session. Database connection and migration errors now return actionable 503 messages. Real-chain startup failures no longer prevent login: the API reports degraded health and returns 503 for chain-dependent finance operations without falling back to fake adapters. See `apps/api/README.md`. |
| Shared `packages/shared` | P2 | Stage 0 interfaces in place: money, status codes and `actionRules`, commitment format, `CardanoRegistry`, `MinimumValueProver`, extraction types, HTTP routes. `FakeRegistry` and `FakeProver` in `@invoice-veil/shared/fakes` pass the acceptance scenario and drive the API in fake mode. Used by the web app (`routes`, money types). No test runner in the package itself; the API tests cover the fakes. |
| AI `services/extraction` | P1 | Working. FastAPI with `/extract/invoice`, `/check/invoice`, `/extract/slip`; deskewing; 26 tests; 10 fictional samples with truth files; `metrics.json` shows 100% field accuracy on those samples. `/extract/slip` already matches a slip against a payment instruction. Harder samples and the LKR 150,000 vs 120,000 demo case still to do. |
| Cardano `contracts/cardano` | P3 | Phase 6C.6 and Phase 7.2 lifecycle planning/verification are implemented locally. Demeter/Ogmios provider selection is wired into the API. Live lifecycle acceptance remains pending because this workspace has no configured or funded Cardano Preprod role wallets. |
| Midnight `contracts/midnight` | P4 | **Phase 1 spike done (10 Dec)** on `p4/midnight-min-value`. Counter contract compiles with `compact` 0.36.1; standalone pnpm project on Midnight.js 5.0.1 / Wallet SDK 2.0.1; deployed to **Preview** and called once with proofs from the local proof server (`deployments/preview-counter.json`). **Phase 2 done (10 Dec):** `src/minimum-value.compact` with ledger `proven`, circuit `proveMinimum` and pure `commitmentOf`; 19 in-memory tests pass (`pnpm test`). **Phase 3 done (10 Dec):** `packages/proof-verifier` implements `MinimumValueProver` (`createMinimumValueProver(midnightConfigFromEnv())`, or `{ backend: "memory" }`); 33 tests pass, including the FakeProver scenario on the real circuit and the commitment byte-for-byte check. **Phase 4 done (10 Dec):** `pnpm acceptance` passed on Preview using the original LKR 100,000 contract: minimum-value contract `45931a69…7c79`, proof tx `001165f7…2b85e` (LKR 120,000, local proof 5 s, on chain 24 s), verify true, altered amount and LKR 80,000 refused by library and circuit. The LKR 5,000 contract was deployed to Preview on 14 Dec at 8eed170f…4ee6f198; the running API read back a recorded proof from it. Not merged to `main` yet. How to use: `packages/proof-verifier/README.md`. How to use: `contracts/midnight/README.md`. |
| Midnight `contracts/midnight` | P4 | Minimum-value contract and proof verifier are implemented and Preview acceptance passed. Docker development setup now installs Compact 0.36.1 and compiles generated contract artifacts. The API has a configured Preview wallet and verified a previously recorded proof on the current contract; no new proof was submitted in this check. |
| Research | P5 | Interview task closed on 11 Dec by the user with one **simulated** supplier interview (`research/interviews/demo-supplier-interview.md`); **no real interviews held**, so no user-research claims in the pitch. Guide and template ready for real ones. Fresh-clone test closed (`research/fresh-clone-notes.md`; Docker timing waived). |

## Next up

- Real-chain integration: verify participant-controlled Cardano signing and the configured Midnight Preview wallet. The current Midnight contract is readable through the live indexer; a new integrated proof was not submitted in this check. Run controlled end-to-end acceptance before claiming production readiness.

- API health now reports `chainStatus: initialized`, and an existing proof on the current Midnight Preview contract verifies through the live indexer. Run a controlled new proof and Cardano lifecycle acceptance separately before claiming full integration.

- Open the new dashboards in a browser with a manager and an admin account; fix the 5 failing web tests (mock-api and workflow suites).
- Local account setup: create the first admin account through the login page using the configured bootstrap token. The user confirmed the Neon URL belongs to `my-neon-project` / `production`; all five migrations are applied and API health reports the database connected.

- Everyone: read your section of `docs/interfaces.md`, raise problems with P1 by 29 Nov.
- P3: Developer creates and funds dedicated Cardano Preprod wallets, runs wallet readiness, and explicitly executes Phase 7 lifecycle acceptance. Coordinate provider selection, event identity and reconciliation with P2.
- P4: configure and fund a Midnight Preview wallet, then rerun proof acceptance through the API.
- P2: hand-off by 3 Dec (merge `backend-Nadil` to `main`), then Stage 3 items: late-payment penalty, lender balance deadline, Defaulted fixture, cloud deployment with Compose and Caddy.
- P1 (integration): exercise the authenticated real-chain workflow after wallet setup; decide whether the buyer approval screen should show the stored `/check/invoice` result (needs a field in `BuyerInvoice`).

## Risks and blockers

- Standalone Cardano Preprod acceptance passed. API real-chain integration is wired, but live end-to-end acceptance is blocked by missing funded wallets. Canonical invoice uniqueness, distributed financing reservations and cross-chain commitment compatibility remain pending.
- Organizer GitHub access must be confirmed by 5 Dec, 11:59 PM.
- The API assumes one running instance: actions on an invoice are serialised in memory, and fake chains live in memory.
- The current server-side role wallet model is suitable for dedicated testnet wallets only; it is not production custody or a production wallet-onboarding solution.

## Branches

- `main`: everything above.
- `feature/p3-cardano-registry`: P3 Phase 6.1 Demeter compatibility plus prior phases are present for review.
- `Invoice-List-Slice-Nadil` (local and remote): older slice of the invoice list work; check whether it is already in `main` before deleting.

## Log

- **14 Dec**: README and `docs/PROJECT.md` updated to the merged `fixed-issues` work on `main`: current Midnight contract `8eed170f…` and its verified proof (old `45931a69…` marked historical), the 14 Dec end-to-end run in fake mode, CIP-30 wallet binding (signing still server-side), the `/health/networks` panel, the startup Midnight wallet with checkpoints and admin-approved NIGHT registration (runbook linked), the Compose app profile now defaulting to `CHAIN_MODE=real`, LKR 5,000–100,000,000 range, and test counts (API 78, web 38). No code changed. Demo video URL still to add.

- **14 Dec**: Added one startup-warmed Midnight wallet per API process, with minute-by-minute atomic checkpoints of shielded, unshielded and DUST wallet states, a restricted Docker volume, scoped restore and one bounded fallback to seed sync for bad checkpoints. `/health/networks` now reports wallet sync, funding and proof readiness separately. The public Preview indexer has no attested database deployment identity, so restoring its event-ID cursors is disabled; an operator chosen marker alone is insufficient. Automatic NIGHT registration was removed from API startup. An administrator can obtain a read-only registration and fee plan and approve a separately signed registration through the API; no registration was submitted in this phase. The currently running API was not restarted; live restored-startup and proof timings remain unverified.

- **13 Dec**: Submission documentation. README restructured for judges against the UniHack guidelines: who it is for, how it works, where blockchain and privacy add value, how it is sustained (0.5% lender platform fee, optional subscription, labelled as untested assumptions), and what works today with the Midnight Preview tx IDs and Cardano Preprod policy ID. New `docs/PROJECT.md` (full project document: users, walkthrough, architecture diagram, Cardano and Midnight design, privacy table, AI, business model, adoption path, security, evidence, limits). The README's internal "Current status" section moved to new `CONTRIBUTING.md`. **Still to do before submitting:** add the demo video URL (TODO marker at the top of the README). No code changed.

- **12 Dec**: Full read-only security audit (security-audit skill, unit review + cross-unit, entry-point, dependency, parser, history, variant and chain passes) at commit `8b67b19`. 22 findings after second check: 1 high (super-admin email/password committed in `.env.example:85-87`, rotate it), 13 medium (cross-supplier data via shared `invoiceKey` and PO reference matching; extraction-service memory exhaustion from image/PDF sizes; login limiter one global bucket behind Caddy; registry duplicates/foreign entries trusted by approval and the indexer), 8 low. All 30 OSV advisories judged unreachable. No code changed. Report kept outside the repo (`~/security-audit-skill/invoice-veil/run-1/FINAL-REPORT.md`).

- **12 Dec**: First audit fixes. (1) Removed the super-admin email/password from `.env.example`; the password must still be rotated on any deployment that used it, and history scrubbed if the repo is shared. (2) Extraction service: one pixel budget (40 MP, aspect ratio <= 20) checked before decoding images, before rendering PDF pages (OCR 300 DPI and Gemini 180 DPI), and after the OCR upscale (now capped at 4x); only PNG/JPEG decoders; oversize returns 413; OCR and the Gemini call run off the event loop. Fixed the Gemini image path, which failed every PNG/JPEG with 415 (`io` local-name bug). 7 new tests; extraction 33/33 pass. (3) API sign-in limiter: attempts reserved before the password check (no concurrent bypass), keyed per client and per email; `/auth/register` limited to 20 attempts per client per hour; new `TRUST_PROXY` option, set to 1 for the Compose API behind Caddy. 6 new tests pass; other non-database API tests pass except a pre-existing `views.test.ts` lender-offer failure. Database-backed API tests had been unsafe while the root `.env` set `CLOUD_DATABASE_URL`: `src/env.ts` redirected the test harness's `prisma migrate deploy` to the cloud database (a no-op here, nothing pending); fixed in the next entry. Still open from the audit: cross-supplier `invoiceKey`/PO linking, registry entry trust in approval and the indexer, and the low findings.

- **12 Dec**: API test databases can no longer reach the cloud database. `IGNORE_CLOUD_DATABASE_URL=1` switches off the `CLOUD_DATABASE_URL` / `CLOUD_DATABASE_DIRECT_URL` override in `src/env.ts` and `prisma.config.ts`; `src/testing/database.ts` sets it for `prisma migrate deploy` and refuses any `*.neon.tech` host or the host configured in either `.env`. New `src/testing/database-isolation.test.ts` (3 tests) checks this in a fresh process. Full API suite in the dev container: 45 pass, 14 fail, 7 cancelled. The failures are pre-existing: `workflow`, `visibility` and `startup` tests call invoice routes without signing in (written before session auth), plus the `views.test.ts` lender-offer case. The indexer suite, which failed before because migrations went to the cloud, now passes.

- **13 Dec**: API test suite green again: **66/66 pass** in the dev container (local Postgres), and test files typecheck. The test harness (`src/testing/harness.ts`) now signs in one active account per fixture organization with a real session cookie, sends a buyer with uploads, uploads real files instead of the removed generated sample and demo slips, and gives the fixture lenders encrypted payout details (test-only key). Two real API fixes came out of it: (1) `invoice-store.ts` no longer maps fixture lender organizations to `"lender-a"`/`"lender-b"`; lenders are identified by organization id everywhere, as views, offer selection and payment instructions already assumed. (2) `viewContext` now receives the signed-in organization, so the selected lender's commitment-opening check actually runs; before, `commitmentVerified` was never true for real lender organizations. Test expectations updated for fixture names, offer `lenderName`, and the organization-based payment reference.

- **13 Dec**: Fixed both cross-supplier leaks from the audit. (1) Approval no longer links another supplier's registered invoice: when the registry key `(buyer, invoice number)` already has an entry, `linkToEntry` checks which supplier's record holds its commitment and answers 409 `wrong-status` if it is another supplier; committed fields are only ever read from the same supplier's records. The key itself (frozen interface, no supplier in it) is unchanged, so a supplier who registers a colliding number first can still block the other supplier's approval; changing the key needs a decision. (2) Purchase orders now have a nullable `supplier_id` (migration `20261213090000_purchase_order_supplier`); uploads match only the uploading supplier's orders with that buyer, and orders without a supplier are never matched. Migration checked against the schema on a scratch local database (no drift). New `src/cross-supplier.test.ts` (2 tests, fail without the fix); API suite **68/68**. **Deploy note:** the API image runs `prisma migrate deploy` at start, so the next app-profile rebuild applies this additive migration to the database in `CLOUD_DATABASE_URL`.

- **13 Dec**: The API now trusts only Cardano registry entries that name the platform's own supplier and buyer keys (anyone can mint an entry for any invoice key). (1) `@invoice-veil/cardano-registry`: new optional `trustedParties` for `createRegistry` / `createCardanoRegistryFromEnv`; `getEntry`, the transition builders and the registration pre-check ignore entries naming other keys, so an outsider's duplicate no longer blocks pledge/payment/close or reads as the platform's entry. Two entries with the platform's keys still fail closed. The frozen `CardanoRegistry` methods are unchanged. (2) API: `createChainServices` passes the platform keys; approval refuses (409 `wrong-status`) to link a foreign entry; the chain indexer skips events whose entry names other keys (still advancing its cursor). New tests: `apps/api/src/registry-trust.test.ts` (2, fail without the fix) and a package test in `registry.test.ts`. API **70/70**, Cardano package **105/105**, both typecheck. Still open from the audit: one externally batched transaction can halt `listEvents` (P3-04, interface change pending), unbounded history/UTxO scans, rollback replay in the indexer, and the low findings.

- **13 Dec**: **All confirmed audit findings are now fixed.** Cardano package: an external batch whose events collide under the frozen `(txId, kind)` identity (and every event descending from it) is left out instead of halting `listEvents` for everyone (P3-04 resolved without an interface change); reconstructed transactions are cached per registry, so repeated scans fetch each transaction's details once; wallet UTxO reads stop after 5,000 outputs with a "consolidate the wallet" error, and coin selection only considers the 100 largest outputs plus 5 ADA-only collateral candidates. API: the indexer re-reads a rollback window (default 43,200 slots) and returns confirmed events the chain no longer shows to pending, restoring each invoice's last confirmed registry state; chain transactions are stored as pending before submission so an uncertain outcome keeps the id (a definite refusal removes it); the ledger snapshot only shows an invoice whose proven minimum the role can rely on (otherwise 404, contract unchanged); invoice numbers must be plain ASCII letters/digits with `- / . _ #` and spaces; a new organization cannot copy an existing name in the same role; duplicate emails are refused before hashing; login always runs one scrypt hash. Tests: API **75/75**, Cardano package **109/109**, extraction **33/33**, API and package typecheck. The 6 web test failures that predated this work are fixed (next entry). Remaining known limits: the registry key has no supplier (frozen interface), so a supplier who registers a colliding invoice number first can still block another supplier's approval (no data leaks); a confirmed `closed` event that is later rolled back does not reopen `BALANCE_SENT -> CLOSED`.

- **13 Dec**: Web tests green: **36/36**, lint 0 errors (2 earlier warnings), production build passes. The 6 failures came from the 11 Dec changes, not from bugs in the app: (1) the mock API now returns `lenderName` / `selectedLenderName` like the real API (fictional "Lender A" / "Lender B" in `mockLenderNames`), since the UI shows lender organization names from the data; (2) `src/test/dom.ts` renders every component inside a fresh `QueryClientProvider`, because `ExtractionReview` now uses React Query; (3) the test for the removed "Try financing with Lender B too" demo control now checks that a pledged invoice offers no way to finance it again; (4) the disclosure status text expectation follows the generic wording. No application code in `apps/web` changed. **All suites now pass:** API 75/75, Cardano package 109/109, extraction 33/33, web 36/36.

- **12 Dec**: Fixed login 502 caused by real-chain initialization crashing before the HTTP listener (missing Midnight artifacts). Account services now remain available with explicit degraded chain health; finance operations fail closed with 503 and no fake fallback. API uses the existing Demeter/Ogmios provider configuration. Docker builds now install the pinned Compact compiler and compile/build the proof library; corrected the example contract-address variable and container proof-server routing. Added regression coverage for successful login during chain failure and Demeter selection without Blockfrost credentials. Real-chain transactions remain blocked by missing funded wallets; no live transaction was submitted.

- **12 Dec**: Clarified the sidebar network status when real-chain startup lacks wallet credentials. Cardano Preprod and Midnight now show `Setup required` with the API's configuration reason instead of incorrectly appearing as network outages. No chain is marked live until real adapters initialize.

- **12 Dec**: Docker Compose app profile (`docker compose --profile app up --build -d`) built and started all five services. Fixed the extraction image's incompatible `pdfplumber`/`pypdfium2` pins and API Docker build inputs. Postgres/API/extraction report healthy; API health returns database connected with fake chain mode; web returns HTTP 200; proof-server TCP port 6300 is reachable; Prisma reports all migrations applied. The configured `CLOUD_DATABASE_URL` takes precedence over local Postgres for API access; startup reported no pending migrations. Compose default without `--profile app` omits API and web.

- **12 Dec**: Added supplier deletion for invoices before any lender pledge is submitted. Deletion removes stored invoice/supporting documents, offer data and private invoice fields; an available Cardano registry entry is cancelled first with buyer and supplier signatures. Pending chain work and any submitted/confirmed pledge block deletion. Cancelled records are hidden from workspaces and summaries while a redacted tombstone and public chain history remain for restart/replay safety. API contract and interface docs updated. Not runtime-tested.

- **12 Dec**: Added a supplier control to rerun extraction against the stored invoice document while the invoice is still a draft. The fresh result updates draft fields and confidence flags, and the form is reset so the supplier can review and correct it before sending. Extraction errors leave the existing draft data intact. Not runtime-tested.

- **12 Dec**: Added a separate Docker `dev` profile with bind-mounted source, Vite HMR, API/shared-package watchers, and a README quick-start. The existing `app` profile remains the compiled build and still requires rebuilding after source changes. Compose configuration checked; containers were not started here.

- **11 Dec**: Reworked the non-scrolling auth layout to match the supplied split-card reference: compact login/signup form on the left, a custom Invoice Veil landscape illustration on the right, and reduced vertical spacing so the bottom controls remain visible. Signup remains in short steps. Port 5173 serves the new design and SVG; frontend TypeScript check passed.

- **11 Dec**: Modernized login, signup, and first-admin forms with a responsive branded layout, clear account creation action, and a supplier/buyer/lender visual. Restarted Vite after finding its default module URL still served the old transform; port 5173 now serves the new markup and styles. Login and signup now use a fixed viewport layout with no page scrolling; signup is split into short steps so fields remain accessible. API env loading now fills blank API-local values from the repository root `.env`, resolving first-admin bootstrap configuration.

- **11 Dec**: Replaced seeded demo organizations and invoices with account-created organizations and invoices. Added email/password authentication with hashed passwords and HTTP-only sessions; roles are Supplier, Buyer, Lender, Manager, and Admin. Suppliers register pending and require Manager approval before upload; Managers can approve/restrict Supplier, Buyer, and Lender accounts; Admin bootstraps once and creates Managers. Finance routes now require a matching active session and scope Supplier/Buyer records to their organizations. Removed runtime mock API selection, sample invoice/slip controls, and the Prisma seed script. Lender payout details are AES-256-GCM encrypted at rest using `BANK_DETAILS_ENCRYPTION_KEY`. Set a persistent key and one-time `ADMIN_BOOTSTRAP_TOKEN` in `.env`, create the first Admin through the login page, then remove the bootstrap token. API and frontend TypeScript checks pass; API health and frontend HTTP 200 verified. Database was confirmed empty of demo orgs/invoices before account setup. Chain mode remains `fake` locally; real Cardano signing identity onboarding is still required.

- **11 Dec**: P5 tests and fresh clone. (1) Component tests for the role workflows: supplier (extraction review, waiting for buyer, sealed offers with best value and confirm, disclosure, second-financing demo button), lender (sealed quote form in basis points, no documents or other lender's quote before selection, "not selected" notice, sign pledge, advance only after Cardano confirmation) and buyer (approval mismatch, terms must be accepted, approve with corrected amount). Shared helper `src/test/dom.ts`; the Radix confirm dialog is replaced by a stand-in because its focus trap hangs happy-dom. Web: 36 tests, lint and build pass. (2) Fresh clone of the README steps (`research/fresh-clone-notes.md`): found the committed lockfile expects `@meshsdk/core` but `apps/web/package.json` is uncommitted (frozen install fails), and the API does not build without `prisma generate` (added to the README). 54 API tests, 26 extraction tests pass; Docker and dev-container rebuild not tested (no Docker here). (3) Interviews: none held; only the guide and template were prepared. They need real people.
- **10 Dec**: P5 wallet, proof data, USD threshold. (1) The wallet button lists installed CIP-30 wallets, connects with Mesh `BrowserWallet` (`@meshsdk/core` 1.9.1, loaded only on first use), refuses a mainnet wallet and shows address and tADA balance; `lib/wallet.ts`. Not tried with a real wallet extension here. CIP-30 cannot tell preprod from preview, so the user must pick preprod in the wallet. (2) Checked proof progress and chain entries: they already came from `InvoiceVeilApi`; the proof panel now also shows the Midnight transaction from the invoice's own chain entries. (3) Mock USD minimum is 100,000 minor units (`MIN1K_USD_V1`), with a test. Web: 24 tests, lint and build pass.
- **10 Dec**: P5 frontend, first two Stage 1 items. Audit showed most Must screens already existed on `mock-api.ts`; the gaps were closed: new `DisclosurePanel` (supplier sees which lender can open each document, that other lenders stay sealed, and whether the pledge is signed), a "quote not selected" notice for the losing lender, and a `ChainRejection` panel for a refused second financing ("Cardano rejected", no transaction, status unchanged, dismissible; shown instead of a toast). `ChainRejectionError` / `isChainRejection` in `lib/chain-rejection.ts` recognise the mock's error and the real API's `already-financed` message by its "Cardano rejected" wording, because `http-api.ts` (P2) turns bodies into plain errors. Mock: a pledged invoice now refuses a `select-offer` for another lender with a chain error; the supplier panel has a demo button for it (mock only, hidden with `VITE_INVOICE_API=http`, where the API refuses only at `sign-pledge`). Checked: web build, lint and 21 tests pass (3 new); not yet clicked through in a browser. No frozen interface changed; the pledge is still signed by the lender only (`sign-pledge`), the supplier's selection stands in for their consent. Short write-up: `research/p5-frontend-report.md`.
- **10 Dec**: P4 Phase 5 (Should item). `pnpm acceptance --usd` proved a fictional USD 2,500 invoice against `MIN1K_USD_V1` on the Preview contract `45931a69…7c79` (tx `001e3a17…19c7ea`); verify true for USD, false for LKR; altered amount, USD 500 and the LKR threshold refused by library and circuit. Results in `contracts/midnight/deployments/preview-minimum-value-usd.json`.
- **10 Dec**: P4 Phase 4. `packages/proof-verifier/scripts/acceptance.ts` deployed the old 100K minimum-value contract to Midnight Preview (`45931a69ea1e9c0551cf287aaec6abf77a0c713ceaf914b78b8283ea6ec27c79`, deploy tx `00eeba72…df2d9`) and proved LKR 120,000 against `MIN100K_LKR_V1` (tx `001165f7…2b85e`); verify true for LKR and false for USD; altered amount → `commitment-mismatch` and LKR 80,000 → `below-threshold`, both in the library and from the circuit through Midnight.js. Deploy and prove share one wallet session. Results in `contracts/midnight/deployments/preview-minimum-value.json`. The updated LKR 5,000 threshold needs a new deployment before real Midnight proofs can use it.
- **10 Dec**: P4 Phase 3. `packages/proof-verifier` added to the workspace (root `pnpm-workspace.yaml` now allows the Midnight packages' native builds: classic-level, msgpackr-extract, protobufjs). `computeCommitment` uses the contract's pure circuit; `prove` fails fast, then proves with the local proof server and reports local then chain; `verify` reads the indexer only. Differences from `docs/interfaces.md` listed in its README. Real-network path builds and typechecks but is first exercised on testnet in Phase 4.
- **10 Dec**: P4 Phase 2. Minimum-value contract compiles with `compact` 0.36.1 (no disclosure beyond commitment and threshold code). Checks in order: version 1 and hash → `commitment-mismatch`, currency → `wrong-currency`, amount → `below-threshold`; an unknown threshold code fails with `unknown-threshold` (not in `ProofErrorCode`; the library will never send one). 19 vitest tests run the circuit in memory with the Compact runtime. Not yet proven or deployed on testnet (Phase 3/4).
- **10 Dec**: P4 Midnight spike on `p4/midnight-min-value`. `contracts/midnight`: counter contract, wallet and deploy scripts. Deployed to Midnight Preview (contract `22c3a8c0…363f`, deploy tx `00f24b26…fb60`, increment tx `00e9da13…d270`); deploy and call took about 25 s each, but a new wallet first syncs for about 15 to 25 min. Midnight-hosted Preprod endpoints are gone (Preprod now needs a Blockfrost Midnight token), so Preview is used. Midnight now recommends compiler 0.37.0 with Midnight.js 6; we stay on the pinned 0.36.1 with Midnight.js 5.0.1, which testnet still accepts.
- **7 Dec**: Phase 6C.6.1 context and acceptance implementation completed locally.
  Independent context checks and controlled Scalus Available/Pledged comparison
  replace unconditional inconclusive termination. Diagnostic bodies balance
  Mesh placeholder fee/change using actual inputs. Developer-reported live
  structured rejection/history is preserved; the revised balanced diagnostic
  requires a fresh live verification run. Exact runtime predicate remains unobserved.

- **5 Dec**: P3 added Phase 6B buyer-funded distribution planning and explicit execution controls. The default plan sends independent 90 ADA funding and 10 ADA collateral outputs to supplier and lender, plus buyer collateral and change; planning never signs or submits. The developer confirmed the funded Preprod distribution live; existing wallets remain preserved and Cardano tests pass 52/52.
- **5 Dec**: P3 added the Phase 6C.1 Demeter Plutus-evaluation compatibility hotfix. Demeter now sends raw `application/cbor` to `/utils/txs/evaluate` with bounded sanitized diagnostics; legacy Blockfrost keeps its JSON evaluator path. A read-only `provider:evaluate` diagnostic builds against current provider UTxOs and parameters without signing, submitting or writing a manifest. The existing smoke manifest now records a confirmed registration with no pledge transaction; no new live transaction was attempted.
- **5 Dec**: P3 added Phase 6C.2 hybrid evaluation support. An explicit `CARDANO_EVALUATOR=ogmios` selects the approved Preprod Ogmios V7 JSON-RPC adapter for evaluation only; query, protocol, indexing and submission remain on the existing provider. Ogmios requests are correlated, schema-validated, sequential, bounded and sanitized. No live Ogmios evaluation, wallet mutation or transaction submission was performed.
- **5 Dec**: P3 added Phase 6C.3 pledge diagnostics and safe recovery. Submission errors now distinguish structured phase-2 failures from integrity/context, funding, authorization, mempool and ambiguous transport outcomes; no submission POST is retried. `preprod:diagnose-pledge` decodes and re-evaluates the exact recorded unsigned pledge read-only, while smoke recovery keeps registration and pledge lifecycle state independent and refuses automatic replacement of an ambiguous pledge. Cardano tests: 64/64. No live diagnostic or transaction submission was performed.
- **6 Dec**: P3 added Phase 6C.4 ledger-validity diagnostics and fixed an evidence-confirmed pledge construction defect. CST redeemer tags are normalized across encoded numeric and Ogmios string forms; actual multi-assets, inline datums, serialized output sizes, minimum ADA, collateral and value conservation are reported. The recorded Pledged output was 133,610 lovelace below its 1,913,640 minimum, so datum-changing builders now top up successor registry outputs from authorized funding while preserving assets and validator rules. Cardano tests: 67/67. No transaction was signed or submitted.
- **6 Dec**: P3 added Phase 6C.5 controlled pledge recovery. Eligibility requires positive serialized-output minimum-ADA evidence, unchanged authenticated Available UTxO, available inputs/collateral and no confirmed/pending/indexed original; 404-only evidence is rejected. `preprod:recover-pledge` is plan-only by default, writes a separate immutable replacement plan, and has explicit live-test/transaction-ID/plan-hash gates, fresh revalidation, one-shot signing/submission journaling and a concurrency lock. No wallet credentials were read and no transaction was signed or submitted.
- **6 Dec**: P3 added Phase 6C.6 `preprod:verify-pledge`. The read-only verifier reconciles the confirmed recovery journal, validates the current Pledged UTxO and minimum ADA, requires a genuine structured Ogmios phase-2 rejection for a second pledge using the current input, re-fetches unchanged state, and verifies historical registration/pledge events plus the exclusive registration-slot cursor. No live command, signing or submission was performed.
- **6 Dec**: Developer-confirmed Preprod evidence records a valid corrected pledge: 4,076-byte signed transaction, 1,913,640-lovelace registry output, singleton registry token, no mint/burn, expected lender and preserved commitment. Standalone second-pledge/event verification remains pending explicit read-only execution.
- **5 Dec**: P3 applied the verified Demeter configuration hotfix: explicit `.demeter.run` base URL, `project_id` authentication, strict endpoint/token validation, normalized `/api/v0` paths, live protocol/cost-model validation and a read-only `provider:verify` command. Existing wallets remain preserved; no wallet file was read or changed and no live transaction was submitted. Cardano tests: 50/50.
- **5 Dec**: P3 added explicit Demeter/legacy-Blockfrost Preprod selection, header-authenticated Demeter transport, network-magic verification, weighted request pacing and provider-safe live tooling. All 49 Cardano package tests pass offline. No credentials were generated and no live request or transaction was made.
- **5 Dec**: P3 locally implemented Phase 6 demo signers, cryptographically verified witness merging, signed Blockfrost submission, wallet setup/readiness/preparation commands and a resumable opt-in Preprod smoke test. All 43 Cardano package tests pass. No credentials were generated and no live transaction was submitted; funded Preprod verification remains pending.
- **2 Dec**: P3 implemented authenticated current-state queries, bounded confirmation polling, anchored Blockfrost history pagination and all registry event reconstruction. Duplicate lineages remain separate, malformed history and frozen replay-key collisions fail closed, and 32 Cardano package tests pass offline. Live Preprod behavior remains unverified.
- **2 Dec**: P3 added Mesh builders for register, amend, pledge, default, close and cancel, with offline Plutus evaluation, blueprint loading and authenticated UTxO resolution. Live chain capabilities remain pending.

- **2 Dec**: P3 completed the Phase 3 validator review, expanded adversarial checks and recorded execution measurements and the P2 handoff. Preprod verification remains pending.
- **2 Dec**: P3 verified the registry validator, regenerated the Plutus V3 blueprint and passed the Cardano, API and frontend regression checks. Mesh and Preprod remain future work.
- **1 Dec**: P3 Phase 1 foundation added: Aiken contract scaffold and blueprint, frozen registry datum/state types, fail-closed validator, Mesh-backed package boundary, documentation and smoke tests. Aiken format/check/build and TypeScript typecheck/build/tests pass; no wallet or transaction was created.
- **1 Dec**: P2 Stage 1 finished on `backend-Nadil`. API serves the whole flow over HTTP with `CHAIN_MODE=fake`; `http-api.ts` implements every method (10 vitest tests with mocked `fetch`); API and web Dockerfiles; README versions table; `apps/api/README.md`. Checked: 54 API tests and 19 web tests pass, builds and lint clean, and the demo story clicked through in the browser on the Docker images (real `/check/invoice` returned the LKR 30,000 difference; real slip OCR flagged a wrong account and reference; a re-uploaded invoice was refused at the pledge with `already-financed`). Differences from `docs/interfaces.md` for P1 are listed in `apps/api/README.md` ("How it behaves").
- **28 Nov**: P2 tables added (migration `20261128075205_add_workflow_tables`); build, 10 API tests and seed pass in the dev container. `memberships` is a person-to-organization link, not used until there is sign-in.
- **28 Nov**: API uses `statusLabels`, `listingStatusCodes`, `Currency`, `Money` and `isCurrency` from `@invoice-veil/shared` instead of its own copies (build and 10 API tests pass).
- **28 Nov**: Stage 0 fixed without a meeting: `docs/interfaces.md`, interface types and fakes in `packages/shared`, chain env var names in `.env.example`.
- **27 Nov**: Roles rearranged (P1 = AI + integration lead), `TASKS.md` rewritten into independent tracks with a 3 Dec hand-off, this file added, README Team and Folders tables updated.
- **24 Nov**: Extraction service added to Compose and proxied through the API; dev container deps moved to Docker volumes; seed script and first real read path (`GET /invoices`); README how-to-run.
- **22–23 Nov**: Starter projects merged (web, API + shared, extraction service).

## Phase 7.2.1

Demeter pacing, shared cooldown and validated bounded datum caching added.
Existing pledge submission evidence is preserved; full live verification is
still pending. See the Cardano package README for configuration, request-count
comparison and the read-only verification command. No live transaction was
signed or submitted.

## P3 Phase 7.3 — local closure acceptance

The lifecycle harness now handles Close after confirmed Defaulted v1 or direct
Pledged v0. It can pledge a confirmed registration without amendment while
blocking unresolved amendments, and blocks closure while a default is unresolved.
The operation retains lender-only approval, current UTxO/evaluation checks,
atomic intent, one submission attempt and authenticated historical verification.
The Cardano package README contains the separate Scenario A/B developer commands.
Existing Phase 7.1/7.2 on-chain evidence and provider pacing remain preserved.
No live closure transaction was signed or submitted during this implementation.
Live acceptance remains pending for both closure scenarios.

Local Phase 7.3 validation (9 Dec 2026): Cardano typecheck/build and 93/93
tests pass (90 baseline plus three focused closure-path tests); Aiken
format/check/build and 67/67 checks pass; shared and API builds and 10/10 API
tests pass; frontend build, 12/12 tests and lint pass. CLI syntax and Git
whitespace checks pass. Existing Scenario A manifest validates against unchanged
plan hashes, with register/amend/pledge/default still confirmed. Reviewed
validator hash and blueprint SHA-256 match the required values. Live closure
acceptance for Scenario A and Scenario B remains pending developer execution.

## P3 Phase 7.4 — cancellation harness implemented; live acceptance pending

Both Phase 7.3 closure scenarios are developer reported as live verified:
Scenario A ended Closed v1 with five verified events; Scenario B ended Closed
v0 with registered → pledged → closed. The existing manifests and Phase 6C
evidence remain untouched. Phase 7.4 extends the same lifecycle command with
Cancel from confirmed Available v0 or v1, reusing the existing builder and
execution safeguards. A fresh separate run is required for live acceptance.
The Cardano package README has exact developer commands. No live transaction
was signed or submitted during implementation.

Local Phase 7.4 validation (9 Dec 2026): Cardano typecheck/build and 96/96
tests passed (93 baseline plus three cancellation tests); Aiken format/check/build
and 67/67 checks passed; shared/API build and 10/10 API tests passed; frontend
build, 12/12 tests and lint passed. CLI syntax and Git whitespace checks passed.
Both existing closure manifests validate with all prior operations confirmed and
unchanged plan hashes. Reviewed validator hash and blueprint checksum match.
The new cancellation run has not been created or submitted live.

## P3 Phase 7.5 — competing pledge protection

Developer-supplied Phase 7.4 Scenario C confirms registered → cancelled, with
Cancelled v0 and a preserved terminal registry output. A new lifecycle contest
command prepares a normal executable pledge and a separate unsigned alternate
against one confirmed Available predecessor. The alternate uses the existing
buyer wallet as a distinct proposed lender and is kept in an ignored diagnostic
artifact. Offline tests evaluate both candidates with Scalus and simulate
both winner orders; the losing original input becomes stale. Read-only contest
reconciliation also requires one winning Pledged output, two authentic events,
loser not indexed and a script-rejected second pledge. No live registration or
pledge was signed or submitted here. Developer-controlled live acceptance is
pending; the Cardano README has exact commands and scope limitations.

Local Phase 7.5 validation (9 Dec 2026): Cardano typecheck/build and 97/97
tests pass (96 baseline plus one two-order competing pledge test); Aiken
format/check/build and 67/67 checks pass; shared/API build and 10/10 API
tests pass; frontend build, 12/12 tests and lint pass. CLI syntax and Git
whitespace checks pass. Three prior live manifests validate with unchanged
confirmed plans. Validator hash and blueprint checksum match the reviewed
identities. Live Scenario D remains pending developer execution.

## Phase 7.6 — local authorization acceptance

Phase 7.5 is live verified per supplied Scenario D evidence. Added a bounded,
read-only lifecycle `security check` for Default and Close with unrelated lender
context, using valid controls and the existing builder/evaluator. No operation
plans or confirmed evidence are modified. Authorization and prohibited-state
coverage matrices are in the Cardano README and SECURITY.md. Existing Aiken
matrix/signer tests are reused; focused Scalus tests cover context mutation and
failure classification. Phase 7.6 live negative acceptance remains pending.

Phase 7.6 local validation: Cardano typecheck/build and 100/100 tests pass
(97 existing plus three focused acceptance tests); Aiken format/check/build
and 67/67 checks pass; shared/API builds and 10/10 API tests pass; frontend
build, 12/12 tests and lint pass. CLI syntax and whitespace checks pass.
Validator hash and blueprint checksum match the reviewed identities.
The live read-only command has not been run; acceptance remains pending
Scenario D evaluation by the developer. No negative candidate was signed or
submitted, and pre-existing staging was preserved.

## Phase 7.7 consolidated acceptance

Added read-only `preprod:lifecycle acceptance check` with explicit JSON
configuration, one authenticated history scan, current-state comparisons and
fourteen expected confirmations across five existing scenarios. See the
Cardano package README for exact configuration and command. No plans or
confirmed artifacts are written. Phase 7.6 Default/Close unrelated-lender
checks are live verified from developer-supplied logs; these representative
checks are distinguished from offline Aiken/Scalus coverage and fresh read
verification. Provider failure is incomplete acceptance, never a pass.
Fresh consolidated live read verification remains pending developer execution.

Phase 7.7 validation: 103/103 Cardano tests, 67/67 Aiken checks, 10/10 API
and 12/12 frontend tests passed. Required builds, typecheck, format, lint and
CLI syntax checks passed. Existing evidence configuration was loaded successfully
in an offline transport test, with an intentionally unavailable provider
correctly yielding incomplete. No provider credentials are exported here, so
fresh consolidated ledger verification remains pending. No plans, wallets or
confirmed evidence were modified; pre-existing staging was preserved.

## 11 Dec 2026 — Login setup and responsive story

The login story now stays visible on narrow and short screens and the page can
scroll instead of clipping its content. API database credential, connection and
missing-table failures return a specific 503 message during admin setup. Web and
API builds pass. A live admin setup probe with an invalid body returned the
expected 503 without creating an account. PostgreSQL still rejects the configured
`invoice_dev` password; admin creation remains blocked until the database
credentials are reconciled and migrations are applied.

An optional `CLOUD_DATABASE_URL` now takes precedence over Compose's local
`DATABASE_URL` in the API and Prisma migration config. Compose passes the value
to both the dev container and built API, and the README documents migration and
health checks. A Neon URL is now present in the private `.env`; read-only Prisma
status connects. Prisma migration config uses the direct Neon endpoint while
the API retains the pooled URL. The user confirmed the URL belongs to
`my-neon-project` / `production`; the database had no tables before migration,
all five migrations applied, Prisma reports the schema up to date, and API
health reports the database connected. Admin setup with an invalid body now
returns validation error 400, proving it reaches the database. The connection
string was removed from the tracked `.env.example` and is absent from tracked
files. The Neon plugin remains unconnected, so the project and branch identity
rests on the user's URL confirmation rather than an independent Neon API check.

## 11 Dec 2026 — Management dashboards

Added separate super admin and manager dashboard views. Both show application
totals, organization/account mix, invoice status and value by currency, payment
activity, recent invoices, and pending supplier approvals. Super admin retains
all manager account actions and can create/restrict managers. A restricted
`GET /management/summary` endpoint supplies aggregate data without document or
bank details. API and frontend builds, API typecheck, and focused summary
authorization/aggregation tests pass. The new dashboard was not exercised with
a signed-in browser session in this workspace. A Neon registration timeout was
also observed in the API logs; password hashing now runs before the organization
transaction, with a longer transaction window. Registration was not re-run
against the production branch because that would create a real account.
