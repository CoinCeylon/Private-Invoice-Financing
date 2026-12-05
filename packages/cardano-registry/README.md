# Cardano registry transactions and authenticated reads

The package implements the frozen `CardanoRegistry` transaction methods on
Cardano Preprod using the reviewed Aiken Plutus V3 script and Mesh 1.9.1.
`createCardanoRegistry` is the public factory. All transaction builders and the
frozen read-side methods (`awaitConfirmation`, `getEntry` and `listEvents`) are
implemented. `createDemoSigner` performs deterministic partial signing and
`submit` verifies, assembles and sends the signed transaction to Blockfrost.
Constructing or signing an unsigned transaction does not submit it or change
registry state.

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
composes these pieces and builds a fresh Mesh transaction for every call.
`wallet.ts` derives a testnet account and returns vkey-only partial witness
sets. `signing.ts` verifies and merges those witnesses without rebuilding the
transaction body. The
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

## Demo wallets and enterprise addresses

`createDemoSigner(mnemonic)` uses Mesh 1.9.1's headless `AppWallet` on network
ID 0. It derives account 0, external payment key 0 at
`m/1852'/1815'/0'/0/0`. The returned `keyHash` is the payment verification-key
hash and `address` is its testnet enterprise address. This exactly matches the
enterprise funding address derived by the transaction builders. Base addresses
from the same wallet are not queried for funding.

Signer creation is network-free. `sign(tx)` validates the transaction ID and
returns only a partial witness-set CBOR. Mnemonics and SDK errors containing
secret input are never included in diagnostics. These server-held wallets are
for the Preprod demo only; production custody and unrestricted signing APIs are
out of scope.

During submission, each public key is hashed and matched to the body-required
signers, and each Ed25519 signature is verified over the immutable transaction
body hash. Identical witnesses are deduplicated. Extra, conflicting, malformed,
cross-transaction or missing witnesses fail closed. External witness sets may
contain vkey witnesses only, so they cannot replace scripts, datums or
redeemers. Assembly checks the original transaction ID, final serialized size,
execution fee and minimum linear fee before submission.

## Developer-controlled Preprod setup

The following commands are explicit operations; none run during import, build,
tests or factory construction.

```bash
# Generates buyer, supplier and lender wallets once. Mnemonics are written to
# ignored .cardano-wallets/demo-wallets.json (directory 0700, file 0600).
pnpm --filter @invoice-veil/cardano-registry wallet:setup

export CARDANO_NETWORK=preprod
export BLOCKFROST_PROJECT_ID=preprod_your_project_id

# Read-only balances, usable UTxOs, protocol-derived fee/collateral bounds.
pnpm --filter @invoice-veil/cardano-registry wallet:readiness
```

The setup command refuses to overwrite an existing credential file and prints
only public key hashes and enterprise addresses. Alternatively configure the
existing `CARDANO_BUYER_MNEMONIC`, `CARDANO_SUPPLIER_MNEMONIC` and
`CARDANO_LENDER_A_MNEMONIC` variables through an approved secret store. Never
put funded-wallet mnemonics or the Blockfrost project ID in tracked files or
frontend configuration.

Request valueless test ADA for each printed enterprise address from the
[official Cardano testnet faucet](https://docs.cardano.org/cardano-testnets/tools/faucet),
selecting Preprod. A registry builder requires distinct funding and ADA-only
collateral UTxOs. If a faucet payment leaves exactly one UTxO, the following
explicit live command creates a protocol-sized self-output and change:

```bash
export CARDANO_LIVE_TEST=true
pnpm --filter @invoice-veil/cardano-registry wallet:prepare -- buyer
pnpm --filter @invoice-veil/cardano-registry wallet:prepare -- supplier
pnpm --filter @invoice-veil/cardano-registry wallet:prepare -- lender
```

Readiness derives a conservative maximum fee and collateral amount from the
current Preprod protocol parameters, plus the actual minimum ADA of an initial
registry output. The real builder and Blockfrost evaluator remain authoritative.
It reports a wallet ready only when a suitable collateral UTxO can be reserved
without consuming all usable funding.

## Submission and uncertainty

`submit(tx, witnessSets)` accepts the frozen witness-set representation. It
assembles the verified witnesses into the original Mesh transaction and sends
the raw CBOR once to Blockfrost Preprod `/tx/submit`. Provider acceptance returns
`{ txId, submittedAt }`; it is not confirmation and does not fabricate registry
state. The provider-returned ID must equal the locally derived body ID.

Authentication and rate-limit failures are `provider-unavailable`. Recognized
script, spent-input, and fee/collateral failures map to `script-rejected`,
`not-found`, and `insufficient-funds`. Other definite mempool rejections use
`submit-failed`. Network errors and server failures are ambiguous because the
provider may already have accepted the bytes; they use `submit-failed`, retain
the original transaction ID in `detail`, and are never retried automatically.
P2 must persist that ID before submission and reconcile it with
`awaitConfirmation`, `getEntry`, and `listEvents` before authorizing a
replacement.

## Opt-in live smoke test

After all three readiness entries report `ready: true`:

```bash
export CARDANO_NETWORK=preprod
export BLOCKFROST_PROJECT_ID=preprod_your_project_id
export CARDANO_LIVE_TEST=true
export CARDANO_CONFIRMATION_TIMEOUT_MS=120000
pnpm --filter @invoice-veil/cardano-registry preprod:smoke
```

The command verifies the reviewed blueprint, generates a unique synthetic key
and opaque commitment, registers it, confirms and authenticates `Available`,
pledges it with supplier+lender witnesses, confirms and authenticates
`Pledged`, checks both events, and asks the actual provider evaluator to reject
a second pledge. It never submits the known-invalid second pledge.

Sanitized resumable manifests are stored under `.cardano-wallets/runs`. They
contain public signer hashes, transaction IDs, fees, execution budgets, UTxO
references, states and events—but no mnemonics or project ID. Set
`CARDANO_SMOKE_MANIFEST` to an existing manifest inside that directory to
reconcile a pending run. A `submitting` or unconfirmed transaction is queried,
not automatically replaced or resubmitted.

## Errors and remaining work

Invalid public values, malformed UTxOs and ambiguous authenticated records use
`submit-failed`. Missing or spent records use `not-found`. Missing funding or
collateral uses `insufficient-funds`. Provider, cost-model and blueprint failures
use `provider-unavailable`. Recognized script evaluation failures use
`script-rejected`. The frozen error union has no dedicated ambiguity or history
integrity code, so `submit-failed` messages retain those distinctions.

The offline suite uses real Mesh CBOR and the bundled Scalus Plutus evaluator
for registration and every permitted transition. The Blockfrost adapter has
mocked HTTP tests. Local wallet witness collection and signed-CBOR assembly are
tested, but funded Preprod evaluation, network contention and exact live fee
behavior still need verification.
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
and replay a rollback window so canonical-chain changes can be reconciled. For
writes, P2 authenticates the request, validates its organization-to-key map,
reserves registrations durably, obtains the P4 commitment, builds once, collects
the exact required signers, persists the expected transaction ID, submits,
awaits inclusion, then authenticates state and applies events idempotently.
Mnemonic possession is not business authorization. Do not expose an unrestricted
server signing endpoint. `signAndSubmit` in shared implements the frozen
collection flow.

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

These checks are offline and use mocked HTTP, deterministic public fixture
mnemonics, actual Mesh serialization, Ed25519 verification and local Plutus
evaluation. They never submit to a real network. Phase 6 local implementation
does not constitute Preprod acceptance; the developer-controlled smoke command
must produce confirmed public transaction evidence before that status changes.
