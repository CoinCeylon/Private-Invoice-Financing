# invoice-veil: Progress

Where the project stands right now. `TASKS.md` is the plan; this file is the state.
**Update it at the end of every work session** (what changed, what is next, what is blocked).

Last updated: **10 Dec 2026**

## Stage

**Stage 1 (independent build).** Stage 0 interfaces were fixed on 28 Nov without a meeting: `docs/interfaces.md`. Roles were rearranged on 27 Nov:
P1 owns all AI work and integrates everyone's modules; P2 backend, P3 Cardano, P4 Midnight,
P5 frontend and research. Hand-off of every module is due **3 Dec, 11:59 PM**.

## By area

| Area | Owner | State |
|---|---|---|
| Dev environment | – | Done. Compose runs Postgres 16, Midnight proof server (6300) and the extraction service. Dev container pins all tools and keeps `node_modules` / `.venv` in Docker volumes. `apps/api/Dockerfile` and `apps/web/Dockerfile` (Caddy) build; `docker compose --profile app up --build` runs the built app on http://localhost:8080. Versions table in the README. |
| Frontend `apps/web` | P5 | Far along on mocks. Role switcher, ledger overview, invoice list, upload + extraction review, buyer approval, proof panel, quote panel, offer comparison, settlement tracker, slip upload, track record. Runs on `mock-api.ts` by default; with `VITE_INVOICE_API=http` every screen runs on the API (`http-api.ts` implements the full `InvoiceVeilApi`; whole demo clicked through on 1 Dec). `Currency` and `Money` come from `@invoice-veil/shared`. Wallet button is mocked (no real CIP-30 yet). |
| Backend `apps/api` | P2 | **Stage 1 done (1 Dec).** Every `InvoiceVeilApi` route (`docs/interfaces.md` § 6) and the document route; every `InvoiceAction` checked against `actionRules` with the mock's messages; upload stores the file and calls `/extract/invoice` (no file: generated fictional sample); approval runs `/check/invoice` (stored, advisory) and registers on Cardano; proof and slip reading run in the background; sealed offers; disclosure to the selected lender only; opening check; payee read from Cardano; settlement and buyer track record from payment history. `CHAIN_MODE=fake` uses the shared fakes and rebuilds them from the database at start. Chain event indexer (upsert on `tx_id, kind`). Migration `serve_workflow` adds `invoice_status_changes`, invoice number and term, PO and receipt line items, payment arrival day. Seed: PO-7781 and GRN-3309 (LKR 120,000), INV-2026-0042 (LKR 150,000) awaiting review, six paid invoices. 54 tests (workflow, visibility, indexer, restart) on throwaway databases. How to use: `apps/api/README.md`. |
| Shared `packages/shared` | P2 | Stage 0 interfaces in place: money, status codes and `actionRules`, commitment format, `CardanoRegistry`, `MinimumValueProver`, extraction types, HTTP routes. `FakeRegistry` and `FakeProver` in `@invoice-veil/shared/fakes` pass the acceptance scenario and drive the API in fake mode. Used by the web app (`routes`, money types). No test runner in the package itself; the API tests cover the fakes. |
| AI `services/extraction` | P1 | Working. FastAPI with `/extract/invoice`, `/check/invoice`, `/extract/slip`; deskewing; 26 tests; 10 fictional samples with truth files; `metrics.json` shows 100% field accuracy on those samples. `/extract/slip` already matches a slip against a payment instruction. Harder samples and the LKR 150,000 vs 120,000 demo case still to do. |
| Cardano `contracts/cardano` | P3 | Not started (folder does not exist yet). No preprod wallets or spike recorded. |
| Midnight `contracts/midnight` | P4 | **Phase 1 spike done (10 Dec)** on `p4/midnight-min-value`. Counter contract compiles with `compact` 0.36.1; standalone pnpm project on Midnight.js 5.0.1 / Wallet SDK 2.0.1; deployed to **Preview** and called once with proofs from the local proof server (`deployments/preview-counter.json`). **Phase 2 done (10 Dec):** `src/minimum-value.compact` with ledger `proven`, circuit `proveMinimum` and pure `commitmentOf`; 19 in-memory tests pass (`pnpm test`). **Phase 3 done (10 Dec):** `packages/proof-verifier` implements `MinimumValueProver` (`createMinimumValueProver(midnightConfigFromEnv())`, or `{ backend: "memory" }`); 33 tests pass, including the FakeProver scenario on the real circuit and the commitment byte-for-byte check. **Phase 4 done (10 Dec):** `pnpm acceptance` passed on Preview: minimum-value contract `45931a69…7c79`, proof tx `001165f7…2b85e` (LKR 120,000, local proof 5 s, on chain 24 s), verify true, altered amount and LKR 80,000 refused by library and circuit. Ready for P1 to set `CHAIN_MODE=real` with `MIDNIGHT_CONTRACT_ADDRESS`. Not merged to `main` yet. How to use: `packages/proof-verifier/README.md`. How to use: `contracts/midnight/README.md`. |
| Research | P5 | No interviews recorded yet. Two are due by 30 Nov. |

## Next up

