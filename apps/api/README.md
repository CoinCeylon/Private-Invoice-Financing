# invoice-veil API (P2)

Express 5 + Prisma 7 on PostgreSQL. Serves every `InvoiceVeilApi` method of the web app
(`apps/web/src/lib/api.ts`) over the routes frozen in `docs/interfaces.md` § 6, runs every `InvoiceAction` as a
checked state change, and is the only part that talks to the extraction service and the chains.

## Run it

Inside the dev container, from the repository root:

```bash
pnpm --filter @invoice-veil/shared build
pnpm --filter api db:generate
pnpm --filter api exec prisma migrate deploy
pnpm --filter api dev           # http://localhost:4000/health
pnpm --filter api typecheck     # sources and tests
```

There is no demo seed. Register supplier, buyer, or lender accounts from the web login page. Supplier accounts
start pending (`202`, no session) and cannot sign in until a manager or admin approves them. This applies to
suppliers, buyers and lenders alike. Only the software owner can create managers, and managers can approve, reject,
restrict or restore supplier, buyer, and lender accounts.

The API loads `apps/api/.env` first and uses the repository root `.env` for values that are missing or blank. Restart the API after changing either file.

Before starting the API, set `BANK_DETAILS_ENCRYPTION_KEY` to a persistent 32-byte hex key (`openssl rand -hex 32`). Lender payout details are encrypted at rest with this key; losing or changing it makes existing payout details unreadable.

To create the first owner account, set a one-time `ADMIN_BOOTSTRAP_TOKEN` in the API environment, open the login
page, choose **First-time admin setup**, and enter that token with the owner's account details. Remove the token from
the environment after setup. Later administrators can only be created by the existing owner workflow.

The Docker image is `apps/api/Dockerfile` (build from the repository root); it applies migrations on start.

| Variable | Default | Meaning |
|---|---|---|
| `DATABASE_URL` | (set by the dev container) | PostgreSQL |
| `EXTRACTION_URL` | `http://localhost:8000` | extraction service (`http://extraction:8000` in Docker) |
| `CHAIN_MODE` | `fake` locally / `real` in the Compose app profile | `fake`: `FakeRegistry` + `FakeProver`. `real`: Cardano Preprod + Midnight libraries |
| `PORT` | `4000` | |
| `INDEXER_INTERVAL_MS` | `5000` | how often the chain event indexer polls |
| `ADMIN_BOOTSTRAP_TOKEN` | unset | one-time secret required to create the first admin; remove it after setup |
| `BANK_DETAILS_ENCRYPTION_KEY` | unset | persistent 32-byte hex key for encrypting lender payout details at rest |

## Routes

Finance routes require the HTTP-only session cookie from `/auth/login`; sessions expire one hour after sign-in, and the `role` query is checked against that account.
Errors are `{ "error": "<sentence>", "code": "..." }`.

| Route | Does |
|---|---|
| `GET /ledger-snapshot` | most recently updated registered invoice the role can see; 404 if none |
| `GET /invoices` | `InvoiceSummary[]` the role can see |
| `GET /invoices/:id` | `InvoiceDetail` for the role; 404 when missing or not visible (never says which) |
| `POST /invoices` | approved supplier upload, multipart with required `file` and `buyerId` → 201 `{ id }` |
| `POST /invoices/:id/extract` | supplier reruns extraction on the stored document of a draft invoice |
| `POST /invoices/:id/actions` | an `InvoiceAction` as JSON → 204. Slip file: multipart with `action` (JSON string) and `file` |
| `GET /invoices/:id/documents/:kind` | the stored file (`invoice`, `purchase-order`, `delivery-receipt`, `slip`), same visibility as the data |
| `GET /health` | database status and `chainMode` |
| `POST /extract/invoice` | authenticated approved-supplier pass-through to the extraction service |
| `POST /auth/register` | creates a supplier, buyer, or lender organization account; suppliers start pending |
| `POST /auth/login`, `POST /auth/logout`, `GET /auth/me` | email/password session management |
| `POST /auth/cardano-wallet` | binds the signed-in account to a CIP-30 Cardano Preprod address |
| `POST /auth/bootstrap-admin` | one-time owner setup, gated by `ADMIN_BOOTSTRAP_TOKEN` |
| `GET /organizations/buyers` | active buyer organizations available to an approved supplier |
| `GET /management/accounts`, `PATCH /management/accounts/:id` | manager/admin account approval, rejection and restriction (a pending account can only become `ACTIVE` or `SUSPENDED`) |
| `POST /management/accounts/approve-pending` | manager/admin: approve every waiting supplier, buyer and lender → `{ approved }` |
| `GET /management/summary` | manager/admin application totals, financial workflow counts, and recent invoice activity |
| `POST /management/managers` | admin-only manager creation |

## Where things are

