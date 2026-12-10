# contracts/midnight

Compact contracts for invoice-veil (P4) and the scripts that deploy them to a Midnight testnet.

Phase 1 (spike) holds only `src/counter.compact`: the smallest contract that needs a real proof and a
real transaction. The minimum-value contract (`docs/interfaces.md` § 4) replaces it in Phase 2.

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
pnpm compile          # compact compile → src/managed/counter (git-ignored)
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
