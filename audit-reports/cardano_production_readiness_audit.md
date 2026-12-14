# Invoice-Veil Cardano production readiness audit

Date: 14 December 2026. Checkout: `main` at `ca62c4fcc293356d5b5e17032b13b82de95db470`. Scope: read-only code and artifact review, safe local checks, one unsuccessful read-only provider probe. No new transaction was signed or submitted. **This report distinguishes source inspection from executed tests and independent chain evidence.**

## A. Executive summary and decisions

| Question | Decision | Basis |
|---|---|---|
| Is the implementation real or simulated? | PARTIAL | A real Plutus V3 contract and Cardano SDK exist. `CHAIN_MODE=real` wires them; `fake` uses in-memory stand-ins. The web's own mock API is test/demo code. [chain.ts:23-83](../apps/api/src/chain.ts), [fakes.ts:57](../packages/shared/src/fakes.ts) |
| Is P3 standalone complete? | NOT VERIFIED | Six builders, provider, witness checking, indexer-facing queries exist; this host could not execute the SDK test suite or independently verify live transactions. [registry.ts:235-268](../packages/cardano-registry/src/registry.ts) |
| Is the real SDK present and connected to the backend? | PASS (static wiring) | API imports `createCardanoRegistryFromEnv` and uses it for approval and pledge. [chain.ts:50-78](../apps/api/src/chain.ts), [workflow.ts:466-468](../apps/api/src/workflow.ts), [workflow.ts:589-590](../apps/api/src/workflow.ts) |
| Does the frontend trigger real operations? | PARTIAL | HTTP action route can reach the real SDK, but the browser does not collect Cardano signatures. The displayed Sign pledge action invokes backend signing. [lender-workflow.tsx:55-61](../apps/web/src/features/lender/lender-workflow.tsx), [workflow.ts:176-185](../apps/api/src/workflow.ts) |
| Does `CHAIN_MODE=real` work correctly? | NOT VERIFIED | It selects the real provider and demo signers but was not started against live services. Missing initialization creates a 503 chain proxy while account routes stay up. [index.ts:12-20](../apps/api/src/index.ts), [chain.ts:86-96](../apps/api/src/chain.ts) |
| Is Pledge correctly implemented? | PARTIAL | Builder, supplier+lender signer list, selected-lender authorization and confirmation gate exist. It relies on server demo signers; no complete integrated live run was verified. [registry.ts:215](../packages/cardano-registry/src/registry.ts), [workflow.ts:579-605](../apps/api/src/workflow.ts) |
| Preprod deployment ready? | NOT READY | Real service startup, end-to-end confirmation, database reconciliation and wallet ownership have not been verified in this checkout. |
| Commercial Mainnet ready? | NOT READY | Code explicitly rejects any network other than Preprod, and participant authorization is custodial demo signing. [provider.ts:724-729](../packages/cardano-registry/src/provider.ts), [chain.ts:42-82](../apps/api/src/chain.ts) |

**Final acceptance:** P3 standalone **NOT VERIFIED**; integrated real Preprod workflow **NOT READY**; commercial Mainnet **NOT READY**. These are independent decisions. Historical claims of 103 SDK tests, 67 Aiken checks and 14 confirmed transactions were not independently re-established here.

## B. Repository, component inventory and implementation matrix

Initial Git status was clean (`## main...origin/main`), with no staged or unstaged paths. Local HEAD and locally stored `origin/main` both resolve to `ca62c4f`; remote server HEAD was not fetched, so current remote parity is **not verified**. Recent integration commits include `ca62c4f`, `e5a9a35`, `41b92bd` and `629520d` (`git log -5 -- packages/cardano-registry apps/api/src/chain.ts apps/api/src/workflow.ts`). The prior P3 code is present. No removal or bypass of its real package was found in the active API path. The older Blockfrost-only public factory remains alongside the environment factory that supports Demeter. [index.ts:15-45](../packages/cardano-registry/src/index.ts)

