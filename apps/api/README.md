# invoice-veil API (P2)

Express 5 + Prisma 7 on PostgreSQL. Serves every `InvoiceVeilApi` method of the web app
(`apps/web/src/lib/api.ts`) over the routes frozen in `docs/interfaces.md` § 6, runs every `InvoiceAction` as a
checked state change, and is the only part that talks to the extraction service and the chains.

## Run it

Inside the dev container, from the repository root:

```bash
pnpm --filter @invoice-veil/shared build
pnpm --filter api exec prisma migrate deploy
pnpm --filter api db:seed       # fictional demo data; restart the API afterwards
pnpm --filter api dev           # http://localhost:4000/health
pnpm --filter api test          # needs DATABASE_URL: each test file makes and drops its own database
pnpm --filter api typecheck     # sources and tests
```

The Docker image is `apps/api/Dockerfile` (build from the repository root); it applies migrations on start.

| Variable | Default | Meaning |
|---|---|---|
| `DATABASE_URL` | (set by the dev container) | PostgreSQL |
| `EXTRACTION_URL` | `http://localhost:8000` | extraction service (`http://extraction:8000` in Docker) |
| `CHAIN_MODE` | `fake` | `fake`: `FakeRegistry` + `FakeProver`. `real`: P3's and P4's libraries (not wired yet, see below) |
| `PORT` | `4000` | |
| `INDEXER_INTERVAL_MS` | `5000` | how often the chain event indexer polls |

## Routes

Every route takes `?role=supplier|buyer|lender-a|lender-b`. Errors are `{ "error": "<sentence>", "code": "..." }`.

| Route | Does |
|---|---|
| `GET /ledger-snapshot` | most recently updated registered invoice the role can see; 404 if none |
| `GET /invoices` | `InvoiceSummary[]` the role can see |
| `GET /invoices/:id` | `InvoiceDetail` for the role; 404 when missing or not visible (never says which) |
| `POST /invoices` | supplier upload, multipart with optional `file` (PDF, PNG, JPEG, at most 10 MB) → 201 `{ id }` |
| `POST /invoices/:id/actions` | an `InvoiceAction` as JSON → 204. Slip file: multipart with `action` (JSON string) and `file` |
| `GET /invoices/:id/documents/:kind` | the stored file (`invoice`, `purchase-order`, `delivery-receipt`, `slip`), same visibility as the data |
| `GET /health` | database status and `chainMode` |
| `POST /extract/invoice` | pass-through to the extraction service, for trying the reader alone |

```bash
curl -F file=@services/extraction/samples/invoice_0042.pdf "localhost:4000/invoices?role=supplier"
curl -X POST -H 'content-type: application/json' "localhost:4000/invoices/INV-2026-0042/actions?role=buyer" \
  -d '{"type":"approve","amount":{"minorUnits":12000000,"currency":"LKR"},"acceptedTerms":true}'
curl "localhost:4000/invoices/INV-2026-0042?role=lender-b"
```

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
| `prisma/seed.ts` | four organizations, PO-7781 and GRN-3309 (LKR 120,000), INV-2026-0042 (LKR 150,000) awaiting review, six paid invoices for the track record |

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
- **Payment instruction**: the payee is read from the Cardano entry, not the database. The reference is
  `INV-<last 4 of the invoice>-<01 for Lender A, 02 for Lender B>`, the form the slip reader recognises.
- **Upload without a file** ("Use sample invoice") stores a generated, fictional sample PDF with sample extraction
  results (LKR 150,000 against PO-7781), without calling the extraction service.
- **Slips**: an uploaded slip goes to `/extract/slip` with the instruction; the web app's demo slips are decided as
  in the mock. Reading happens after the request answers; the web app polls while the result is `pending`.

## Known limits

- `CHAIN_MODE=real` uses the Cardano Preprod registry and Midnight prover. Set `BLOCKFROST_PROJECT_ID`, all four
  `CARDANO_*_MNEMONIC` variables, `MIDNIGHT_WALLET_SEED`, and `MIDNIGHT_CONTRACT_ADDRESS` in the API environment.
  These must be testnet-only demo wallets; the API signs Cardano transactions server-side for the selected demo role.
- The real Cardano adapter currently uses Blockfrost Preprod. Midnight settings and endpoint overrides are documented
  in the repository `.env.example` and `docs/interfaces.md` § 9.
- Late payments, penalties and Defaulted (Stage 3) are not built: `late`, `supplierPenalty` and `lenderPenalty`
  are always null and no action leads to `Late` or `Defaulted`.
- No sign-in: the `role` query parameter decides who is acting.
- In fake mode the chains live in memory; the API replays the database into them when it starts.
