# Invoice-Veil

Private invoice financing on Cardano and Midnight. Lenders compete for an invoice without seeing it, only the
chosen lender gets the documents, and the same invoice can never be financed twice.

**UniHack 2026** · Digital Finance & Real-World Assets · Cardano + Midnight · Apache 2.0

- **Demo recording:** [`Demo Video.mp3`](<Demo%20Video.mp3>)
- **Demo video:** [![Watch the Invoice-Veil demo](https://img.youtube.com/vi/r0ZL5nyRLlM/hqdefault.jpg)](https://youtu.be/r0ZL5nyRLlM)
- **Project document:** [`docs/PROJECT.md`](docs/PROJECT.md): users, architecture, privacy model, business model, evidence and limits

All companies, people and invoices in this repository are fictional. Both blockchains are test networks. This
repository is a prototype and is not production-ready for real-money financing.

## Project status

The table below distinguishes repository evidence from claims that require a live environment. Status was reviewed on
14 December 2026.

| Area | Status | What that means |
| --- | --- | --- |
| Local fake-chain workflow | Working in the repository | The application supports the supplier, buyer, lender, manager and admin flows with `CHAIN_MODE=fake`. |
| Web tests | Verified: 40/40 passed | Executed from the current checkout. |
| Midnight proof-verifier tests | Verified: 42/42 passed | Executed from the current checkout; these are library tests, not a new Preview proof. |
| API tests | Not re-verified in this environment | The last recorded project result is documented in [`PROGRESS.md`](PROGRESS.md); run them in the dev container. |
| Cardano registry tests | Not re-verified in this environment | The last recorded project result is documented in [`PROGRESS.md`](PROGRESS.md); run them in the dev container. |
| Cardano Preprod and Midnight Preview | Test-network evidence exists | This does not mean that the current local API is connected or that production readiness is established. |
| Real-chain end-to-end application | Not complete | It requires funded test wallets and live configuration. |
| Production wallet signing | Not complete | Current workflow code still uses server-held test wallets for chain actions. |

For a current runtime check, start the application and inspect `/health`, `/health/networks`, and the relevant service
logs. A configured adapter or a healthy service endpoint alone does not prove that a complete blockchain transaction or
Gemini extraction request succeeded.

## The idea in 3 lines

1. Lenders compete to give money for an invoice, **without seeing the invoice**.
2. When one lender wins, **no other lender can take the same invoice**.
3. The buyer pays **only the winning lender**.

---

## Who it is for

| User | Their problem today | What Invoice-Veil gives them |
| --- | --- | --- |
| **Suppliers**: small manufacturers, exporters and distributors (Sri Lanka first) paid on 30–90 day terms | Need cash now; to compare lenders they must show every lender their customers and prices | Competing offers from lenders who never see the invoice, and cash before the due date |
| **Lenders**: banks, finance companies, fintechs | Cannot see whether another lender already financed the invoice; check every document by hand | A buyer-confirmed invoice, a proof of its minimum value, and a public record that nobody else holds it |
| **Buyers**: larger companies that receive many invoices | Asked by email to "pay the lender instead", with no way to verify it | One screen to approve an invoice; the payee comes from a public record, not an email |

These groups and their motivations are our working assumptions. We have prepared an
[interview guide](research/interview-guide.md) but have not yet interviewed real users.

---

## The problem

A small company (the **supplier**) sells boxes to a supermarket (the **buyer**).

The supermarket says: _"I will pay you LKR 120,000 in 45 days."_

But the supplier needs money **now** to pay workers and buy materials. So it goes to a **lender**, who gives
money now (for example LKR 90,000), gets paid back later by the supermarket and keeps a small **fee**.
This is called **invoice financing**.

**Problem 1: Privacy.** To find the best price, the supplier must send the invoice to many lenders. Then
everyone sees private business details: prices, items and customers.

**Problem 2: Cheating.** A dishonest supplier can take the **same invoice** to two lenders and get money
**twice**. In 2025 the US auto-parts group **First Brands** collapsed, and some of its receivables were
reported to have been financed more than once.

---

## How it works

| Step | Who               | What happens                                                                              |
| ---- | ----------------- | ----------------------------------------------------------------------------------------- |
| 1    | Supplier          | Uploads the invoice. AI reads it.                                                         |
| 2    | Buyer             | Checks the invoice against its order and receipt and says "yes, this is real".            |
| 3    | Supplier          | **Midnight** proves "this invoice is at least LKR 5,000". The real amount stays secret. |
| 4    | Lenders           | See the proof and send sealed offers. They do **not** see the invoice or each other's offers. |
| 5    | Supplier          | Picks the best offer. **Only that lender** sees the full invoice.                         |
| 6    | Supplier + Lender | **Cardano** records the selected lender for the invoice.                                  |
| 7    | Anyone            | A second financing attempt is rejected by the Cardano registry contract.                  |
| 8    | Buyer             | Pays **only the recorded lender** shown by Cardano, and uploads the bank slip.            |

The full walkthrough, including default and cancellation, is in [`docs/PROJECT.md`](docs/PROJECT.md#3-how-it-works-one-invoice-from-upload-to-close).

---

## Where blockchain and privacy add value

### Midnight: the secret keeper 🔒

Midnight can **prove something is true without showing the details**. This is called a **zero-knowledge proof**.

> It's like proving you are over 18 **without** showing your birthday.

**In our app:** Midnight proves _"this invoice is at least LKR 5,000"_. The real amount (LKR 120,000) stays
hidden. Lenders trust this proof and quote without seeing the invoice. LKR invoices from LKR 5,000 up to
LKR 100,000,000 are accepted; USD invoices are proven against a USD 1,000 minimum. The proof is tied to a commitment (a hash
of the invoice fields and a secret salt), so the chosen lender can later check that the documents it receives
are exactly the ones that were proven.

### Cardano: the public notice board 📋

Cardano keeps a **shared record that nobody can secretly change**. A database run by one lender, or by us,
would ask everyone else to trust its operator; a public chain does not.

**In our app:** Cardano keeps a list of invoices. Each invoice has a status:

| Status        | Meaning                                              |
| ------------- | ---------------------------------------------------- |
| **Available** | No lender has it yet.                                |
| **Pledged**   | One lender owns it now.                              |
| **Defaulted** | The buyer did not pay; the lender's recourse terms apply. |
| **Closed**    | It is paid and finished. It can never be used again. |
| **Cancelled** | It was stopped before any lender took it.            |

**The strict rule:** an invoice can become "Pledged" **only once**. The Aiken smart contract itself refuses a
second pledge, and the buyer reads this board to know whom to pay. Only hashes, key hashes and the status are
public: no amounts, items or prices.

### In one line

> **Midnight keeps the amount secret while lenders compete. Cardano makes sure only one lender wins, and the buyer pays that lender.**

---

## How it is sustained

- **Lenders pay**, because they gain the most: fewer double-financing losses, cheaper document checks and a flow
  of buyer-confirmed deals.
- **Platform fee: 0.5% of the advance**, charged to the lender when a deal is funded (LKR 450 on the demo's
  LKR 90,000 advance). The quote screen already shows it (`platformFeeBps = 50` in
  [`apps/web/src/lib/offers.ts`](apps/web/src/lib/offers.ts)); the prototype does not collect it.
- **Optional lender subscription** for deal flow, buyer track records and reporting (not built).
- **Free for suppliers and buyers**, who bring the invoices and the approvals that make them financeable.
- Running costs per invoice are three small Cardano transactions, one Midnight proof and some OCR compute.

These prices are assumptions we still have to test with lenders. Adoption path (one lender with a few of its
suppliers first, then a second lender) and the numbers behind it:
[`docs/PROJECT.md`](docs/PROJECT.md#9-business-model-and-sustainability).

---

## What works and what was verified

**Previously verified on test networks**

These are recorded test-network results, not a claim that the networks are currently reachable from this checkout.

- Midnight Preview: the current LKR 5,000 minimum-value contract is `8eed170f…4ee6f198` (deployed 14 Dec). A
  LKR 120,000 proof against it (tx `0057889f…1570d7561d`) was verified by the running API through the live
  indexer. The earlier `45931a69…6ec27c79` contract uses the old LKR 100,000 threshold and must not be configured
  for new proofs; its acceptance runs (LKR and USD) are kept in
  [`contracts/midnight/deployments/`](contracts/midnight/deployments). Full IDs are in the
  [proof library README](packages/proof-verifier/README.md).
- Cardano Preprod: registry policy `a0e5aa37dedff28124083196c03f060731bffab473ba1827febad78c`. Register, amend,
  pledge, default, close, cancel and competing pledges (one wins, the other is refused) run live by the Cardano
  developer with the lifecycle harness in [`packages/cardano-registry`](packages/cardano-registry/README.md).

**Working locally**
- The full workflow for supplier, buyer, lender, manager and admin in the web app, on the authenticated API,
  with in-memory chains (`CHAIN_MODE=fake`) that follow the same interfaces and refusals as the real ones.
  On 14 Dec one invoice went from upload to **Closed** in the built app, with two sealed quotes, and the privacy
  checks held (no lender saw another's offer or the invoice before selection; the buyer saw no offers or fees).
- Cardano wallet connection: any CIP-30 wallet (Eternl, Lace) on Preprod connects, shows its tADA balance and is
  bound to the signed-in account (`POST /auth/cardano-wallet`; mainnet and duplicate addresses are refused).
- A network panel in the app shows Cardano, Midnight (wallet syncing, funding, contract binding, proof ready)
  and AI extraction status, from `GET /health/networks`.
- The API keeps one Midnight wallet per process, warmed at startup and checkpointed every minute to a private
  Docker volume. NIGHT registration for DUST fees is a separate, admin-approved action
  ([runbook](docs/MIDNIGHT-WALLET-RUNBOOK.md)).
- Recorded extraction benchmark: 100% field accuracy on 10 **fictional** team-made samples. This is a small local
  benchmark, not a guarantee of accuracy on real customer documents.
- Current checkout checks: web 40/40 and proof-verifier 42/42 passed on 14 Dec. Historical results for the API,
  Cardano registry, Aiken contract and extraction service are recorded in [`PROGRESS.md`](PROGRESS.md); they are not
  reported here as a fresh all-project test run.

**Not yet**
- The integrated app on real chains end to end: the code is wired, but the server needs funded test wallets and a live
  runtime verification.
- Non-custodial browser-wallet signing: the connected CIP-30 wallet is bound to the account, but chain transactions are
  still signed with server-held **test** wallets. This is not acceptable as a production signing model.
- Interviews with real suppliers, buyers and lenders.
- Payments happen off-platform (bank transfer); the app records them and checks the slip.

---

## Accounts and responsibilities

| Role | Access |
| --- | --- |
| **Supplier** | Registers an organization account. A manager must approve it before it can sign in and upload invoices. |
| **Buyer** | Registers an organization account. A manager must approve it before it can review invoices addressed to that organization. |
| **Lender** | Registers an organization account with payout details. A manager must approve it before it can view listings and quote. |
| **Manager** | Approves or rejects every supplier, buyer and lender account (one by one or all at once), restricts or restores them, and sees network totals. Cannot act on invoices. |
| **Admin** | Software owner. Everything a manager does, plus creating, restricting and restoring managers. |

Both management roles get a dashboard instead of a finance workspace, with tabs for Overview, Approvals, Accounts and
Invoices (read only); the admin also has Managers. Invoice approval stays with the buyer, because the buyer's approval
is what registers the invoice on Cardano; management never sees offers, fees or documents.

Each account signs in with its email and password. Organizations and invoices are created from account input; the
database is not populated with sample companies or invoices. The first admin is created with a one-time
`ADMIN_BOOTSTRAP_TOKEN`; see [API setup](apps/api/README.md).

---

## Tech stack

| Part                    | Tool                                  |
| ----------------------- | ------------------------------------- |
| Website                 | React + Vite + TypeScript             |
| Server (API)            | Express + TypeScript                  |
| Database                | PostgreSQL + Prisma                   |
| Reading invoices (AI)   | Python + FastAPI + Tesseract OCR, Gemini fallback |
| Cardano smart contract  | Aiken + Mesh (CIP-30 browser wallet)  |
| Midnight smart contract | Compact + Midnight.js                 |

### Versions

Everyone uses the same versions: the dev container and the Dockerfiles pin them. Exact versions of every
npm package are in `pnpm-lock.yaml`.

| Tool                                | Version                                       | Pinned in                                          |
| ----------------------------------- | --------------------------------------------- | -------------------------------------------------- |
| Node.js                             | 22.23.5                                       | `.devcontainer/Dockerfile`, `apps/*/Dockerfile`    |
| pnpm                                | 12.21.0                                       | `package.json` (`packageManager`)                  |
| TypeScript                          | 5.9.3 (API, shared), 7.0.2 (web)              | each `package.json`                                |
| React, Vite, Vitest                 | 19.3.1, 8.3.8, 5.1.1                          | `apps/web/package.json`                            |
| Express, Prisma                     | 5.3.0, 7.10.1                                 | `apps/api/package.json`                            |
| PostgreSQL                          | 16                                            | `docker-compose.yml`                               |
| Python                              | 3.12.16 (dev container), 3.12 (service image) | `.devcontainer/Dockerfile`, `services/extraction/Dockerfile` |
| FastAPI, pdfplumber, pytesseract    | 0.165.0, 0.11.11, 0.3.13                      | `services/extraction/requirements.txt`             |
| Tesseract OCR                       | Debian Bookworm package                       | `.devcontainer/Dockerfile`                         |
| Aiken                               | v1.1.24                                       | `.devcontainer/Dockerfile`                         |
| Compact compiler, Compact CLI       | 0.36.1, 0.5.1                                 | `.devcontainer/Dockerfile`                         |
| Midnight proof server               | 9.0.2                                         | `.env` (`PROOF_SERVER_VERSION`)                    |
| Caddy (serves the built web app)    | 2.10                                          | `apps/web/Dockerfile`                              |

## Folders

```
apps/web                  → the website (P5)
apps/api                  → the server and database (P2)
services/extraction       → AI that reads invoices (P1)
contracts/cardano         → Cardano contract (P3)
contracts/midnight        → Midnight contract (P4)
packages/proof-verifier   → Midnight proof library (P4)
packages/cardano-registry → Cardano registry library (P3)
packages/shared           → shared types, interfaces and fakes
fixtures                  → fake test invoices
docs                      → setup and design notes (interfaces.md: the agreed module interfaces)
research                  → interview notes (no real names)
```

## Team

| Person | Job                                                      |
| ------ | -------------------------------------------------------- |
| **P1** | All AI work (invoice and slip reading), integration lead |
| **P2** | Server, database, access rules, deployment               |
| **P3** | Cardano contract                                         |
| **P4** | Midnight contract and proofs                             |
| **P5** | Website, screens, user interviews, pitch and demo video  |

---

## How to run

Everything runs inside the dev container. The web app uses the authenticated API and needs the API and database running.

### What you need

- Docker Desktop
- VS Code with the **Dev Containers** extension

### First time only

1. Create your local settings file. It is never committed.

   ```bash
   cp .env.example .env
   ```

2. Set `BANK_DETAILS_ENCRYPTION_KEY` to a persistent 32-byte hex key (`openssl rand -hex 32`) and set an `ADMIN_BOOTSTRAP_TOKEN` in `.env`. Keep the encryption key backed up; changing it makes stored lender payout details unreadable.

3. Open the folder in VS Code and run **Dev Containers: Rebuild Container** (Ctrl+Shift+P).
   This starts PostgreSQL, the Midnight proof server and the extraction service,
   installs the packages and builds `packages/shared`. The first build takes a few minutes.

4. In the container terminal, generate the Prisma client and create the tables. (`src/generated/` is not committed, so without the first line the API
   does not build.)

   ```bash
   pnpm --filter api db:generate
   pnpm --filter api exec prisma migrate deploy
   ```

### Run it

**Run the application**

Terminal 1:

```bash
pnpm --filter api dev
```

Check http://localhost:4000/health. It should show `"database":"connected"` and `"chainMode":"fake"`.

To use a managed PostgreSQL database, set `CLOUD_DATABASE_URL` in the root
`.env` to the provider's connection string (including its required TLS options).
For Neon, use the pooled URL for `CLOUD_DATABASE_URL`; Prisma migrations use
the matching direct endpoint automatically. Set `CLOUD_DATABASE_DIRECT_URL`
only if the provider gives a different direct URL.
Recreate the dev container so Compose passes the new value, then run
`pnpm --filter api exec prisma migrate deploy` before starting the API.
`CLOUD_DATABASE_URL` takes precedence over the local database URL for the API
and Prisma migrations. Keep the connection string out of Git and verify
`http://localhost:4000/health` reports `"database":"connected"`.

Terminal 2:

```bash
pnpm --filter web dev
```

Every screen uses the authenticated API. `CHAIN_MODE=fake` is still the local default for the chain adapters; real
chain signing requires separate wallet onboarding. Set `ADMIN_BOOTSTRAP_TOKEN` in the API environment to create
the first owner account, then remove it after setup.
See `apps/api/README.md` for the routes and how the API behaves.

**The built app (Docker images)**

From the repository root, on your machine (not inside the dev container):

```bash
docker compose --profile app up --build
```

Open http://localhost:8080. This builds `apps/api/Dockerfile` and `apps/web/Dockerfile` and runs them next to
PostgreSQL, the proof server and the extraction service. The API applies database migrations when it starts. Stop
it with `docker compose --profile app stop api web` (never `down -v`: that deletes the database and the Midnight
wallet volume).

This profile defaults to **`CHAIN_MODE=real`** (Cardano Preprod and Midnight Preview). It needs the four
`CARDANO_*_MNEMONIC` values, `MIDNIGHT_WALLET_SEED` and `MIDNIGHT_CONTRACT_ADDRESS` (the current address is in
`.env.example`) in your private `.env`, all for funded **test** wallets. Without them, set `CHAIN_MODE=fake` in
`.env` to run on the in-memory chains. Sign-in keeps working if a chain fails to start; chain actions then
return 503 and `http://localhost:8080/api/health/networks` shows what is missing. Midnight wallet setup:
[`docs/MIDNIGHT-WALLET-RUNBOOK.md`](docs/MIDNIGHT-WALLET-RUNBOOK.md).

**Live-reload development in Docker**

The built app above serves compiled files, so source edits need a rebuild. For automatic reload, use the
source-mounted development profile instead:

```bash
docker compose --profile app stop api web
docker compose --profile dev up --build
```

Open http://localhost:5173. Vite reloads web edits, and the API watcher restarts on API edits. The first start
installs workspace dependencies, generates the Prisma client, and applies existing migrations. Stop the dev
app with `docker compose --profile dev stop dev-app`; dependency or Dockerfile changes need a rebuild.

### Tests and verification

```bash
pnpm --filter web test
pnpm --filter api test
```

Run the API tests inside the dev container. Most tests create a throwaway database next to the dev
database (from `DATABASE_URL`), run the whole workflow against it with the fake chains, and drop it again.
`pnpm --filter api typecheck` also checks the test files.

Run the package tests as follows:

```bash
pnpm --filter @invoice-veil/cardano-registry test
pnpm --filter @invoice-veil/proof-verifier test
```

The Cardano lifecycle harness is a separate live test. It requires funded Preprod wallets and must not be run with
real recovery phrases copied into source files or chat. See the package README for its required secret configuration.

The extraction tests need its Python packages once:

```bash
cd services/extraction
python -m venv .venv && . .venv/bin/activate
pip install -r requirements-dev.txt
pytest -q
```

### Ports

| Port | Service |
| ---- | ------- |
| 5173 | Website |
| 4000 | API |
| 5432 | PostgreSQL |
| 6300 | Midnight proof server |
| 8080 | The built app (only with `--profile app`) |
| 5173 | The live-reload web app (only with `--profile dev`) |
| 4000 | The live-reload API (only with `--profile dev`) |

The extraction service is reachable only from inside Docker, through the API.
If a page does not open, check the **Ports** tab in VS Code.

---

## Important limitations and safety notes

- **No real money.** Payments are off-platform transfers; configured blockchains are **test networks**.
- **Limit:** we protect only lenders that use our app. A lender outside the app is not recorded, so the buyer will not pay it.
- **Server-held wallets are demo-only.** Do not use participant recovery phrases in the API for production. Supplier,
  buyer and lender authorization must use participant-owned wallets and a complete multi-party signing flow.
- **AI status is limited.** Extraction-service health confirms service reachability and OCR availability; it does not
  prove that Gemini credentials work or that a real invoice was successfully extracted.
- **Live evidence can expire.** Testnet deployments, wallet balances, indexer state and service availability change over
  time. Re-run the checks before presenting the project as live.

---

## Key dates

| Date                | What                   |
| ------------------- | ---------------------- |
| 5 Dec, 11:59 PM     | GitHub access deadline |
| 10 Dec              | Demo ready             |
| **14 Dec, 12 noon** | **Final submission**   |
| 17 Dec              | Finale                 |

---

## More information

- [`docs/PROJECT.md`](docs/PROJECT.md): the project document (users, architecture, privacy, business model, evidence, limits)
- [`docs/interfaces.md`](docs/interfaces.md): the agreed module interfaces
- [`docs/MIDNIGHT-WALLET-RUNBOOK.md`](docs/MIDNIGHT-WALLET-RUNBOOK.md): running the Midnight wallet and approving NIGHT registration
- Module guides: [API](apps/api/README.md), [Cardano registry](packages/cardano-registry/README.md),
  [Cardano contract](contracts/cardano/README.md), [Midnight contract](contracts/midnight/README.md),
  [Midnight proof library](packages/proof-verifier/README.md), [extraction service](services/extraction/README.md)
- [`CONTRIBUTING.md`](CONTRIBUTING.md): notes for the team; [`PROGRESS.md`](PROGRESS.md): current state; [`TASKS.md`](TASKS.md): the plan

## License

Apache 2.0, see [`LICENSE`](LICENSE).
