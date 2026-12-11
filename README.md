# Invoice-Veil

Private invoice financing on Cardano and Midnight. Lenders compete for an invoice without seeing it, and only the chosen lender gets the documents.

> Our project for **UniHack 2026**.

## The idea in 3 lines

1. Lenders compete to give money for an invoice, **without seeing the invoice**.
2. When one lender wins, **no other lender can take the same invoice**.
3. The buyer pays **only the winning lender**.

---

## The problem

A small company (the **supplier**) sells boxes to a supermarket (the **buyer**).

The supermarket says: _"I will pay you LKR 120,000 in 45 days."_

But the supplier needs money **now** to pay workers and buy materials.

So the supplier goes to a **lender** (a bank or finance company). The lender:

- gives money **now** (for example LKR 90,000)
- gets paid back **later** by the supermarket
- keeps a small **fee** for this service

This is called **invoice financing**.

### Two big problems

**Problem 1: Privacy.**
To find the best price, the supplier must send the invoice to many lenders. Then everyone sees private business details: prices, items and customers.

**Problem 2: Cheating.**
A dishonest supplier can take the **same invoice** to two lenders and get money **twice**.
This is a real problem. In 2025, a big US company called **First Brands** went bankrupt. People claim that some of its invoices were financed more than once.

---

## Our solution

| Step | Who               | What happens                                                                              |
| ---- | ----------------- | ----------------------------------------------------------------------------------------- |
| 1    | Supplier          | Uploads the invoice. AI reads it.                                                         |
| 2    | Buyer             | Checks the invoice and says "yes, this is real".                                          |
| 3    | Supplier          | **Midnight** proves "this invoice is at least LKR 100,000". The real amount stays secret. |
| 4    | Lenders           | See the proof and send offers. They do **not** see the invoice.                           |
| 5    | Supplier          | Picks the best offer. **Only that lender** sees the full invoice.                         |
| 6    | Supplier + Lender | **Cardano** records "this invoice now belongs to Lender A".                               |
| 7    | Supplier          | If they try to give it to Lender B, **Cardano says NO**.                                  |
| 8    | Buyer             | Pays **only Lender A**, the lender Cardano shows.                                         |

---

## Why two blockchains?

### Midnight: the secret keeper 🔒

Midnight can **prove something is true without showing the details**.
This is called a **zero-knowledge proof**.

> It's like proving you are over 18 **without** showing your birthday.

**In our app:** Midnight proves _"this invoice is at least LKR 100,000"_.
The real amount (LKR 120,000) stays hidden.
Lenders trust this proof and send offers without seeing the invoice.

### Cardano: the public notice board 📋

Cardano keeps a **shared record that nobody can secretly change**.

**In our app:** Cardano keeps a list of invoices. Each invoice has a status:

| Status        | Meaning                                              |
| ------------- | ---------------------------------------------------- |
| **Available** | No lender has it yet.                                |
| **Pledged**   | One lender owns it now.                              |
| **Closed**    | It is paid and finished. It can never be used again. |
| **Cancelled** | It was stopped before any lender took it.            |

**The strict rule:** an invoice can become "Pledged" **only once**.
A second try fails, and the buyer looks at this board to know whom to pay.

### In one line

> **Midnight keeps the amount secret while lenders compete. Cardano makes sure only one lender wins, and the buyer pays that lender.**

---

## An example with numbers

All companies and numbers are **fake**, for the demo only.

- **Supplier:** Gampaha Packaging
- **Buyer:** Market Buyer
- **Lenders:** Lender A and Lender B

| Step                                    | Amount                          |
| --------------------------------------- | ------------------------------- |
| Invoice approved by the buyer           | LKR 120,000 (pay in 45 days)    |
| Midnight proves                         | "at least LKR 100,000"          |
| Lender A offers                         | 75% now, 2.5% fee               |
| Lender B offers                         | 70% now, 3.0% fee               |
| Supplier picks                          | **Lender A** (better deal)      |
| Lender A pays the supplier now          | LKR 90,000                      |
| Lender A's fee                          | LKR 3,000                       |
| Buyer pays Lender A after 45 days       | LKR 120,000                     |
| Lender A keeps                          | LKR 93,000 (90,000 + 3,000 fee) |
| Lender A sends the rest to the supplier | LKR 27,000                      |
| **The supplier gets in total**          | **LKR 117,000**                 |

