# contracts/midnight

Compact contracts for invoice-veil (P4) and the scripts that deploy them to a Midnight testnet.

| File | What |
|---|---|
| `src/minimum-value.compact` | the invoice-veil contract (`docs/interfaces.md` § 4): ledger `proven`, circuit `proveMinimum`, pure circuit `commitmentOf` |
| `src/minimum-value.test.ts` | tests, run in memory by `src/minimum-value-simulator.ts` (no proof server or network) |
| `src/counter.compact` | Phase 1 spike contract, kept for the deploy script |

### The minimum-value contract

`proveMinimum(commitment, thresholdCode)` takes the `InvoiceCommitmentV1` fields from the private witness
`invoiceFields` and asserts, in order:

1. `version == 1` and `persistentHash(fields) == commitment`, else `commitment-mismatch`
2. the currency matches the threshold (1 = `MIN100K_LKR_V1` → LKR, 2 = `MIN1K_USD_V1` → USD), else `wrong-currency`
   (any other code fails with `unknown-threshold`)
3. `amountMinor >= minimum` (10,000,000 or 100,000 minor units), else `below-threshold`

then records `commitment → thresholdCode` in `proven`. Only the commitment and the threshold code become
public. `commitmentOf(fields)` is the same hash as a pure circuit, so the proof library can compute
commitments locally that match the circuit byte for byte.

Tests (19): LKR 120,000 and exactly LKR 100,000 pass; LKR 80,000 and 99,999.99 fail; each altered field
(amount, currency, due date, invoice key, document hash, salt, version) fails; LKR against the USD threshold
fails; USD 2,500 passes and USD 500 fails; an unknown threshold fails; several proofs stay apart.

## Versions

| Piece | Version | Why |
|---|---|---|
| Compact compiler (`compact compile`) | 0.36.1, language 0.28 | pinned in `.devcontainer/Dockerfile` |
| Midnight.js (`@midnight-ntwrk/midnight-js-*`), testkit-js | 5.0.1 | the client set for compiler 0.36.1 (Midnight.js 6 needs compiler 0.37.0) |
| Compact runtime | 0.21.0 | must match compiler 0.36.x |
| Wallet SDK (`@midnightntwrk/wallet-sdk`) | 2.0.1 | ledger 9 |
| Proof server | 9.0.2 | `PROOF_SERVER_VERSION` in `.env`, runs in Compose |

This folder is its own pnpm project (`pnpm-workspace.yaml` here), not part of the root workspace.

## How to use (inside the dev container)

```bash
cd contracts/midnight
pnpm install
pnpm compile          # compact compile → src/managed/* (git-ignored)
pnpm test             # contract tests, in memory
pnpm typecheck
pnpm wallet:new       # writes MIDNIGHT_WALLET_SEED to the repo .env, never prints it
pnpm wallet           # prints the address and tNIGHT / DUST balances
pnpm deploy:counter   # deploys the counter, calls increment, saves deployments/<network>-counter.json
```

Fund the wallet by pasting its address (from `pnpm wallet`) into the faucet:
Preview <https://faucet.preview.midnight.network/>, Preprod <https://midnight-tmnight-preprod.nethermind.dev/>.
The scripts register the tNIGHT for DUST (fees are paid in DUST) and wait for DUST before deploying.
The first sync of a new wallet scans the whole chain and takes minutes.

## Environment variables (repo `.env`)

| Variable | Meaning |
|---|---|
| `MIDNIGHT_NETWORK` | `preview` (default, hosted by Midnight, no token) or `preprod` |
| `MIDNIGHT_BLOCKFROST_PROJECT_ID` | Preprod only: a Blockfrost "Midnight Preprod" project ID (starts with `nightpreprod`). Not the Cardano key. |
| `MIDNIGHT_INDEXER_URL`, `MIDNIGHT_NODE_URL` | optional, override the preset endpoints (both must be set) |
| `MIDNIGHT_PROOF_SERVER_URL` | proof server; inside the dev container Compose's `PROOF_SERVER_URL` (`http://proof-server:6300`) wins |
| `MIDNIGHT_WALLET_SEED` | 64 hex characters, test wallet only, local `.env` only |

## Known limits

- Midnight shut down its own Preprod indexer (9 Oct 2026) and node RPC (18 Nov 2026); Preprod now needs a
  Blockfrost token. Preview was relaunched as a new chain on 7 Nov 2026 and can be reset again.
- The scripts never call a faucet; funding is by hand.
- Wallet state is not saved between runs, so every script run syncs from scratch: about 13 to 25 minutes on
  Preview (measured 5 Dec 2026). The proof library (Phase 3) should keep one synced wallet running.

## Spike result (10 Dec 2026, Preview)

Counter deployed at `22c3a8c0abbfa694bc164e86ba6776790d827e395ec20e23449aa1422a53363f`
(deploy tx `00f24b26fcff85a596484ebb84fcb02fdf98faebe60d59062ddcbd42e47326fb60`, increment tx
`00e9da136ff88021e6820985a36091883b345fb0e185605df9b803edc99e19d270`, counter reads 1). Deploy and call took
about 25 s each including local proving; DUST registration about 20 s. Details in `deployments/preview-counter.json`.