| File | What |
|---|---|
| `src/app.ts`, `src/index.ts` | routes; start-up (fake-chain restore, indexer timer) |
| `src/workflow.ts` | upload and every action: who, from which status (`actionRules`), extra checks, chain calls |
| `src/views.ts` | what each role sees (pure functions; mirrors `canView`, `canReadAmount`, `project` in `mock-api.ts`) |
| `src/checks.ts` | lender proof check, opening check, buyer track record |
| `src/indexer.ts` | chain event indexer (`listEvents` → `chain_events`, upsert on `tx_id, kind`) |
| `src/chain.ts` | `CHAIN_MODE` wiring |
| `src/startup.ts` | rebuilds the fake chains from the database; clears work a restart interrupted |
| `src/auth.ts` | password hashing, HTTP-only sessions, registration, first-admin bootstrap, account management |

## How it behaves (notes for integration)

- **Status changes** are compare-and-set on the current status, so two requests can never both act on the same
  status (for example two `select-offer` at once: one gets 409).
- **Chain transactions** are stored as pending when submitted and confirmed by the indexer; with fake chains this
  happens within the same request. A confirmed close moves `Balance sent` to `Closed`.
- **Approval** runs `/check/invoice` with the invoice as submitted against the buyer's PO and receipt. The result is
  stored in `invoices.check_result` for the record; it does not block approval (the buyer decides the amount) and
  approval still works when the extraction service is down. `BuyerInvoice` has no field to show it yet.
- **Re-uploaded invoice** (same buyer and invoice number, so the same invoice key): approval finds the existing
  Cardano entry and links the record to it, taking over the committed fields of the record that registered it
  (amount, due date, document hash, salt). It is the same invoice, so it opens the same commitment; the flow can
  reach `sign-pledge`, where the validator refuses the second pledge (409 `already-financed`).
- **Lenders** see `provenMinimum` only when Midnight verifies the proof and the Cardano entry holds the same
  commitment and is Available (or pledged to that lender). `canQuote` follows the listing status, as in the mock.
- **Disclosure**: amount, supplier, documents and payment details go to the selected lender from `Offer selected`
  (as `docs/interfaces.md` § 6 and the mock say), because the lender reviews the documents and runs the opening
  check before signing the pledge.
- **Opening check** (`financing.commitmentVerified`, and required by `sign-pledge`): recomputes the commitment from
  the disclosed fields, the salt and the SHA-256 of the stored file, and compares it with Cardano.
- **Payment instruction**: the payee is checked against the Cardano entry, and bank details come from the selected
  lender organization's account profile.
- **Slips**: an uploaded slip goes to `/extract/slip` with the instruction. Reading happens after the request
  answers; the web app polls while the result is `pending`.

## Known limits

- `CHAIN_MODE=real` uses the Cardano Preprod registry and Midnight prover. Configure the selected provider, all four
  `CARDANO_*_MNEMONIC` variables, `MIDNIGHT_WALLET_SEED`, and `MIDNIGHT_CONTRACT_ADDRESS` in the API environment.
  These must be dedicated testnet wallets; the API currently signs transactions with platform-managed test wallets.
- The real Cardano adapter supports Demeter or Blockfrost Preprod. Midnight settings and endpoint overrides are documented
  in the repository `.env.example` and `docs/interfaces.md` § 9.
- Late payments, penalties and Defaulted (Stage 3) are not built: `late`, `supplierPenalty` and `lenderPenalty`
  are always null and no action leads to `Late` or `Defaulted`.
- `CHAIN_MODE=fake` remains the local default. The wallet-binding route does not yet replace the legacy server signer
  used by Cardano actions; do not treat this checkout as a non-custodial production deployment yet.
- In fake mode the chains live in memory; the API replays the database into them when it starts.

## Real-chain startup and login availability

`CHAIN_MODE=real` uses Cardano Preprod and Midnight Preview by default. The API
honors `CARDANO_PROVIDER=demeter` and `CARDANO_EVALUATOR=ogmios`; a Blockfrost
project ID is required only when the selected Cardano provider is Blockfrost.

Configure the four `CARDANO_*_MNEMONIC` values (supplier, buyer, lender A and
lender B), `MIDNIGHT_WALLET_SEED`, and `MIDNIGHT_CONTRACT_ADDRESS` in the private
root `.env`. Use dedicated funded testnet wallets. The current server-side role
wallet model is for testnet integration testing, not production custody. This
repository is not a Cardano mainnet production deployment: it does not support
mainnet provider configuration or user-wallet transaction authorization yet.

Both Docker images install Compact 0.36.1 and compile/build the Midnight library.
Rebuild the development image after pulling these changes:

```sh
docker compose --profile dev up -d --build dev-app
```

The compiled app uses `docker compose --profile app up -d --build` and port 8080;
the development app uses port 5173. Docker uses the internal proof-server address.

Missing chain configuration or artifacts no longer take login offline. `/health`
returns HTTP 200 for a connected account database and reports `status: degraded`
and `chainStatus: unavailable` when chain initialization fails. Finance routes
return HTTP 503 before writing state; no fake adapters are substituted. Restart
after completing the configuration. `chainStatus: initialized` only means the
libraries initialized; it does not verify funding, provider reachability, or an
end-to-end transaction. Network indicators show unverified connectivity honestly.