| Component / requirement | Implementation / verification | Mode | Owner | Evidence and required work |
|---|---|---|---|---|
| Aiken registry validator, all six transitions | Implemented / static review; compilation blocked | Real | P3 | [registry.ak:48-134](../contracts/cardano/validators/registry.ak), [registry.ak:111-198](../contracts/cardano/lib/invoice_veil/registry.ak); run installed Aiken checks and independent review. |
| Blueprint and serialization | Hashes match historical values / checksum verified | Real | P3 | [plutus.json](../contracts/cardano/plutus.json), [encoding.ts](../packages/cardano-registry/src/encoding.ts); compiler reproduction remains open. |
| Transaction construction, fee, collateral and final evaluation | Implemented / code and type check only | Real | P3 | [registry.ts:69-201](../packages/cardano-registry/src/registry.ts); run builder and ledger tests in functioning runtime. |
| Witness assembly and immutable body | Implemented / code only | Real | P3 | [signing.ts:10-116](../packages/cardano-registry/src/signing.ts); externally sourced witness integration remains open. |
| Demeter query and submit, Ogmios evaluation | Implemented / offline source review; live probe failed at transport | Real | P3 | [provider.ts:204-453](../packages/cardano-registry/src/provider.ts), [provider.ts:724-768](../packages/cardano-registry/src/provider.ts); verify auth/network/latency under controlled conditions. |
| Cardano confirmation and event history | Implemented / offline source review | Real | P3 | [confirmations.ts](../packages/cardano-registry/src/confirmations.ts), [events.ts](../packages/cardano-registry/src/events.ts); live read-only verification needed. |
| API chain initialization | Implemented / static only | Both | Shared integration | [chain.ts:23-96](../apps/api/src/chain.ts), [index.ts:12-44](../apps/api/src/index.ts); test real startup and fault injection. |
| API approval, pledge, close, cancel | Connected / static only | Both | P2 | [workflow.ts:432-495](../apps/api/src/workflow.ts), [workflow.ts:579-601](../apps/api/src/workflow.ts), [workflow.ts:754-777](../apps/api/src/workflow.ts), [workflow.ts:844-900](../apps/api/src/workflow.ts); complete integrated tests. |
| API amend and default | No normal user action found / static search | Missing | P2 with P3 | SDK methods exist; backend uses `markDefaulted` only during fake-chain restoration. [startup.ts:71-79](../apps/api/src/startup.ts) |
| Indexer and rollback handling | Implemented / static only | Both | P2 | [indexer.ts:45-149](../apps/api/src/indexer.ts); verify deep rollback and bounded scanning. |
| Database identity and event persistence | Implemented but no unique `invoiceKey` / static | Both | P2 | [schema.prisma:154-205](../apps/api/prisma/schema.prisma), [schema.prisma:394-417](../apps/api/prisma/schema.prisma); document one-to-many reupload invariant and concurrency tests. |
| Midnight proof gate | Connected / not live verified | Both | P4, P2 | [workflow.ts:497-533](../apps/api/src/workflow.ts), [proof-verifier/src](../packages/proof-verifier/src); prove/confirm/reconcile in test environment. |
| Browser wallet connection and address binding | Implemented / static only | Browser | P5, P2 | [wallet.ts:67-92](../apps/web/src/lib/wallet.ts), [auth.ts:28-44](../apps/api/src/auth.ts); add ownership proof and signing flow. |
| Browser action to backend | Implemented / web build passed | Real if API real | P5, P2 | [http-api.ts:57-142](../apps/web/src/lib/http-api.ts), [app.ts:303-320](../apps/api/src/app.ts). |
| Network status | Implemented / not runtime verified | Both | P2, P5 | [app.ts:118-158](../apps/api/src/app.ts), [app-shell.tsx:37-63](../apps/web/src/app/app-shell.tsx); provider probe is evidence of reachability, not invoice confirmation. |
| Docker deployment | Compose parses / runtime not started | Both | P1, shared | [docker-compose.yml:56-91](../docker-compose.yml), [docker-compose.yml:148](../docker-compose.yml); start isolated Preprod stack after readiness checks. |

`docs/interfaces.md` defines the frozen registry and API contracts; [PROGRESS.md](../PROGRESS.md) contains historical progress claims. Neither was used as proof of current execution. `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `.env.example`, `.gitignore`, `apps/api`, `apps/web`, `packages/shared`, `packages/proof-verifier`, `contracts/cardano` and Docker files were included in inspection. Package manager metadata reports pnpm 12.21.0; the local wrapper is broken. No dependency was installed or upgraded.

## C. Architecture and actual transaction paths

```mermaid
flowchart LR
  Browser[React HTTP actions] --> API[Express API]
  Browser -. wallet address only .-> CIP[CIP-30 wallet]
  API --> Chain{CHAIN_MODE}
  Chain -->|fake or missing| Fake[FakeRegistry + FakeProver]
  Chain -->|real| Registry[Real registry SDK]
  API --> Demo[Server demo signers]
  Demo --> Registry
  Registry --> Demeter[Demeter or Blockfrost]
  Registry --> Ogmios[Ogmios evaluator]
  Demeter --> Cardano[Cardano Preprod]
  API --> Midnight[Midnight prover]
  Registry --> Indexer[Chain indexer]
  Indexer --> DB[(PostgreSQL)]
