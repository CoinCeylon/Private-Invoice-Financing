# Cardano registry transactions and authenticated reads

The package implements the frozen `CardanoRegistry` transaction methods on
Cardano Preprod using the reviewed Aiken Plutus V3 script and Mesh 1.9.1.
`createCardanoRegistry` is the public factory. All transaction builders and the
frozen read-side methods (`awaitConfirmation`, `getEntry` and `listEvents`) are
implemented. `createDemoSigner` and `submit` remain fail closed while wallet
and live-submission work is pending. Constructing an unsigned transaction does
not change the registry state.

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
Plutus data. `queries.ts` holds the shared current and historical UTxO
authentication rules. `events.ts` reconstructs event history and lineages.
`confirmations.ts` implements bounded inclusion polling. `provider.ts`
implements the Preprod Blockfrost query and evaluation boundary. `registry.ts`
composes these pieces and builds a fresh Mesh transaction for every call. The
provider uses direct Blockfrost requests for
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

`getEntry` applies the same authentication and returns the decoded datum plus
the actual `<txId>#<outputIndex>` reference. A genuine absence returns `null`;
provider failure never does. Separate registrations of one invoice key can
create multiple live authenticated UTxOs because global key uniqueness is
outside the validator. Current-state lookup rejects that ambiguity instead of
choosing a record.

## Confirmations and event history

`awaitConfirmation` polls `/txs/{hash}` for at most the requested timeout (120
seconds by default). A 404 means not indexed yet, and timeout returns
`{ confirmed: false, slot: null }`. An included phase-2-valid transaction
returns its absolute slot; an included phase-2-invalid transaction returns
`script-rejected`. The frozen interface specifies no confirmation depth, so
this is an inclusion observation, not an irreversible-finality guarantee.

`listEvents(afterSlot)` anchors a complete address-history scan to the latest
observed block height, follows every Blockfrost page, deduplicates history rows,
and fetches transaction evidence with four-worker bounded concurrency. Read
requests have a 20-second timeout and up to three attempts for network errors,
rate limits and transient server errors. Backoff is bounded and honors
`Retry-After`. Permanent authentication errors and malformed JSON are not
retried.

Only confirmed, phase-2-valid transactions become events. Reconstruction
authenticates the policy token, full script address, inline input and successor
datums, exact permitted transition, script purpose and redeemer, registration
mint quantity, transaction CBOR hash, block position and block timestamp.
Collateral and reference inputs are excluded. Unrelated address traffic and
phase-2-invalid collateral transactions are ignored. Every spend must consume a
previously reconstructed live output reference, keeping duplicate invoice
registrations in independent lineages and detecting gaps or double spends.

Events are ordered by block height, transaction index and successor output
index, then filtered with the frozen exclusive slot cursor. A slot-only cursor
cannot identify a position within one slot; P2 must checkpoint only after
processing the complete returned slot group. Calls are stateless and can
reflect a later canonical-chain rollback. P2 owns durable checkpoints, replay
transactions, rollback recovery and database reconciliation.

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
`script-rejected`. The frozen error union has no dedicated ambiguity or history
integrity code, so `submit-failed` messages retain those distinctions. Live
wallet signing and submission remain unavailable.

The offline suite uses real Mesh CBOR and the bundled Scalus Plutus evaluator
for registration and every permitted transition. The Blockfrost adapter has
mocked HTTP tests. Funded Preprod evaluation, wallet witness collection,
network contention and exact production fee behavior still need verification.
Mocked Blockfrost tests are not live Preprod verification. External batches can
create event identity collisions under the frozen `(txId, kind)` replay key.
The builders issue one intended registry action per transaction. Historical
reads fail the whole scan on a collision; P2 must reconcile it manually. A
future public identity should use transaction ID plus successor output index.
[P3 security handoff](../../contracts/cardano/SECURITY.md) records the P2
indexing decision.

## P2 handoff

P2 supplies the canonical invoice key, buyer and supplier key hashes, and the
opaque P4 commitment for registration. Later builders take the invoice key and
any new commitment or lender key. P2 must authorize buyer identity through its
organization-to-key mapping, reserve invoice keys durably across processes,
and reconcile pending, timed-out and confirmed submissions. The builder's
existing-record lookup cannot enforce global uniqueness. P2 handles bank
settlement and uses the confirmed registry lender for payment instructions.
P2 must process every returned event in a slot before advancing its checkpoint
and replay a rollback window so canonical-chain changes can be reconciled. The
next submission phase must collect all business signatures plus the funding
witness and submit the exact unsigned body. `signAndSubmit` in shared already
defines the multi-party witness interface.

```ts
const entry = await registry.getEntry(invoiceKey); // null only for genuine absence
const events = await registry.listEvents(lastFullyProcessedSlot);
for (const event of events) {
  // Apply idempotently in ledger order. Advance the durable slot checkpoint
  // only after every event sharing that slot commits successfully.
}
const inclusion = await registry.awaitConfirmation(submittedTxId);
```

Provider transport, authentication, rate-limit exhaustion and malformed API
responses map to `provider-unavailable`. Authenticated but ambiguous or
internally inconsistent chain evidence maps to `submit-failed`. A missing
current entry returns `null`; a transaction absent until its polling deadline
returns an unconfirmed result.

## Local checks

```bash
pnpm --filter @invoice-veil/shared build
pnpm --filter @invoice-veil/cardano-registry typecheck
pnpm --filter @invoice-veil/cardano-registry build
pnpm --filter @invoice-veil/cardano-registry test
```

These checks are offline and use mocked HTTP plus actual Mesh serialization and
local Plutus evaluation. An optional live read-only Preprod check requires an
already approved Preprod Blockfrost project ID and known public transaction or
invoice identifiers. This phase performed no funded-wallet operation, signing,
submission or live-network acceptance test.