With Lender B, the supplier would get only LKR 84,000 now and pay a LKR 3,600 fee.

---

## Who uses the app?

| User         | What they do                                                                   |
| ------------ | ------------------------------------------------------------------------------ |
| **Supplier** | Uploads the invoice, makes the proof, compares offers and picks one lender.    |
| **Buyer**    | Checks the invoice is real, approves it, and pays the recorded lender.         |
| **Lender**   | Checks the proof, sends an offer, and (if picked) reads the invoice and signs. |
| **Operator** | Sets up demo companies and helps when something breaks.                        |

---

## What the demo shows

1. AI reads a scanned invoice and finds a mistake: it says **150,000**, but the order says **120,000**. The buyer fixes it.
2. The buyer approves the invoice, and it is saved on **Cardano**.
3. **Midnight** proves "at least LKR 100,000" and hides the real amount.
4. Lender A and Lender B send offers without seeing the invoice.
5. The supplier picks Lender A. **Only Lender A** can open the documents.
6. Lender A and the supplier sign. Cardano records Lender A.
7. The buyer's payment screen shows **"Pay Lender A"**.
8. The supplier tries to use Lender B's offer too, and **Cardano rejects it**. ✅

---

## Tech stack

| Part                    | Tool                                  |
| ----------------------- | ------------------------------------- |
| Website                 | React + Vite + TypeScript             |
| Server (API)            | Express + TypeScript                  |
| Database                | PostgreSQL + Prisma                   |
| Reading invoices (AI)   | Python + FastAPI + Tesseract OCR      |
| Cardano smart contract  | Aiken + Mesh                          |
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

## Current status (read this first, if you are a teammate or a coding agent)

Updated 11 Dec 2026. The full state of every area is in `PROGRESS.md`; the plan is `TASKS.md`.
This section covers **P5 (frontend and research)** on branch `p5-frontend`.

**Done**
- All Must screens on `apps/web/src/lib/mock-api.ts`: upload and extraction review, buyer approval, proof panel, sealed quotes, offer comparison with net cash, document disclosure, pledge signing, payment instructions, slip upload, lender confirmation, balance, close.
- Rejected second financing shown as a red "Cardano rejected" panel (`ChainRejection`); demo button in mock mode only.
- With `VITE_INVOICE_API=http` every screen runs on the real API (`http-api.ts`, owned by P2).
- Wallet button connects a CIP-30 wallet through Mesh `BrowserWallet` (read only: address and tADA balance).
- Proof progress and chain entries come only from `InvoiceVeilApi` data. Mock USD minimum is 100,000 minor units (`MIN1K_USD_V1`).
- Component tests for supplier, lender and buyer workflows (`*.test.tsx` next to each feature, helper in `apps/web/src/test/dom.ts`). Web: 36 tests; lint and build pass.
- Fresh-clone run of this README (task closed; Docker timing waived): notes in `research/fresh-clone-notes.md`.

**Not done**
- **Interviews: task closed by the user with one simulated supplier interview; no real interview has been held.** Do not cite it as evidence or user research. Guide and template for real ones: `research/interview-guide.md`, `research/interviews/`.
- Wallet connect not tried with a real Eternl or Lace extension on preprod.
- Browser click-through of the sealed-offer, disclosure and rejection screens is still to do.
- Demo script for the 3-minute video, pitch deck and revenue slide.
- The pledge is signed by the lender only (`sign-pledge`); the supplier's selection stands in for their consent. Changing that touches a frozen interface and needs P1's OK.

**Known problems**
- `apps/web/package.json` (Mesh dependency) is not committed although the lockfile expects it, so `pnpm install --frozen-lockfile` fails on a fresh clone until it is.
- `docker-compose.yml` has an uncommitted change that maps Postgres to host port 5433; the Ports table below says 5432.
- The API does not build until `pnpm --filter api db:generate` has run (`src/generated/` is not committed).
- `vite.config.ts` uses `strictPort`, so a second `pnpm --filter web dev` fails with "Port 5173 is already in use". Stop the first one. `VITE_INVOICE_API` is read at start, so restart to switch between mock and API mode.

