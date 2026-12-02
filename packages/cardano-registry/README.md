# Cardano registry transaction construction

The package implements the frozen `CardanoRegistry` transaction methods on
Cardano Preprod using the reviewed Aiken Plutus V3 script and Mesh 1.9.1.
`createCardanoRegistry` is the public factory. `createDemoSigner`, `submit`,
`awaitConfirmation`, `getEntry` and `listEvents` remain fail closed while the
wallet, submission and historical indexing phases are pending. Constructing an
unsigned transaction does not change the registry state.

## Configuration and script

```ts
import { createCardanoRegistry } from "@invoice-veil/cardano-registry";

const registry = createCardanoRegistry({
  network: "preprod",
  blockfrostProjectId: process.env.BLOCKFROST_PROJECT_ID!,
});
```

The project ID must identify a Preprod Blockfrost project. The factory loads
`plutus.json` relative to the installed package. The build copies the reviewed
blueprint into `dist`. Source execution loads it from `contracts/cardano`.
The loader verifies the V3 purpose entries, zero parameters and shared script
identity. Mesh needs one CBOR byte-string wrapper around Aiken's compiled code.
The derived policy ID and enterprise script address are:

```text
a0e5aa37dedff28124083196c03f060731bffab473ba1827febad78c
addr_test1wzswt23hmm0l9qfypqcedsplqcrnr0l6k3em5xp8l6ad0rq9a726a
```

No network request occurs during module import or factory construction.

## Internal modules

`blueprint.ts` verifies script identity. `encoding.ts` serializes and decodes
Plutus data. `provider.ts` implements the minimal Preprod Blockfrost query and
evaluation boundary. `registry.ts` authenticates UTxOs and builds a fresh Mesh
transaction for every call. The provider uses direct Blockfrost requests for
address UTxOs because the installed Mesh provider converts address-query
failures into empty arrays. Returning an empty array on a provider failure could
incorrectly authorize registration.

## Datum and redeemers

The datum is constructor `0` with fields ordered invoice key, commitment,
supplier, buyer, optional lender, state and version. Invoice keys and commitments
are decoded 32-byte values. Role key hashes are decoded 28-byte values. The
public boundary accepts lowercase unprefixed hex. The commitment is opaque.
`Some` is constructor `0`, `None` is constructor `1`, and the states use
constructors `0` through `4` in `Available`, `Pledged`, `Defaulted`, `Closed`,
`Cancelled` order. Version is a non-negative safe JavaScript integer. Values
outside that range are rejected before serialization.

`Register` uses mint constructor `0` with the complete initial datum. Spending
constructors are `Amend=0`, `Pledge=1`, `MarkDefaulted=2`, `Close=3` and
`Cancel=4`. Golden CBOR fixtures and round trips are in `src/encoding.test.ts`.

## Registry UTxOs

A spend resolves the expected policy and invoice-key asset at the reviewed
enterprise address. It requires one token unit, one valid inline datum, matching
invoice key, and no second asset under the registry policy. Missing records
return `not-found`. Multiple authenticated records, malformed records and
conflicting provider copies fail closed with `submit-failed`. The selected
output reference is checked against the transaction-output query before
construction. Provider failures return `provider-unavailable`.

## Transaction methods and signers

| Method | Input | Initial or successor state | Required business signers |
| --- | --- | --- | --- |
| `register({ invoiceKey, commitment, supplier, buyer })` | Four public fields | Available, version 0, no lender | Buyer |
| `amend(invoiceKey, newCommitment)` | Existing record and opaque commitment | Available, version + 1 | Buyer and supplier |
| `pledge(invoiceKey, lender)` | Existing record and lender key | Pledged | Supplier and lender |
| `markDefaulted(invoiceKey)` | Existing record | Defaulted | Recorded lender |
| `close(invoiceKey)` | Existing record | Closed | Recorded lender |
| `cancel(invoiceKey)` | Existing record | Cancelled | Buyer and supplier |

Each builder returns `{ cbor, txId, requiredSigners }`. Signer hashes are
unique. The first required signer funds fees, change and collateral from its
Preprod enterprise address. The frozen method signatures provide no wallet
address argument. The corresponding enterprise address needs spendable ADA
before a builder can complete. Other witnesses listed in `requiredSigners` sign
the same transaction body later. Funding and collateral inputs are disjoint.
Collateral uses a separate ADA-only output. Mesh selects funding inputs,
computes minimum ADA from the actual output, balances fees and change using
current protocol parameters and evaluates the V3 redeemer. The returned body
is evaluated again and its encoded execution units must cover the result.
State transitions preserve the input's registry token, full script address,
ADA balance and any unrelated assets in the successor output.

`pledge` authenticates the input and then constructs the attempted transition
without checking its lifecycle state in TypeScript. Ineligible pledges reach
script evaluation. The Aiken validator decides eligibility.

## Errors and remaining work

Invalid public values, malformed UTxOs and ambiguous authenticated records use
`submit-failed`. Missing or spent records use `not-found`. Missing funding or
collateral uses `insufficient-funds`. Provider, cost-model and blueprint failures
use `provider-unavailable`. Recognized script evaluation failures use
`script-rejected`. The frozen error union has no dedicated ambiguity code, so
the error message retains the distinction. Live submission and historical
queries remain `provider-unavailable` until their separate phases.

The offline suite uses real Mesh CBOR and the bundled Scalus Plutus evaluator
for registration and every permitted transition. The Blockfrost adapter has
mocked HTTP tests. Funded Preprod evaluation, wallet witness collection,
confirmation, network contention and exact production fee behavior still need
verification. External batches can create event identity collisions under the
frozen `(txId, kind)` replay key. The builders issue one intended registry
action per transaction. [P3 security handoff](../../contracts/cardano/SECURITY.md)
records the P2 indexing decision.

## P2 handoff

P2 supplies the canonical invoice key, buyer and supplier key hashes, and the
opaque P4 commitment for registration. Later builders take the invoice key and
any new commitment or lender key. P2 must authorize buyer identity through its
organization-to-key mapping, reserve invoice keys durably across processes,
and reconcile pending, timed-out and confirmed submissions. The builder's
existing-record lookup cannot enforce global uniqueness. P2 handles bank
settlement and uses the confirmed registry lender for payment instructions.
The next phase must collect all business signatures plus the funding witness,
submit the exact unsigned body and wait for confirmation before treating a
transition as authoritative. `signAndSubmit` in shared already defines the
multi-party witness interface.

## Local checks

```bash
pnpm --filter @invoice-veil/shared build
pnpm --filter @invoice-veil/cardano-registry typecheck
pnpm --filter @invoice-veil/cardano-registry build
pnpm --filter @invoice-veil/cardano-registry test
```
