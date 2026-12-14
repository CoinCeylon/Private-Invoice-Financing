# @invoice-veil/proof-verifier

The Midnight `MinimumValueProver` (`docs/interfaces.md` § 4, `packages/shared/src/midnight.ts`), built on the
contract in `contracts/midnight/src/minimum-value.compact`.

## How to use

```ts
import { createMinimumValueProver, midnightConfigFromEnv } from "@invoice-veil/proof-verifier";

const prover = createMinimumValueProver(midnightConfigFromEnv()); // or { backend: "memory" }
const commitment = await prover.computeCommitment(fields, salt);  // pure, local
const receipt = await prover.prove(commitment, fields, salt, "MIN5K_LKR_V1", (stage) => console.log(stage));
const check = await prover.verify(commitment, "MIN5K_LKR_V1");  // reads the ledger only
await prover.close();                                             // stops the wallet
```

- `computeCommitment` calls the contract's own pure circuit `commitmentOf`, so it is the circuit's hash by
  construction. A test also checks the impure circuit accepts it, and pins one value.
- `prove` repeats the circuit's checks first (fast `ProofError`s), then runs `proveMinimum` with the fields as the
  private witness. `onProgress("local")` fires when the proof server has returned the proof, `"chain"` when the
  transaction is final. Calls are queued one at a time.
- `verify` reads `proven` from the indexer. It does not start the wallet.
- `{ backend: "memory" }` runs the same compiled circuit in process (no proofs, no network). It passes the same
  scenario as `FakeProver` in the tests and can stand in for it in demos.
- `deployMinimumValueContract(config)` deploys a new contract and returns `{ contractAddress, txId }`.

### Build (dev container)

```bash
pnpm --filter @invoice-veil/shared build
cd packages/proof-verifier
pnpm compile   # compact compile ../../contracts/midnight/src/minimum-value.compact → managed/ (11 MB, git-ignored)
pnpm build
pnpm test      # 33 tests, no network
pnpm typecheck # src and scripts
pnpm acceptance # testnet run, see below
```

`managed/` must exist wherever the library runs (it holds the proving keys), so an image that uses it needs
`compact` 0.36.1 at build time, or a copy of `managed/` from the dev container.

### Environment variables (`midnightConfigFromEnv`)

| Variable | Meaning |
|---|---|
| `MIDNIGHT_NETWORK` | `preview` (default) or `preprod`; others need the two URL variables |
| `MIDNIGHT_BLOCKFROST_PROJECT_ID` | Preprod only (Blockfrost "Midnight Preprod" project) |
| `MIDNIGHT_INDEXER_URL`, `MIDNIGHT_NODE_URL` | optional overrides, both or neither |
| `MIDNIGHT_PROOF_SERVER_URL` | default `http://localhost:6300`; `PROOF_SERVER_URL` (set in the dev container) wins |
| `MIDNIGHT_WALLET_SEED` | supplier test wallet, 64 hex characters, funded with tNIGHT |
| `MIDNIGHT_CONTRACT_ADDRESS` | the deployed minimum-value contract |

## Testnet acceptance run

`pnpm acceptance` runs the Midnight half of the acceptance scenario (`docs/interfaces.md` § 8 step 2) on the
network in `.env`: deploys a contract unless `MIDNIGHT_CONTRACT_ADDRESS` is set, proves a fictional LKR 120,000
invoice, verifies it, and checks that an altered amount and LKR 4,999.99 are refused by the library and by the circuit
itself. Results go to `contracts/midnight/deployments/<network>-minimum-value.json`.

**14 Dec 2026, Preview, LKR 5,000 minimum:** all checks passed. This is the contract the app uses.

| | |
|---|---|
| Contract | `8eed170f839f854c183b3bed9764d6fb40ab9359e49de80b3a71aca14ee6f198` |
| Deploy tx | `008af6bc43e738be9597900323b82b53967679a771d58e3366863e5168be611fd7` |
| Proof tx (LKR 120,000, `MIN5K_LKR_V1`) | `0057889fba70604e13feb5d41969f8160dc031920d69f6e0760935ed1570d7561d` |
| Timing | local proof 5 s, on chain 24 s; wallet sync before deploy about 73 min |

Altered amount, LKR 4,999.99 and the USD threshold were refused by the library and by the circuit. Details in
`contracts/midnight/deployments/preview-minimum-value.json`.

**10 Dec 2026, Preview, earlier contract with the LKR 100,000 minimum:** all checks passed.

| | |
|---|---|
| Contract | `45931a69ea1e9c0551cf287aaec6abf77a0c713ceaf914b78b8283ea6ec27c79` |
| Deploy tx | `00eeba7236a1abd23aac69948954af2edc4eb994d4807e5c5f082fae85659df2d9` |
| Historical proof tx (LKR 120,000, old `MIN100K_LKR_V1`) | `001165f75f6d4ee873de22d79541eac6d69251b1a2d09ddb0d8e962f2daba2b85e` |
| Timing | local proof 5 s, on chain 24 s; wallet sync before deploy about 14 min |

**10 Dec 2026, Preview, USD (`pnpm acceptance --usd`, Phase 5):** all checks passed on the same contract. USD 2,500
proven against `MIN1K_USD_V1` in tx `001e3a1747a626a5bf55ca58745c378011a5b86e13658d11cb1c3aed97f919c7ea`; verify true
for USD and false for LKR; an altered amount, USD 500 and the LKR threshold (`wrong-currency`) were refused by the
library and by the circuit. Its `secondsToLocalProof` (916 s) includes the first wallet sync, because no deploy ran
first; proving itself took about 20 s. Details in `contracts/midnight/deployments/preview-minimum-value-usd.json`.

To use the current contract, set `MIDNIGHT_CONTRACT_ADDRESS=8eed170f839f854c183b3bed9764d6fb40ab9359e49de80b3a71aca14ee6f198`.

## Differences from `docs/interfaces.md` (for P1)

- Two new env vars: `MIDNIGHT_NETWORK` and `MIDNIGHT_BLOCKFROST_PROJECT_ID`.
- `createMinimumValueProver` returns the interface plus `contractAddress` and `close()`.
- `verify(...).txId` is known only for proofs made by the same running instance; otherwise it is `null` with
  `verified: true` (the ledger stores the threshold code, not the transaction).
- If the indexer cannot be read, `verify` throws `ProofError("submit-failed")` (no better code in the list).

## Known limits

- The first wallet sync takes 15 to 25 minutes on Preview; the API should create the prover once at start-up and
  keep it. `prove` waits for the sync on its first call.
- The supplier wallet needs tNIGHT; DUST registration for fees is automatic.
- Midnight.js logs "Executing an Effect versioned 3.22.6 with a Runtime of version 3.20.0" warnings because the
  workspace has two `effect` versions; harmless in the run above.
- Built on the Midnight testkit's wallet helpers, which Midnight labels for test environments.