- Everyone: read your section of `docs/interfaces.md`, raise problems with P1 by 29 Nov.
- P3: tool spike (faucet wallets, first transaction). P4 spike and minimum-value circuit done 10 Dec; Phases 1 to 4 done 10 Dec (contract on Preview, proof library, acceptance run); hand-off notes in `packages/proof-verifier/README.md`, merge to `main` pending.
- P2: hand-off by 3 Dec (merge `backend-Nadil` to `main`), then Stage 3 items: late-payment penalty, lender balance deadline, Defaulted fixture, cloud deployment with Compose and Caddy.
- P1 (integration): wire `CHAIN_MODE=real` in `createChainServices` (`apps/api/src/chain.ts`); decide whether the buyer approval screen should show the stored `/check/invoice` result (needs a field in `BuyerInvoice`).
- P5: change the mock's USD threshold to 100,000 minor units to match `MIN1K_USD_V1`.

## Risks and blockers

- Cardano and Midnight work has not started and is 6 days from hand-off.
- Organizer GitHub access must be confirmed by 5 Dec, 11:59 PM.
- The API assumes one running instance: actions on an invoice are serialised in memory, and fake chains live in memory.

## Branches

- `main`: everything above.
- `Invoice-List-Slice-Nadil` (local and remote): older slice of the invoice list work; check whether it is already in `main` before deleting.

## Log

- **10 Dec**: P4 Phase 4. `packages/proof-verifier/scripts/acceptance.ts` deployed the minimum-value contract to Midnight Preview (`45931a69ea1e9c0551cf287aaec6abf77a0c713ceaf914b78b8283ea6ec27c79`, deploy tx `00eeba72…df2d9`) and proved LKR 120,000 against `MIN100K_LKR_V1` (tx `001165f7…2b85e`); verify true for LKR and false for USD; altered amount → `commitment-mismatch` and LKR 80,000 → `below-threshold`, both in the library and from the circuit through Midnight.js. Deploy and prove share one wallet session. Results in `contracts/midnight/deployments/preview-minimum-value.json`. For P1: env vars and differences from `docs/interfaces.md` are in the proof-verifier README.
- **10 Dec**: P4 Phase 3. `packages/proof-verifier` added to the workspace (root `pnpm-workspace.yaml` now allows the Midnight packages' native builds: classic-level, msgpackr-extract, protobufjs). `computeCommitment` uses the contract's pure circuit; `prove` fails fast, then proves with the local proof server and reports local then chain; `verify` reads the indexer only. Differences from `docs/interfaces.md` listed in its README. Real-network path builds and typechecks but is first exercised on testnet in Phase 4.
- **10 Dec**: P4 Phase 2. Minimum-value contract compiles with `compact` 0.36.1 (no disclosure beyond commitment and threshold code). Checks in order: version 1 and hash → `commitment-mismatch`, currency → `wrong-currency`, amount → `below-threshold`; an unknown threshold code fails with `unknown-threshold` (not in `ProofErrorCode`; the library will never send one). 19 vitest tests run the circuit in memory with the Compact runtime. Not yet proven or deployed on testnet (Phase 3/4).
- **10 Dec**: P4 Midnight spike on `p4/midnight-min-value`. `contracts/midnight`: counter contract, wallet and deploy scripts. Deployed to Midnight Preview (contract `22c3a8c0…363f`, deploy tx `00f24b26…fb60`, increment tx `00e9da13…d270`); deploy and call took about 25 s each, but a new wallet first syncs for about 15 to 25 min. Midnight-hosted Preprod endpoints are gone (Preprod now needs a Blockfrost Midnight token), so Preview is used. Midnight now recommends compiler 0.37.0 with Midnight.js 6; we stay on the pinned 0.36.1 with Midnight.js 5.0.1, which testnet still accepts.
- **1 Dec**: P2 Stage 1 finished on `backend-Nadil`. API serves the whole flow over HTTP with `CHAIN_MODE=fake`; `http-api.ts` implements every method (10 vitest tests with mocked `fetch`); API and web Dockerfiles; README versions table; `apps/api/README.md`. Checked: 54 API tests and 19 web tests pass, builds and lint clean, and the demo story clicked through in the browser on the Docker images (real `/check/invoice` returned the LKR 30,000 difference; real slip OCR flagged a wrong account and reference; a re-uploaded invoice was refused at the pledge with `already-financed`). Differences from `docs/interfaces.md` for P1 are listed in `apps/api/README.md` ("How it behaves").
- **28 Nov**: P2 tables added (migration `20261128075205_add_workflow_tables`); build, 10 API tests and seed pass in the dev container. `memberships` is a person-to-organization link, not used until there is sign-in.
- **28 Nov**: API uses `statusLabels`, `listingStatusCodes`, `Currency`, `Money` and `isCurrency` from `@invoice-veil/shared` instead of its own copies (build and 10 API tests pass).
- **28 Nov**: Stage 0 fixed without a meeting: `docs/interfaces.md`, interface types and fakes in `packages/shared`, chain env var names in `.env.example`.
- **27 Nov**: Roles rearranged (P1 = AI + integration lead), `TASKS.md` rewritten into independent tracks with a 3 Dec hand-off, this file added, README Team and Folders tables updated.
- **24 Nov**: Extraction service added to Compose and proxied through the API; dev container deps moved to Docker volumes; seed script and first real read path (`GET /invoices`); README how-to-run.
- **22–23 Nov**: Starter projects merged (web, API + shared, extraction service).
