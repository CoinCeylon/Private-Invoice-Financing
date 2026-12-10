# @invoice-veil/proof-verifier

The Midnight `MinimumValueProver` (`docs/interfaces.md` § 4, `packages/shared/src/midnight.ts`), built on the
contract in `contracts/midnight/src/minimum-value.compact`.

## How to use

```ts
import { createMinimumValueProver, midnightConfigFromEnv } from "@invoice-veil/proof-verifier";

const prover = createMinimumValueProver(midnightConfigFromEnv()); // or { backend: "memory" }
const commitment = await prover.computeCommitment(fields, salt);  // pure, local
const receipt = await prover.prove(commitment, fields, salt, "MIN100K_LKR_V1", (stage) => console.log(stage));
const check = await prover.verify(commitment, "MIN100K_LKR_V1");  // reads the ledger only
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
- Built on the Midnight testkit's wallet helpers, which Midnight labels for test environments.