**Rules that matter when editing**
- Follow `CLAUDE.md`. Never change `docs/interfaces.md` or the types in `packages/shared/src` without the user's OK. The web app talks to the backend only through `InvoiceVeilApi` in `apps/web/src/lib/api.ts`.
- Money is integer minor units; rates are basis points. Fictional data only.
- Never commit, push or open PRs; leave changes uncommitted for the user.
- Component tests: use `withDom` and `fakeActions` from `apps/web/src/test/dom.ts`; Radix dialogs hang happy-dom, so mock `confirm-dialog` as the existing tests do.

---

## How to run

Everything runs inside the dev container. The web app also works on its own with mock data.

### What you need

- Docker Desktop
- VS Code with the **Dev Containers** extension

### First time only

1. Create your local settings file. It is never committed.

   ```bash
   cp .env.example .env
   ```

2. Open the folder in VS Code and run **Dev Containers: Rebuild Container** (Ctrl+Shift+P).
   This starts PostgreSQL, the Midnight proof server and the extraction service,
   installs the packages and builds `packages/shared`. The first build takes a few minutes.

3. In the container terminal, generate the Prisma client, create the tables and add the demo data.
   All of it is safe to run again. (`src/generated/` is not committed, so without the first line the API
   does not build.)

   ```bash
   pnpm --filter api db:generate
   pnpm --filter api exec prisma migrate deploy
   pnpm --filter api db:seed
   ```

### Run it

**Web app only, with mock data (the full demo)**

```bash
pnpm --filter web dev
```

Open http://localhost:5173 and use the role switcher to act as Supplier, Buyer, Lender A or Lender B.

**Web app with the real API**

Terminal 1:

```bash
pnpm --filter api dev
```

Check http://localhost:4000/health. It should show `"database":"connected"` and `"chainMode":"fake"`.

Terminal 2:

```bash
VITE_INVOICE_API=http pnpm --filter web dev
```

Every screen now uses the API: PostgreSQL, the extraction service, and the chains. `CHAIN_MODE=fake` (the default)
runs the whole flow on in-memory stand-ins; the API rebuilds them from the database when it restarts. Set
`CHAIN_MODE=real` and the testnet credentials in `.env` to use the Cardano Preprod registry and Midnight prover.
After `db:seed`, restart the API.
See `apps/api/README.md` for the routes and how the API behaves.

**Read an invoice with the AI**

With the API running:

```bash
curl -F file=@services/extraction/samples/invoice_0042.pdf "localhost:4000/extract/invoice?role=supplier"
```

It returns the fields it found, each with a confidence level. The sample invoice says LKR 150,000 on purpose:
the purchase order says LKR 120,000, and the buyer catches the mistake.

**The built app (Docker images)**

From the repository root, on your machine (not inside the dev container):

```bash
docker compose --profile app up --build
```

Open http://localhost:8080. This builds `apps/api/Dockerfile` and `apps/web/Dockerfile` and runs them next to
PostgreSQL and the extraction service. The API applies the database migrations when it starts; seed the demo data
from the dev container as above. Stop it with `docker compose --profile app stop api web`.

### Tests

```bash
pnpm --filter web test
pnpm --filter api test
```

Run the API tests inside the dev container: most of them create a throwaway database next to the dev
database (from `DATABASE_URL`), run the whole workflow against it with the fake chains, and drop it again.
`pnpm --filter api typecheck` also checks the test files.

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

The extraction service is reachable only from inside Docker, through the API.
If a page does not open, check the **Ports** tab in VS Code.

---

## Important notes

- **Everything is fake.** All companies, invoices and money are for the demo only.
- **No real money.** Payments are simulated. The blockchains are **test networks**.
- **Limit:** we protect only lenders that use our app. A lender outside the app is not recorded, so the buyer will not pay it.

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

- `TASKS.md`: day-by-day task list
- `Private_Invoice_Financing_Project_and_Five_Person_Plan_Rev2.pdf`: the full plan

## License

Apache 2.0