```

```mermaid
sequenceDiagram
  participant UI as Browser
  participant API as Express
  participant DB as PostgreSQL
  participant SDK as Registry SDK
  participant Signer as Server demo wallets
  participant Provider as Demeter/Ogmios
  UI->>API: POST invoice action
  API->>SDK: register / pledge / close / cancel
  SDK->>Provider: UTxOs, parameters, evaluate
  SDK-->>API: unsigned CBOR and txId
  API->>DB: pending chain event
  API->>Signer: sign exact unsigned body
  API->>SDK: submit(witness sets)
  SDK->>Provider: submit signed CBOR
  Provider-->>SDK: txId
  API-->>UI: action result, pending state
  API->>Provider: index confirmed events
  API->>DB: confirmation, registry state
```

```mermaid
flowchart LR
  UI[Authenticated participant] --> Intent[Reviewed immutable signing intent]
  Intent --> Wallet[Participant-owned CIP-30 or secure organization signer]
  Wallet --> Witness[Verified external witnesses]
  Witness --> SDK[Body-preserving SDK assembly]
  SDK --> Provider[Redundant Mainnet providers and evaluator]
  Provider --> Chain[Cardano Mainnet]
  Chain --> Reconcile[Rollback-aware reconciler and durable audit log]
  Reconcile --> UI
```

```mermaid
stateDiagram-v2
  [*] --> Available: Register / buyer
  Available --> Available: Amend / buyer + supplier / version +1
  Available --> Pledged: Pledge / supplier + lender
  Available --> Cancelled: Cancel / buyer + supplier
  Pledged --> Defaulted: Default / lender
  Pledged --> Closed: Close / lender
  Defaulted --> Closed: Close / lender
  Closed --> [*]
  Cancelled --> [*]
```

```mermaid
flowchart TD
  Start[Action creates pending chain event] --> Submit{Provider submission}
  Submit -->|definite refusal| Remove[Remove pending event]
  Submit -->|accepted or uncertain| Poll[Indexer reads chain events]
  Poll -->|confirmed| Persist[Persist slot and entry]
  Poll -->|not seen| Pending[Keep pending; block advance]
  Persist --> Rollback{Event lost in rollback window?}
  Rollback -->|yes| Pending
  Rollback -->|no| Continue[Continue workflow]
  Pending --> Poll
