# Invoice-Veil: project document

UniHack 2026 · Theme: Blockchain for Real-World Adoption · Category: Digital Finance & Real-World Assets
(with Privacy & Trusted Applications) · Built on **Cardano and Midnight** · Licence: Apache 2.0

All companies, people and invoices in this document and in the repository are fictional
(Gampaha Packaging, Market Buyer, Lender A, Lender B). Both blockchains are test networks; no real money moves.

## Contents

1. [Summary](#1-summary)
2. [The problem and who it is for](#2-the-problem-and-who-it-is-for)
3. [How it works: one invoice from upload to close](#3-how-it-works-one-invoice-from-upload-to-close)
4. [Architecture](#4-architecture)
5. [Why Cardano](#5-why-cardano)
6. [Why Midnight](#6-why-midnight)
7. [Privacy model: who sees what](#7-privacy-model-who-sees-what)
8. [AI document reading](#8-ai-document-reading)
9. [Business model and sustainability](#9-business-model-and-sustainability)
10. [Path to adoption](#10-path-to-adoption)
11. [Security](#11-security)
12. [What works today, with evidence](#12-what-works-today-with-evidence)
13. [Limits and roadmap](#13-limits-and-roadmap)
14. [Team](#14-team)

---

## 1. Summary

Invoice-Veil lets a small business get its unpaid invoices financed by competing lenders **without showing
the invoice to every lender**, and makes sure **the same invoice cannot be financed twice**.

- **Midnight** produces a zero-knowledge proof that an approved invoice is worth at least a threshold
  (for example "at least LKR 5,000"). Lenders quote against the proof; the real amount, items and
  prices stay hidden.
- **Cardano** holds a public registry with one entry per invoice. The registry's smart contract allows an
  invoice to be pledged to a lender **only once**, and the buyer reads from it whom to pay.
- An **AI extraction service** reads invoices and bank slips so that nobody types amounts by hand, and flags
  mismatches against the purchase order and delivery receipt.

Only the lender the supplier picks receives the documents. The buyer never sees offers or fees, and no
lender sees another lender's offer.

## 2. The problem and who it is for

### The situation

Gampaha Packaging (a supplier) delivers boxes to Market Buyer (a supermarket chain). Market Buyer will pay
LKR 120,000 in 45 days. Gampaha Packaging needs cash now for wages and materials, so it asks a lender to
advance, say, LKR 90,000 today. The lender is repaid by Market Buyer on the due date and keeps a fee. This
is invoice financing (also called factoring or receivables finance).

### What goes wrong today

| Problem | Who it hurts | Why it happens |
|---|---|---|
| **Privacy.** To compare prices, the supplier sends the invoice to many lenders. Every one of them now knows its customers, prices and volumes. | Supplier, buyer | There is no way to let lenders price an invoice without seeing it. |
| **Double financing.** A dishonest supplier pledges the same invoice to two lenders and takes the money twice. | Lenders | Each lender keeps its own records; none can see the others'. Collapses such as First Brands in 2025 were reported to involve receivables financed more than once. |
| **Paying the wrong party.** The buyer is told to pay a lender instead of the supplier and has to trust that instruction. | Buyer, lender | Payment instructions travel by email and can be changed or faked. |
| **Slow checks.** Lenders re-check every invoice by hand against the purchase order and receipt. | Lender, supplier | Documents arrive as PDFs and scans. |

### Who it is for

| User | What they get | Why they would use it |
|---|---|---|
| **Suppliers**: small and medium manufacturers, exporters and distributors (in Sri Lanka first) that sell on 30–90 day terms | Cash before the due date, with several lenders competing, without exposing their customer list and prices | Faster and cheaper working capital than an overdraft, without giving up privacy |
| **Lenders**: banks, finance companies and fintechs that offer receivables finance | Buyer-confirmed invoices with a proven minimum value and a public guarantee that nobody else holds the invoice | Lower fraud and due-diligence cost per deal; a stream of pre-checked deals |
| **Buyers**: larger companies that receive invoices from many suppliers | One screen to confirm an invoice and a payment instruction whose payee is read from a public record | A healthier supplier base, and no risk of paying the wrong lender |

These user groups and their motivations are **our assumptions**. We prepared an interview guide
([`research/interview-guide.md`](../research/interview-guide.md)) but have not yet held interviews with real
suppliers, buyers or lenders, so we make no claims of user research.

## 3. How it works: one invoice from upload to close

The demo story uses one LKR 120,000 invoice from Gampaha Packaging to Market Buyer, and two lenders.

| # | Who | What happens | Chain |
|---|---|---|---|
| 1 | Supplier | Uploads the invoice PDF or photo. The AI service reads the fields; the supplier corrects anything flagged as unsure. | – |
| 2 | Buyer | Checks the invoice against its purchase order and delivery receipt (the AI flags any difference) and approves it. Approval registers the invoice. | **Cardano**: entry created as `Available` |
| 3 | Supplier | Generates a zero-knowledge proof that the invoice is at least LKR 5,000. | **Midnight**: commitment recorded as proven |
| 4 | Lenders A and B | See the proof and the `Available` entry, but not the invoice. Each sends a sealed quote: advance %, fee % and recourse share, in basis points. | – |
| 5 | Supplier | Compares offers by net cash and picks one. Only that lender gets the documents and the data needed to check them against the on-chain commitment. | – |
| 6 | Supplier + selected lender | Both sign the pledge. | **Cardano**: entry becomes `Pledged` to that lender |
| 7 | Anyone | The same invoice is uploaded again and offered to the other lender. The registry contract refuses the second pledge; the app shows "Cardano rejected". | **Cardano**: transaction refused by the validator |
| 8 | Selected lender | Sends the advance (off-platform bank transfer) and records it. | – |
| 9 | Buyer | Gets a payment instruction whose payee is **read from Cardano**, pays on the due date and uploads the bank slip. The AI matches the slip against the instruction. | – |
| 10 | Selected lender | Confirms the money arrived and sends the supplier the balance. | **Cardano**: entry becomes `Closed` (final) |

If the buyer does not pay, the lender can mark the invoice `Defaulted` on Cardano and the recourse share
agreed in the quote applies. An invoice that was approved but never pledged can be `Cancelled` by buyer
and supplier together.

## 4. Architecture

```mermaid
flowchart LR
  subgraph Browser
    W[Web app<br/>React + Vite<br/>supplier · buyer · lender · manager · admin]
  end
  subgraph Server
    A[API<br/>Express + TypeScript]
    DB[(PostgreSQL<br/>Prisma)]
    X[Extraction service<br/>Python · FastAPI · Tesseract]
    R[cardano-registry<br/>Mesh]
    P[proof-verifier<br/>Midnight.js]
    PS[Midnight proof server]
  end
  subgraph Chains
    C[(Cardano Preprod<br/>Aiken registry validator)]
    M[(Midnight Preview<br/>Compact minimum-value contract)]
  end
  W -- HTTPS, session cookie --> A
  A --> DB
  A --> X
  A --> R --> C
  A --> P --> PS
  P --> M
```

The API is the only component that talks to the chains and to the extraction service. Every module is
behind a typed interface frozen on 28 Nov ([`docs/interfaces.md`](interfaces.md),
[`packages/shared/src`](../packages/shared/src)), with in-memory fakes (`FakeRegistry`, `FakeProver`) that
pass the same acceptance scenario as the real libraries. `CHAIN_MODE=fake` runs the whole app without chains;
`CHAIN_MODE=real` switches to the Cardano and Midnight libraries (the default for the built Compose app). If a
chain fails to start, sign-in still works, chain actions return 503 and `GET /health/networks` reports which
network, wallet or contract is not ready; the web app shows the same status in its network panel.

| Module | Folder | Stack |
|---|---|---|
| Web app (all roles) | [`apps/web`](../apps/web) | React 19, Vite, TanStack Router + Query, Tailwind, Mesh (CIP-30 wallet) |
| API and database | [`apps/api`](../apps/api) | Express 5, TypeScript, Prisma 7, PostgreSQL 16 |
| Shared types, interfaces and fakes | [`packages/shared`](../packages/shared) | TypeScript |
| Cardano validator | [`contracts/cardano`](../contracts/cardano) | Aiken, Plutus V3 |
| Cardano off-chain library | [`packages/cardano-registry`](../packages/cardano-registry) | Mesh 1.9.1, Demeter / Blockfrost, Ogmios |
| Midnight contract | [`contracts/midnight`](../contracts/midnight) | Compact 0.36.1 |
| Midnight proof library | [`packages/proof-verifier`](../packages/proof-verifier) | Midnight.js 5.0.1, local proof server |
| Invoice and slip reading | [`services/extraction`](../services/extraction) | Python 3.12, FastAPI, pdfplumber, Tesseract |

Everything runs in Docker Compose (PostgreSQL, proof server, extraction, API, web behind Caddy), and a dev
container pins every tool version. The API's Midnight wallet state lives in its own Docker volume (see section 6).

## 5. Why Cardano

The double-financing problem exists because each lender keeps a private ledger. A database run by one lender,
or by us, would need everyone to trust its operator. A public chain gives every lender and the buyer the same
record, which no single party can quietly rewrite.

**The registry.** Each approved invoice is one UTxO at the registry script, holding a registry token named
after the invoice key, with this datum:

```
RegistryDatum { invoiceKey, commitment, supplier, buyer, lender?, state, version }
state = Available | Pledged | Defaulted | Closed | Cancelled
```

| Transition | From | To | Must be signed by |
|---|---|---|---|
| register (mints the token) | – | Available | buyer |
| amend | Available | Available, version + 1 | buyer + supplier |
| pledge | Available | Pledged, lender recorded | supplier + lender |
| mark defaulted | Pledged | Defaulted | lender |
| close | Pledged, Defaulted | Closed | lender |
| cancel | Available | Cancelled | buyer + supplier |

The Aiken validator enforces every rule, not the off-chain code. A second pledge of a `Pledged` entry is
refused by the script itself, which is what the demo shows. `Closed` and `Cancelled` are final.

What goes on chain is deliberately small: a hash-based invoice key, a commitment (a hash of the invoice
fields plus a secret salt), key hashes of the parties and the state. No amount, item or price is public.

The buyer's payment instruction takes the payee from the registry entry, so a forged email cannot redirect
the payment.

Registry on Cardano Preprod (reviewed Aiken Plutus V3 blueprint):

```text
policy ID       a0e5aa37dedff28124083196c03f060731bffab473ba1827febad78c
script address  addr_test1wzswt23hmm0l9qfypqcedsplqcrnr0l6k3em5xp8l6ad0rq9a726a
```

Details, commands and the authorisation matrix: [`packages/cardano-registry/README.md`](../packages/cardano-registry/README.md),
[`contracts/cardano/README.md`](../contracts/cardano/README.md), [`contracts/cardano/SECURITY.md`](../contracts/cardano/SECURITY.md).

## 6. Why Midnight

Lenders need to know an invoice is big enough to be worth quoting on. Today the only way to show that is to
send the invoice. Midnight lets the supplier prove the fact without the document.

**The commitment.** At buyer approval the API computes

```
commitment = persistentHash(version, invoiceKey, amountMinor, currency, dueDateDays, documentHash, salt)
```

using the Compact contract's own hash, so it matches the circuit byte for byte. The same commitment is stored
in the Cardano registry entry.

**The circuit.** `proveMinimum(commitment, thresholdCode)` takes the invoice fields as private witnesses and
checks, in order:

1. the fields hash to the commitment, otherwise `commitment-mismatch`;
2. the currency matches the threshold, otherwise `wrong-currency`;
3. the amount is at least the minimum, otherwise `below-threshold`;

then records the commitment as proven in the contract's public ledger.

| Threshold | Currency | Minimum |
|---|---|---|
| `MIN5K_LKR_V1` | LKR | 5,000.00 |
| `MIN1K_USD_V1` | USD | 1,000.00 |

LKR invoices can be submitted and approved from LKR 5,000.00 through LKR 100,000,000.00.

**What a lender learns:** that a buyer-approved invoice with this commitment is worth at least the threshold,
and (from Cardano) that it is `Available`. **What stays hidden:** the amount, items, prices, due date and the
document itself. After selection, the chosen lender receives the fields and the salt and runs an opening
check: it recomputes the commitment and compares it with the on-chain value, so it knows the documents it
received are the ones that were proven.

**Running the Midnight wallet.** The API starts one Midnight wallet when the process starts, so the first proof
does not wait for a cold sync. Its shielded, unshielded and DUST state is checkpointed every minute to a private
volume (directory mode 0700, files 0600; the seed is never written there). Readiness is reported in steps:
syncing, funding, contract binding and proof ready. Proof fees are paid in DUST, which comes from registered
NIGHT; the API never registers NIGHT on its own. An admin asks for a read-only registration plan with the estimated
fee and approves it separately, and an interrupted registration blocks any retry until a person checks it.
Steps: [`docs/MIDNIGHT-WALLET-RUNBOOK.md`](MIDNIGHT-WALLET-RUNBOOK.md).

Why both chains: Midnight keeps the deal data private while lenders compete; Cardano gives the public,
one-pledge-only record that the buyer and all lenders can rely on. Neither chain alone covers both needs.

Details: [`contracts/midnight/README.md`](../contracts/midnight/README.md),
[`packages/proof-verifier/README.md`](../packages/proof-verifier/README.md).

## 7. Privacy model: who sees what

| | Invoice document and fields | Proof and registry state | Offers and fees | Payout details |
|---|---|---|---|---|
| **Supplier** | own invoices | yes | all offers on own invoices | no |
| **Buyer** | invoices addressed to it | yes | **no** | the recorded payee in the payment instruction |
| **Lender (not selected)** | **no** | yes | **only its own offer** | own |
| **Selected lender** | yes, after selection | yes | its own offer | own |
| **Manager / admin** | **no** (read-only status list) | status only | **no** | **no** |
| **Public (chain observers)** | **no** | invoice key, commitment, key hashes, state | **no** | **no** |

These rules are enforced in the API's per-role views and covered by tests (`apps/api/src/visibility.test.ts`, `views.test.ts`, `cross-supplier.test.ts`).
Lender payout details are encrypted at rest (AES-256-GCM).

One honest caveat: the platform's API sees invoice amounts. Zero knowledge hides them from lenders and from
the public, not from the operator.

## 8. AI document reading

The extraction service ([`services/extraction`](../services/extraction)) is called only by the API.

- **Invoices:** reads digital PDFs from their text layer; scans and photos are upscaled, straightened and read
  with Tesseract OCR. Every field gets a confidence (`high`, `medium`, `low`, `missing`) and anything below
  `high` is shown to the user for review. An optional language-model fallback handles unfamiliar layouts.
- **Checks for the buyer:** line arithmetic, totals, due date against terms, and matching against the
  purchase order and delivery receipt (for example an invoice for LKR 150,000 against a receipt worth
  LKR 120,000 is flagged with the difference).
- **Bank slips:** amount, currency, date, destination account and payment reference, compared with the
  payment instruction.

Accuracy: 100% field accuracy on **10 fictional, team-made samples** (`services/extraction/metrics.json`).
That number says the pipeline works on our samples; it says nothing yet about real-world invoices. A human
always confirms the extracted values, and a slip match is evidence only: an invoice is paid when the lender
confirms the money arrived.

## 9. Business model and sustainability

**Who pays.** The lender, because the lender gains the most: fewer double-financing losses, cheaper checks
and a flow of buyer-confirmed deals.

| Revenue line | How it works | Status |
|---|---|---|
| **Platform fee** | 0.5% of the advance, charged to the lender when a deal is funded. On the demo invoice (LKR 90,000 advance) that is LKR 450. | Shown in the lender's quote screen (`platformFeeBps = 50` in [`apps/web/src/lib/offers.ts`](../apps/web/src/lib/offers.ts)); not collected in the prototype |
| **Lender subscription** (optional) | Monthly fee for lenders who want more deal flow, buyer track records and reporting. | Idea, not built |

Suppliers and buyers use it for free: suppliers bring the deals, and buyers' approval is what makes an invoice
financeable, so neither should face a barrier.

**Running costs.** Per invoice: one Cardano registration, one pledge and one close transaction (each a fraction
of an ADA in fees plus the minimum ADA held in the registry output, returned on close), one Midnight proof
(paid in DUST, generated from held NIGHT), and OCR compute. A single 0.5% fee on a mid-size SME invoice covers
these with room to spare.

**Why this pays off for a lender.** A lender already spends staff time per deal checking documents and
calling the buyer, and carries the risk of a duplicate pledge. If the platform removes even part of that, a
0.5% fee is cheaper than the work it replaces. This is **an assumption we have not yet tested with lenders**;
the interview guide includes the exact pricing questions (subscription vs 0.5% vs per invoice).

## 10. Path to adoption

1. **One lender, a few suppliers.** Start with a single finance company and three to five of its existing
   supplier clients. The lender gets the double-financing guarantee immediately, even before other lenders join.
2. **Buyer approval as the hook.** Each buyer that approves one invoice becomes a confirmed buyer for all its
   suppliers on the platform. Large buyers already confirm invoices for lenders by email and phone; one screen
   replaces that.
3. **Second lender.** With two lenders the sealed, competing quotes start to matter, and the privacy benefit
   becomes the reason suppliers bring more invoices.
4. **Exporters and USD.** The circuit already has a USD threshold (`MIN1K_USD_V1`, proven live on the first
   Preview contract), so export invoices in USD work the same way.

What has to be true, and how we would check it: suppliers will let a buyer approve invoices in a web app;
lenders will quote against a minimum-value proof without seeing the invoice; buyers will pay the payee shown by
the registry. Each maps to questions in [`research/interview-guide.md`](../research/interview-guide.md).
Regulation (KYC, the legal standing of an on-chain pledge record next to a written assignment) needs advice
before any real use.

## 11. Security

- **Smart contract:** the validator enforces every state change and signer; Aiken tests cover unauthorised
  updates and a second pledge; off-chain tests and a live Preprod run cover competing pledges (only one can win). Matrix in
  [`contracts/cardano/SECURITY.md`](../contracts/cardano/SECURITY.md).
- **Registry trust:** anyone can mint an entry for any invoice key, so the API trusts only entries that name the
  platform's own supplier and buyer keys; foreign entries cannot block a payment or pose as the real one.
- **Application:** email/password with hashed passwords and HTTP-only sessions that expire after one hour; every
  organisation account is approved by a manager; finance routes are scoped to the signed-in organisation;
  rate-limited sign-in.
- **Wallets:** a connected CIP-30 wallet is bound to one account; the API derives the key hash from the address
  itself and refuses mainnet, invalid and already-bound addresses. The Midnight wallet checkpoint is private to
  the API container, and spending NIGHT on registration needs an admin's explicit approval of a five-minute plan.
- **Audit:** a full security review on 12 Dec found 22 issues (one high: a credential in `.env.example`);
  all confirmed findings were fixed on 12–13 Dec, including cross-supplier data leaks, extraction-service
  memory limits and indexer rollback handling.
- **Secrets:** no seed phrases, private keys or API keys are in the current files; only `.env.example` is committed,
  and wallets exist only on test networks.

## 12. What works today, with evidence

**Live on test networks**

| What | Where | Evidence |
|---|---|---|
| Current minimum-value contract (`MIN5K_LKR_V1`, LKR 5,000) deployed 14 Dec | Midnight Preview | contract `8eed170f839f854c183b3bed9764d6fb40ab9359e49de80b3a71aca14ee6f198`, deploy tx `008af6bc43e738be9597900323b82b53967679a771d58e3366863e5168be611fd7` |
| LKR 120,000 proven against `MIN5K_LKR_V1`, then verified by the running API through the live indexer | Midnight Preview | tx `0057889fba70604e13feb5d41969f8160dc031920d69f6e0760935ed1570d7561d` |
| Historical: first contract with the old LKR 100,000 threshold; LKR 120,000 proven (local proof 5 s, on chain 24 s), USD 2,500 proven against `MIN1K_USD_V1`, altered amount, under-minimum and wrong currency refused | Midnight Preview | contract `45931a69ea1e9c0551cf287aaec6abf77a0c713ceaf914b78b8283ea6ec27c79`, txs `001165f7…daba2b85e` and `001e3a17…7f919c7ea`, [`contracts/midnight/deployments/`](../contracts/midnight/deployments). Not compatible with the current circuit. |
| Registry lifecycle: register, amend, pledge, default, close, cancel; competing pledges (one wins, the other is refused); unrelated lender cannot default or close | Cardano Preprod | Run by the Cardano developer with the lifecycle harness in [`packages/cardano-registry`](../packages/cardano-registry); run manifests are kept locally, not committed |

**Working locally**

- The full web workflow for supplier, buyer, lender, manager and admin, on the authenticated API with
  `CHAIN_MODE=fake` (in-memory chains that follow the same interfaces and refusals as the real ones).
- End-to-end run on 14 Dec in the built app: one LKR invoice went from upload, Gemini extraction, buyer approval,
  minimum-value proof, two sealed quotes, selection, pledge, advance, payment instruction (with the selected
  lender's decrypted payout details), slip match and lender confirmation to **Closed**. The amounts paid matched
  the offer maths, and the privacy rules in section 7 held (the other lender got 404 on the winning offer and documents).
- CIP-30 wallet connection (Eternl, Lace): Preprod address and tADA balance shown, address bound to the account.
- Tests: API 78/78 and web 38/38 (14 Dec); Cardano library 109/109, Aiken 67/67 checks, extraction 33/33 (13 Dec).
- `docker compose --profile app up --build` runs the built app on http://localhost:8080.

**Not done yet**

- The integrated app running end to end with `CHAIN_MODE=real`: the code is wired, but it needs funded server
  wallets for Cardano Preprod and Midnight, which this workspace does not have.
- Signing with the connected browser wallet: the API has the data model for it (`CardanoSigningIntent`), but
  transactions are still signed with server-held test wallets.
- A NIGHT registration through the new admin approval flow (planned, not yet submitted).
- Interviews with real suppliers, buyers and lenders.
- Cloud deployment with HTTPS.

## 13. Limits and roadmap

| Limit today | Next step |
|---|---|
| Payments are ordinary bank transfers outside the app; the app records them and checks slips. | Stablecoin or bank-API settlement as an option. |
| Transactions are signed with server-held **test** wallets. | Browser wallet signing: the CIP-30 wallet already connects and is bound to the account; the next step is sending unsigned transactions to it for each party's signature. |
| One API instance per Midnight wallet: the wallet session and checkpoints are not shared between processes. | A separate wallet service, or a lock between instances, before scaling the API. |
| The registry key is (buyer, invoice number). A supplier who registers a colliding number first can block another supplier's approval (no data leaks). | Add the supplier to the key (interface change). |
| The chain enforces one pledge per entry; preventing two entries for the same real invoice relies on the buyer approving once. | Buyer-side duplicate checks across suppliers; shared registry between platforms. |
| The platform operator sees invoice amounts. | Client-side proving so the amount never reaches the server. |
| Late-payment penalties and lender balance deadlines are not enforced by the app. | Add them to the workflow, then to the contract. |
| Extraction accuracy is measured only on fictional samples. | Test on harder samples and, with permission, anonymised real layouts. |

## 14. Team

| Role | Area |
|---|---|
| **P1** | AI (invoice and slip reading), integration lead |
| **P2** | API, database, access rules, deployment |
| **P3** | Cardano validator and registry library |
| **P4** | Midnight contract and proof library |
| **P5** | Web app, research, pitch and demo video |

Licensed under the Apache License 2.0 ([`LICENSE`](../LICENSE)).
