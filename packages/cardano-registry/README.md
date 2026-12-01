# `@invoice-veil/cardano-registry`

Off-chain Cardano module owned by P3. It will use Mesh with Blockfrost on Cardano
preprod and implements the frozen `CardanoRegistry` interface from
`@invoice-veil/shared`.

Phase 1 provides the workspace package, public API, dependency boundary, and
smoke tests. `createCardanoRegistry` and `createDemoSigner` deliberately throw
`RegistryError("provider-unavailable")` until Phase 2 implements them. No wallet
is created and no chain transaction is built or submitted by this foundation.

## Public API

```ts
import {
  createCardanoRegistry,
  createDemoSigner,
  type CardanoRegistryConfig,
} from "@invoice-veil/cardano-registry";
```

`CardanoRegistryConfig` currently takes the two frozen Cardano settings:

- `network`: `"preprod"`
- `blockfrostProjectId`: the caller's local `BLOCKFROST_PROJECT_ID`

The package reuses `CardanoRegistry`, `RegistryEntry`, `UnsignedTx`, `Signer`,
`RegistryError`, and the other domain types from `@invoice-veil/shared`. It does
not define competing copies.

## Dependencies

- Node.js 22 and TypeScript 5.9, matching the API/shared packages
- `@invoice-veil/shared` through the pnpm workspace
- `@meshsdk/core` 1.9.1, the single Mesh entry point that re-exports its
  Blockfrost provider, transaction builder, wallet, and serialization APIs
- the blueprint generated at `contracts/cardano/plutus.json` by `aiken build`

No separate Mesh provider, wallet, transaction, or serialization package is a
direct dependency.

## Development

From the repository root:

```bash
pnpm --filter @invoice-veil/shared build
pnpm --filter @invoice-veil/cardano-registry typecheck
pnpm --filter @invoice-veil/cardano-registry build
pnpm --filter @invoice-veil/cardano-registry test
```

## Frozen integration contract

The package must implement `packages/shared/src/cardano.ts` exactly:

- transaction builders: `register`, `amend`, `pledge`, `markDefaulted`,
  `close`, and `cancel`
- submission: `submit` and `awaitConfirmation`
- reads: `getEntry` and slot-ordered `listEvents`
- `createDemoSigner(mnemonic)` for server-held test wallets only
- only the agreed `RegistryError` codes may leave the module

Build methods return unsigned transaction CBOR plus every required signer.
`signAndSubmit` remains in the shared package. In particular, `pledge` must not
pre-check state: a second pledge must reach and be rejected by the validator as
`script-rejected`.

## Phase 2 readiness

The next phase must implement the Mesh transaction builders and queries, map
Blockfrost/validator failures to the frozen errors, load the Aiken blueprint,
derive the test-wallet signer, and pass the shared acceptance scenario. Preprod
wallet creation, faucet funding, deployment, and transaction IDs are explicitly
outside Phase 1.