```

`CHAIN_MODE` missing or blank selects fake; invalid values throw before API initialization. Missing required real wallet/Midnight values throw, then the API installs a 503 proxy rather than fake adapters. Provider configuration rejects missing/invalid provider or wrong network. Runtime HTTP authentication failure would surface through provider errors, but that path was not executed. Midnight or Cardano initialization failure affects the combined chain service and leaves account routes available; the selector does not silently switch to fake. [chain.ts:23-96](../apps/api/src/chain.ts), [index.ts:12-20](../apps/api/src/index.ts), [provider.ts:724-768](../packages/cardano-registry/src/provider.ts)

## D. Contract, SDK, provider and wallet findings

The contract declares Aiken compiler `v1.1.24` and Plutus V3. Its committed blueprint SHA-256 is `4125b45559707fd8d57606699efd53bac95324ea4b4d0413f9009b6e491873b3`, and all three blueprint validator entries carry hash `a0e5aa37dedff28124083196c03f060731bffab473ba1827febad78c`, matching the supplied historical values. [aiken.toml](../contracts/cardano/aiken.toml), [plutus.json](../contracts/cardano/plutus.json). Aiken is unavailable in this host, so source-to-blueprint compilation equivalence remains **not verified**.

Registration checks buyer signatory, datum shape, one minted token and one correct script output. Spending checks authenticated input, token preservation, exactly one successor, same address and allowed transition. State rules and negative tests exist in [registry.ak:55-198](../contracts/cardano/lib/invoice_veil/registry.ak) and [registry.ak:48-134](../contracts/cardano/validators/registry.ak); tests were not executed. The validator explicitly does **not** provide global invoice uniqueness: independent registrations of the same invoice key can satisfy the mint policy [registry.ak:627-643](../contracts/cardano/validators/registry.ak). The API trusts supplier/buyer keys and its own canonical key, so duplicate prevention across other apps is an off-chain/participant trust boundary. Invoice authenticity, monetary settlement, deadlines and legal ownership are also off-chain.

The SDK builds genuine CBOR with selected funding and separate ADA-only collateral, evaluates the final body and returns its hash. It checks unsigned body hash and required signer metadata, accepts only vkey witnesses, verifies each signature against that body, checks missing/conflicting signers and signed fee/size, then submits to the provider. [registry.ts:69-201](../packages/cardano-registry/src/registry.ts), [signing.ts:10-116](../packages/cardano-registry/src/signing.ts), [registry.ts:249-262](../packages/cardano-registry/src/registry.ts). The public `createCardanoRegistry` factory remains Blockfrost-only; `createCardanoRegistryFromEnv` is the actual API path and supports Demeter [index.ts:15-45](../packages/cardano-registry/src/index.ts). The first required signer funds the transaction [registry.ts:69-75](../packages/cardano-registry/src/registry.ts); external participant wallets need an explicit funding/collateral design.

Provider selection is Preprod-only. Demeter uses its approved HTTPS base, `project_id` header, bounded request pacing/retries, timeouts and datum cache; Ogmios is selected by `CARDANO_EVALUATOR=ogmios`. Evaluation failures are classified as rejection/missing input/outage, not success, and no fabricated budget fallback was found. [provider.ts:119-145](../packages/cardano-registry/src/provider.ts), [provider.ts:204-453](../packages/cardano-registry/src/provider.ts), [provider.ts:724-768](../packages/cardano-registry/src/provider.ts). Exact 400/401/403/404/429/5xx behavior has fixture coverage in [provider.test.ts](../packages/cardano-registry/src/provider.test.ts), but those tests did not run here. An authenticated `GET /blocks/latest` failed with a local `WebException` transport error; no provider response or network state was verified. Credential presence was checked without printing values: Demeter, Ogmios, Blockfrost, four role mnemonics, Midnight seed and database URLs were present. Validity, independence, derived identities, balances and collateral remain **not verified**.

The browser CIP-30 adapter exposes `signTx`, but no action invokes it. `CardanoAuthorization` is parsed from actions and then ignored by `performAction`; the server's role signer signs instead. [wallet.ts:11-19](../apps/web/src/lib/wallet.ts), [wallet.ts:84-92](../apps/web/src/lib/wallet.ts), [workflow.ts:92-119](../apps/api/src/workflow.ts), [workflow.ts:176-185](../apps/api/src/workflow.ts), [workflow.ts:969-999](../apps/api/src/workflow.ts). Binding an address checks shape and derives a key hash but contains no signed ownership challenge [auth.ts:28-44](../apps/api/src/auth.ts). Backend-controlled demo wallets suit a bounded Preprod demo; participant-owned wallets or a controlled organization signer are required for Mainnet. The ignored `.cardano-wallets/` directory is excluded by `.gitignore:40`; Docker image exclusion was not independently inspected at layer level. No secret values are included here.

## E. Backend, frontend and database workflow

The API action route authenticates the account, parses the action and applies actor and state rules before dispatch [app.ts:303-320](../apps/api/src/app.ts), [workflow.ts:969-999](../apps/api/src/workflow.ts). Buyer approval generates canonical key/commitment, checks existing registry state, builds `register`, signs with the buyer demo wallet, submits, writes pending event and moves to Available [workflow.ts:432-495](../apps/api/src/workflow.ts). Supplier proof runs asynchronously and gates listing [workflow.ts:497-533](../apps/api/src/workflow.ts). Lender offer and supplier selection precede `sign-pledge`; the selected lender's view shows the button only after commitment verification [lender-workflow.tsx:18-61](../apps/web/src/features/lender/lender-workflow.tsx). Pledge builds with supplier and lender keys, then server signs and submits [workflow.ts:579-601](../apps/api/src/workflow.ts). Advance requires a confirmed pledge [workflow.ts:604-613](../apps/api/src/workflow.ts). Close is invoked on balance sent; cancellation is available through supplier deletion before pledge [workflow.ts:754-777](../apps/api/src/workflow.ts), [workflow.ts:844-900](../apps/api/src/workflow.ts). No normal API action for Amend or Default was found; their SDK methods alone do not complete those workflows.

The chain event table is unique on `(txId,kind)`, but invoice key is indexed, not unique, intentionally allowing a reupload to link to an existing entry. [schema.prisma:177-205](../apps/api/prisma/schema.prisma), [schema.prisma:394-417](../apps/api/prisma/schema.prisma). Transactions are pending before submission; the indexer confirms from provider events and handles a bounded rollback window [workflow.ts:171-220](../apps/api/src/workflow.ts), [indexer.ts:68-103](../apps/api/src/indexer.ts). There is no demonstrated durable expiry/retry policy for permanently pending events, no proven crash recovery under a real provider, and no live reconciliation evidence. The frontend uses HTTP by default [http-api.ts:142](../apps/web/src/lib/http-api.ts); `mock-api.ts` is used by tests/fixtures, not evidence of the running backend. Its network status polls the API every five seconds [app-shell.tsx:37-55](../apps/web/src/app/app-shell.tsx). The status endpoint's Cardano probe tests provider reachability and evaluator synchronization, while Midnight probes endpoints and Gemini mirrors extraction `/health`; these do not prove completed invoice transactions or extraction quality [app.ts:118-158](../apps/api/src/app.ts).

No safe fixture reproduced the reported real Pledge failure. The exact failure stage in a live integrated run is **not verified**. There is a concrete architectural blocker before any user-owned signing stage: the Pledge action sends no browser witnesses and ignores optional `cardano` authorization. Search found no `TC03`, `TC-03` or `Test 03` reference in repository source/docs.

### Integrated 30-step workflow audit

`I` = implemented in source, `P` = partial, `M` = missing, `NV` = not verified at runtime. All chain-dependent rows remain **NV** for a real integrated run. The responsible component and source evidence appear in the component matrix and workflow trace above.

| Step | Status | Actual path and remaining dependency |
|---|---|---|
| 1 Supplier uploads synthetic invoice | I/NV | P5→P2 upload route; no real integrated run |
| 2 OCR extracts information | I/NV | P1 extraction client; service quality unverified |
| 3 Backend validates extraction | P/NV | P2 review/check; check is advisory at approval |
| 4 Identity and commitment generated | I/NV | P2 canonical key, P4 commitment |
| 5 Buyer reviews and approves | I/NV | P5/P2; buyer wallet signature is server supplied |
| 6 Midnight proof requirement | I/NV | P4 prover; no cross-chain live proof here |
| 7 Registration constructed | I/NV | P3 SDK called from approval |
| 8 Participant authorization collected | P/NV | Server demo buyer signer; customer witness absent |
| 9 Transaction signed | I/NV | Server demo signer in real mode |
| 10 Submitted to Preprod | I/NV | P3 provider submission path; not executed here |
| 11 Confirmation received | I/NV | P3 event query and P2 indexer; not live verified |
| 12 Entry becomes Available | I/NV | P3 datum/P2 indexed state; not live verified |
| 13 Lenders view opportunity | I/NV | P2/P5 visibility after proof |
| 14 Lenders create offers | I/NV | P2/P5 quote action |
| 15 Supplier selects lender | I/NV | P2/P5 select-offer |
| 16 Selected lender reviews documents | I/NV | P2/P5 gated financing view |
| 17 Supplier/lender authorize | P/NV | Two server demo signers; participant witnesses absent |
| 18 Pledge constructed | I/NV | P3 builder invoked by P2 |
| 19 Ogmios evaluation succeeds | P/NV | Evaluator path exists; actual success unverified |
| 20 Signed and submitted | I/NV | Server signer and provider path; not executed here |
| 21 Real confirmation received | I/NV | Indexer path; no independent confirmation |
| 22 Entry becomes Pledged | I/NV | P3 transition and P2 indexed state |
| 23 Database reconciled | P/NV | Pending/confirmation/rollback logic; real crash test absent |
| 24 Frontend displays confirmed transaction | P/NV | HTTP view chain event; real display not observed |
| 25 Competing financing rejected | P/NV | UTxO/validator checks, fixture tests present; live race unverified |
| 26 Advance available after pledge | I/NV | P2 `pledgeConfirmed` gate |
| 27 Settlement or default proceeds | P/NV | Settlement/close action exists; normal default action absent |
| 28 Correct terminal state | P/NV | Close/cancel reachable; default only in SDK and fake restore |
| 29 Database, Cardano, Midnight consistent | P/NV | Local reconciliation paths; no integrated proof |
| 30 Audit evidence survives restart | P/NV | Chain-event persistence and recovery source; real restart unverified |

The agreed application flow places registration at buyer approval, before the later Midnight eligibility proof and lender listing; that order is retained here. [interfaces.md:20-50](../docs/interfaces.md), [workflow.ts:432-533](../apps/api/src/workflow.ts). The proposed 30-step wording is therefore a checklist of outcomes, not a strictly sequential call graph.

## F. Test and build record

| Command / scope | Result | Evidence class |
|---|---|---|
| `docker compose config --quiet` | PASS; Docker config-file access warning, syntax exit 0 | Local static configuration |
| `packages/cardano-registry/node_modules/.bin/tsc.cmd -p tsconfig.json --noEmit` | PASS | Type check |
| `apps/api/node_modules/.bin/tsc.cmd -p tsconfig.test.json --noEmit` | PASS | Type check |
| `apps/web/node_modules/.bin/tsc.cmd -b` and `apps/web/node_modules/.bin/vite.cmd build` | PASS; 2,952 modules transformed | Local production build |
| `apps/web/node_modules/.bin/oxlint.cmd` | PASS with two Fast Refresh warnings | Static lint |
| `apps/web/node_modules/.bin/vitest.cmd run` | **35 passed, 1 failed**, 9 files, 3.87 s. Mock proof timing expected `commitment`, got `syncing` at `mock-api.test.ts:46` | Mock/frontend tests; no chain acceptance |
| `node --import tsx --test "src/**/*.test.ts"` in Cardano package | **0 assertions executed; 14 test files failed to initialize** due host `uv_os_get_passwd` ENOMEM in `tsx` | Blocked test runner |
| Same command in proof-verifier | **0 assertions executed; 1 file failed to initialize** for same host error | Blocked test runner |
| `pnpm` / `pnpm.cmd` test attempts | Blocked by PowerShell execution policy / broken pnpm shim; direct binaries used where possible | Tooling failure |
| `git diff --check` | PASS | Whitespace check |
| `aiken check` | BLOCKED: Aiken executable unavailable | No contract execution |
| API database tests | NOT RUN: configured cloud URL; fixtures require isolated local PostgreSQL [database.ts:1-63](../apps/api/src/testing/database.ts) | Safety gate |

No live test, wallet balance check, transaction submission, formatting command, independent dependency integrity check, offline benchmark, CPU/memory profile or confirmation latency measurement was performed. Those results must not be inferred from passing types/builds. The web failure is in the mock proof stage and does not establish a Cardano Pledge defect.

## G. Historical blockchain evidence

The ignored manifests in `.cardano-wallets/runs/` contain locally recorded Preprod transaction IDs, slots and `confirmed` statuses. **None was independently verified on chain in this audit** because the read-only Demeter probe failed at transport. Explorer links are therefore omitted to avoid presenting unverified local claims as confirmed blockchain evidence. Recorded scenarios and IDs:

| Local manifest prefix | Recorded operations / transaction IDs (shortened) | Recorded slots | Verification |
|---|---|---|---|
| `lifecycle-a57d9433` | register `ebdbbf42…`, amend `1ec5261d…`, pledge `95de6f07…`, default `48c4fe3e…`, close `80955737…` | 141058928, 141059462, 141060471, 141062476, 141139528 | Local claim only |
| `lifecycle-6a3284cf` | register `511148df…`, pledge `4926b179…`, close `ce33aad4…` | 141140302, 141141021, 141141581 | Local claim only |
| `lifecycle-d62ad894` | register `48f0a1e2…`, cancel `06f3134d…` | 141143734, 141144527 | Local claim only |
| `lifecycle-290f75a4` | register `2aa2c55b…`, pledge `84ff4eff…` | 141146132, 141148884 | Local claim only; competitor evaluation is separate |
| `lifecycle-60f08ef2` | register `2be91643…` | None; `planned` | Never counted as confirmed |

These four completed lifecycle files contain **12** locally marked confirmations. Other acceptance/legacy/recovery artifacts may account for the historical total of 14, but that total and each transaction's token, datum, parties and validity were not rechecked. The competing pledge artifact documents an evaluation; it is not evidence that two competing transactions were both submitted. A controlled read-only verification should fetch each transaction, inputs/outputs, token, inline datum and block slot before upgrading any status to verified.

## H. Security findings and ownership

| ID / severity | Evidence, exploit condition and impact | Owner / production blocker / fix |
|---|---|---|
| C-01 Critical | Server holds and uses participant recovery phrases in real mode [chain.ts:42-82](../apps/api/src/chain.ts), [workflow.ts:185](../apps/api/src/workflow.ts). Server compromise can authorize registry actions for all parties. | Shared P2/P3/P5; **yes**. Use participant-owned witness flow or audited organization signer; bind identities by signed challenge. |
| C-02 Critical | Wallet address binding proves syntax/key-hash derivation, not possession [auth.ts:28-44](../apps/api/src/auth.ts). Any authenticated account can claim an unbound address. Current server signing makes the binding advisory. | P2/P5; **yes** for external signing. Challenge-response ownership, session and organization mapping tests. |
| H-03 High | Browser `signTx` is disconnected and action `cardano` field is parsed but unused [wallet.ts:91](../apps/web/src/lib/wallet.ts), [workflow.ts:92-119](../apps/api/src/workflow.ts), [workflow.ts:969-999](../apps/api/src/workflow.ts). UI wording implies lender signature that the lender wallet never supplies. | P2/P5/P3; **yes**. Durable immutable signing intent, browser witness collection, verification and expiry. |
| H-04 High | Validator authenticates a registry UTxO but does not guarantee global invoice uniqueness [registry.ak:627-643](../contracts/cardano/validators/registry.ak). A separate platform can mint a duplicate key; financing safety depends on shared buyer/API trust and registry selection. | P3 with shared product/security; **yes** for a universal duplicate-financing claim. Define trust scope and stronger uniqueness design before commercial use. |
| H-05 High | Missing routine Amend and Default API actions [workflow.ts:969-999](../apps/api/src/workflow.ts); database/chain states can diverge from intended lifecycle on corrections or default. | P2 with P3; **yes** where those operations are required. Implement authorized state transitions and reconciliation tests after interface review. |
| M-06 Medium | Missing/blank `CHAIN_MODE` selects fake [chain.ts:23-26](../apps/api/src/chain.ts). An unset production variable can run simulated entries, although Compose app profile defaults real. | Shared deployment; **yes** for production. Require explicit real mode in deployment and reject fake with production marker. |
| M-07 Medium | API preserves uncertain pending submissions, but no bounded terminal-resolution policy is demonstrated [workflow.ts:171-192](../apps/api/src/workflow.ts), [indexer.ts:68-103](../apps/api/src/indexer.ts). A lost submission can leave financing stuck indefinitely. | P2; **yes** for operational readiness. Durable status, timeout, provider cross-check and manual resolution. |
| M-08 Medium | `CHAIN_MODE=real` initializes both chains as one service [chain.ts:50-79](../apps/api/src/chain.ts); a Midnight initialization failure disables Cardano actions. | Shared P2/P4; review before deployment. Separate readiness and failure domains while preserving proof gates. |
| I-09 Informational | `.cardano-wallets/` is ignored by Git [.gitignore:40](../.gitignore); ignored historical manifests and demo credentials still exist locally. No Git-tracked credential value was printed or intentionally disclosed in this audit. Docker layer exclusion and historical secret exposure were not fully verified. | Shared security; inspect image layers and Git history with redacted tooling, rotate any exposed test credentials. |

Other application controls observed: action authorization and visibility checks, password/session handling, registration attempt limiter and upload parsing are present. This review did **not** constitute a full penetration test for SQL injection, XSS, CSRF, upload abuse or session fixation. No claim of absence of those vulnerabilities is made.

## I. Readiness scores and reliability

Scale: 0 missing, 1 source only/major blockers, 2 implemented with incomplete verification or integration, 3 executed local checks, 4 controlled live Preprod evidence, 5 production operations and independent security validation. Unverified requirements cannot score above 2; critical blockers override averages.

| Area | Score / 5 | Basis |
|---|---:|---|
| Aiken contract | 2 | Source and blueprint present, compiler test blocked, no independent audit |
| Registry SDK | 2 | Real builders and witness checks, test runner blocked |
| Provider integration | 2 | Code complete enough for probe, live transport unverified |
| Wallet/signing | 1 | Server demo custody; browser signing disconnected |
| Backend integration | 2 | Static real path; no real end-to-end run |
| Frontend integration | 2 | HTTP path/build pass; user signing missing |
| Database consistency | 2 | Constraints/indexer present; real reconciliation unverified |
| Transaction reliability | 2 | Pending and rollback logic; unresolved pending policy |
| Cross-chain integration | 1 | Proof gate present; no integrated chain evidence |
| Security | 1 | Critical custody/ownership findings |
| Testing | 1 | Type/build pass; Cardano runner blocked, one web test fails |
| Docker/deployment | 2 | Compose syntax pass; runtime not started |
| Overall Preprod | **1** | Critical integrated signing and verification blockers |
| Overall Mainnet | **0** | Network rejected and commercial controls absent |

No credible average/median/P95 latency, provider request count, evaluator duration or memory figure exists from this audit. Source review found bounded request queue/pacing and datum deduplication [provider.ts:204-290](../packages/cardano-registry/src/provider.ts), but a full backfill from `-1` and a 43,200-slot rollback scan may be expensive [indexer.ts:68-88](../apps/api/src/indexer.ts). Benchmark only with read-only quotas and synthetic load; do not equate local build time to blockchain confirmation latency.

## J. Prioritized remediation roadmap

| Priority / exact problem | Implementation and affected files | Owner / dependencies / acceptance / approval |
|---|---|---|
| P0: customer authorization is server-controlled | Add immutable unsigned intent, verified wallet identity, external witness collection, body hash and fee bounds; `apps/api/src/chain.ts`, `workflow.ts`, `auth.ts`, `apps/web/src/lib/wallet.ts`, action UI, `packages/cardano-registry/src/signing.ts`. | Shared P2/P3/P5. Depends on agreed signing/funding design. Acceptance: buyer, supplier and selected lender sign only with their own wallets; wrong signer/body rejected. **Approval required** before production-code phase. |
| P0: real workflow unverified | Restore a working Node/Aiken test environment and isolated local DB, then run full suites and a controlled Preprod pass. | Shared. Acceptance: passing safe tests, startup, provider and end-to-end evidence. Live signing/submission requires separate explicit approval. |
| P0: global duplicate guarantee overstated | Define trust scope and whether all financiers share one trusted registry; test foreign duplicate and same-key races. `contracts/cardano`, `packages/cardano-registry/src/queries.ts`, API identity checks. | P3/shared product. Any validator/interface change requires explicit approval. Acceptance: claims align with proven invariant. |
| P1: Amend/Default workflow absent | Design authorized API/UI actions and state transitions; `workflow.ts`, `contract.ts`, frontend views, indexer tests. | P2/P5 with P3. Depends on frozen interface review. Acceptance: six lifecycle operations reachable, role checked, confirmed and recovered. Approval required for source changes. |
| P1: ambiguous pending and cross-chain recovery | Durable submission state, expiry/manual resolution, provider reconciliation and Midnight compensation policy; `workflow.ts`, `indexer.ts`, `startup.ts`, schema. | P2/P4. Acceptance: crash, outage and rollback fixtures; no premature advance. Approval required for schema/source changes. |
| P1: deployment can default to fake | Explicit production mode gate, environment separation and visible simulation badge; `chain.ts`, Compose, health/UI. | Shared. Acceptance: production marker rejects fake or blank mode. Approval required for config changes. |
| P2: provider operations and cost | Profile bounded read-only requests, cache/scan windows, 429/backoff and multiple providers; `provider.ts`, `events.ts`, `indexer.ts`. | P3/P2. Acceptance: measured request counts and P95 under quotas, no validation weakening. |
| P3: commercial hardening | Independent contract audit, app penetration test, Mainnet configuration design, secure key custody, HA/backup/monitoring, legal/privacy review. | Shared. Acceptance: signed audit reports, tested recovery and operational runbooks. Approval required before Mainnet changes. |

## K. Controlled live Preprod acceptance plan — prepared, not executed

Use a separate isolated Preprod database and synthetic invoice/PO/receipt. Prerequisites: Aiken and SDK tests pass; exact blueprint hash approved; provider and Ogmios read-only checks pass; Midnight contract and service readiness verified; four independent funded Preprod wallets with ADA-only collateral; organization-to-wallet binding verified; low-value caps and transaction IDs reviewed. Never use Mainnet funds or customer invoices. Budget for **12 lifecycle transactions** across the four completed scenarios above, plus fee/collateral reserves determined from current protocol parameters; no fixed ADA amount is asserted without a live balance and fee check. Include one evaluated but unsubmitted competing pledge. If legacy/recovery is tested, count and approve its additional transactions separately.

Scenarios: (A) Register→Amend→Pledge→Default→Close; (B) Register→Pledge→Close; (C) Register→Cancel; (D) Register→Pledge then evaluate a competing pledge without submission. Before **each** signing and submission, present exact unsigned CBOR hash, fee, inputs, outputs, datum, token, signer list, evaluator result and expected transition for explicit approval. Submit once; never automatically retry an ambiguous response. Confirmation requires provider transaction existence, valid block/slot, expected token and datum, and indexer/database/frontend convergence after refresh and restart. On timeout, query by reviewed transaction ID; on rollback, restore pending state and block advance; on rejection, retain evidence and stop. Run Mainnet only as a later independently approved program.

## L. Audit safety and completion limits

Final Git status: this report alone is new and untracked; existing tracked files and staging remain unchanged. `git diff --check` passed. Generated web `dist` files were ignored build products. Files created: `audit-reports/cardano_production_readiness_audit.md`. Production source, schema, contracts, environment and acceptance manifests modified: **0**. External requests: **one read-only Demeter latest-block attempt**, failed at transport; no successful blockchain query. New transactions signed **0**, submitted **0**, Mainnet transactions **0**, commits **0**, pushes **0**. No sensitive value was printed or included in this report.

The audit's remaining verification limits are material: Aiken compilation, Cardano SDK assertions, provider connectivity, live historical evidence, real-mode container startup, isolated API database tests and integrated Preprod transaction flow. Consequently, no real-chain acceptance or commercial production claim follows from this report.
