# Cardano registry transactions and authenticated reads

## Phase 7.1 lifecycle acceptance (locally implemented; live acceptance pending)

`preprod:lifecycle` reuses the registry builders, reviewed blueprint, provider,
Ogmios evaluation, datum/redeemer encoders, minimum-ADA diagnostics, witness
assembly and authenticated state/history queries. It currently supports a fresh
registration, amendment, pledge and default. Closure, cancellation and concurrent
pledge acceptance remain future phases. Phase 6C is an accepted baseline; its
protected invoice is explicitly refused by this harness.

The version-1 `kind: lifecycle` manifest lives at an exclusively created
`.cardano-wallets/runs/lifecycle-*.json` path. It retains a random run ID, Preprod
network/provider, reviewed script address/hash/blueprint checksum, one invoice
key, two distinct opaque 32-byte synthetic commitments, public role hashes,
expected state/version/current UTxO, per-operation unsigned CBOR/transaction ID,
parameter fingerprint/plan hash, predecessor, status/attempt history,
superseded unexecuted plans, confirmation slots and verification results.
It contains no wallet secrets. Synthetic commitments are test data, not P4
production commitments or proof evidence. The fresh-key existence query does
not establish global invoice uniqueness.

Run the commands below from the repository root, with the existing Demeter and
Ogmios credentials already exported. Root `.env` is **not automatically loaded**;
do not source an empty `.env` placeholder over a shell-held credential. These
commands were checked with pnpm **12.21.0**; no `--` separator is needed.

```bash
export CARDANO_NETWORK=preprod CARDANO_PROVIDER=demeter CARDANO_EVALUATOR=ogmios
export CARDANO_LIVE_TEST=false
unset CARDANO_LIFECYCLE_MANIFEST
pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle plan register

# Retain the exact path printed above; review its unsigned plan and public context.
export CARDANO_LIFECYCLE_MANIFEST="$PWD/.cardano-wallets/runs/lifecycle-<printed-id>.json"

# Separate developer-approved LIVE action, after reviewing the registration plan:
CARDANO_LIVE_TEST=true pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle execute register --execute --approve-tx <registration-tx-id> --approve-plan <registration-plan-hash>
pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle verify register

# Only after registration verification succeeds:
pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle plan amend
# Separate developer-approved LIVE action, with the amendment's own approval:
CARDANO_LIVE_TEST=true pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle execute amend --execute --approve-tx <amendment-tx-id> --approve-plan <amendment-plan-hash>
pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle verify amend
pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle plan pledge
CARDANO_LIVE_TEST=true pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle execute pledge --execute --approve-tx <pledge-tx-id> --approve-plan <pledge-plan-hash>
pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle verify pledge
pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle plan default
CARDANO_LIVE_TEST=true pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle execute default --execute --approve-tx <default-tx-id> --approve-plan <default-plan-hash>
pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle verify default
pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle status
```

Replace angle-bracket placeholders before running. `status` reconciles the most
advanced planned operation; it and `verify` may update local confirmation
evidence but cannot submit. Initial planning reads the existing demo wallets
only to derive public identities; subsequent planning and verification use the
manifest. Execution loads signers only after approvals and current-ledger checks.

Registration acceptance requires Available/version 0, no lender, the original
commitment, exact invoice NFT mint, buyer authorization, current funding and
collateral, balanced value, minimum ADA, fee/size/budget checks and genuine
Ogmios evaluation of the exact body. Amendment requires the authenticated,
confirmed registration UTxO, buyer plus supplier, Available/version 1, the
replacement commitment, unchanged identities/no lender, no mint/burn and
preserved assets. It reuses the existing builder's minimum-ADA correction.
Final signed fees, signatures, body identity and size use existing witness
assembly checks. Confirmation requires indexed `valid_contract=true`, approved
body identity, consumed predecessor, one authenticated current successor,
minimum ADA and actual `registry.listEvents()` history (`registered`, `amended`)
with transaction/slot/datum and exclusive cursor checks.

Pledge requires the confirmed amended Available v1 record and uses the
manifest lender identity; supplier and lender sign. It preserves commitment,
participants and version 1 while setting Pledged/lender. Default requires the
confirmed pledge and lender signature; it changes only state to Defaulted and
also preserves version 1. Contractual deadlines and business authorization
remain integration requirements; this transition does not establish them.

Every manifest operation is locked across reading, validation and writing.
Updates use fsynced temporary files and atomic replacement; initial creation
refuses existing files. Approval binds operation, run, commitments, identities,
predecessor, protocol parameters and exact unsigned transaction. A stale
**unattempted** plan may be regenerated with `plan register` or `plan amend`
while retaining the manifest; review the new hash/ID. Execution never rebuilds.
Durable `intent` is written before the single submission POST. `intent`,
`submitted`, `ambiguous` and `confirmed` operations cannot execute or replan.
After a timeout, use `status`/`verify` on the same run. A missing transaction is
not permission to retry. A crash may leave a `.lock`: preserve it and the run
until the process and exact transaction have been investigated; there is no
automatic unlock or recovery/resubmission command. Do not copy, edit or delete
attempted manifests to bypass this guard. Separate runs sharing a wallet may
select the same funds; execute sequentially and regenerate stale unattempted plans.

Offline acceptance reuses Aiken's transition matrix, signer omission, field
mutation and token tests, plus existing Scalus builder/signing/history tests.
`lifecycle.test.ts` exercises read-only planning, confirmation/cursor checks,
current minimum ADA, exact approval binding, stale inputs before signing,
durable intent/ambiguous no-retry behavior, file locking and protected-invoice
rejection. Its Ogmios-labelled provider is an offline Scalus fixture, not live
Ogmios evidence. Live registration planning and both live confirmations remain
developer-controlled; no live transaction was signed or submitted during implementation.

The package implements the frozen `CardanoRegistry` transaction methods on
Cardano Preprod using the reviewed Aiken Plutus V3 script and Mesh 1.9.1.
`createCardanoRegistry` is the public factory. All transaction builders and the
frozen read-side methods (`awaitConfirmation`, `getEntry` and `listEvents`) are
implemented. `createDemoSigner` performs deterministic partial signing and
`submit` verifies, assembles and sends the signed transaction to the configured
Blockfrost-compatible provider.
Constructing or signing an unsigned transaction does not submit it or change
registry state.

> **Provider migration (5 December 2026):** Blockfrost announced that its
> Preprod service closes on 30 December 2026. Demeter's Blockfrost port is the
> recommended replacement for new Preprod testing. Legacy Blockfrost remains
> supported during migration. See the [Blockfrost announcement](https://blog.blockfrost.io/blockfrost-is-shutting-down/)
> and [Demeter Blockfrost documentation](https://demeter.run/docs/blockfrost).

## Configuration and script

```ts
import { createCardanoRegistry } from "@invoice-veil/cardano-registry";

const registry = createCardanoRegistry({
  network: "preprod",
  blockfrostProjectId: process.env.BLOCKFROST_PROJECT_ID!,
});
```

This frozen factory remains the legacy Blockfrost boundary and its project ID
must identify a Preprod Blockfrost project. The live developer tooling uses an
internal provider selector instead:

```dotenv
CARDANO_NETWORK=preprod
CARDANO_PROVIDER=demeter
DEMETER_BASE_URL=https://cardano-preprod.blockfrost-m1.demeter.run/api/v0
DEMETER_API_KEY=your_opaque_demeter_port_key
# Leave empty for the backward-compatible provider evaluator; set to ogmios to use Ogmios V7.
CARDANO_EVALUATOR=ogmios
OGMIOS_URL=https://cardano-preprod-v7.ogmios-m1.dmtr.host
OGMIOS_API_KEY=your_opaque_ogmios_port_key
# BLOCKFROST_PROJECT_ID=preprod_legacy_key # with CARDANO_PROVIDER=blockfrost
```

Selection is mandatory; credentials are never cross-used and there is no
fallback. `CARDANO_EVALUATOR` is optional: when empty, the existing evaluator
for the selected query provider is retained; when set to `ogmios`, the
independent Ogmios V7 adapter handles evaluation only. There is no automatic
fallback between evaluators. Demeter keys do not need a `preprod` prefix. The selector performs no
network request until an operation starts, then verifies `/genesis` reports
Preprod network magic `1`; the key, not merely the hostname, determines the
network served by Demeter. The factory loads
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

For a non-mutating provider check using the actual adapter (latest block,
Preprod network-magic gate, protocol parameters and Plutus V3 cost-model
availability), run:

```bash
pnpm --filter @invoice-veil/cardano-registry provider:verify
```

This command does not load wallet credentials, request funds, build a
transaction or submit anything.

To exercise the live evaluator without signing or submitting, build one
synthetic registration from the existing wallet identities and current
provider UTxOs/parameters:

```bash
pnpm --filter @invoice-veil/cardano-registry provider:evaluate
```

This command performs a read-only provider evaluation and does not create a
run manifest. It requires the three existing demo-wallet credentials and a
configured Preprod provider, but never prints them. Do not use the smoke
command to repeat an unresolved registration until its original transaction
ID has been reconciled with read-only queries.

The live script does not automatically load the repository root `.env`; it
uses variables already present in the process environment. If using the local
file, load it before setting any shell-held secrets, then export the secret
afterward so an empty placeholder cannot overwrite it:

```bash
set -a
source .env
set +a
export DEMETER_API_KEY='your-secret-from-an-approved-secret-store'
pnpm --filter @invoice-veil/cardano-registry provider:verify
```

Alternatively export the required variables directly. Do not source `.env`
after exporting a credential.

To select the independent Ogmios V7 evaluator for a read-only verification,
set it explicitly and keep its credential separate from the Demeter key:

```bash
export CARDANO_EVALUATOR=ogmios
export OGMIOS_URL=https://cardano-preprod-v7.ogmios-m1.dmtr.host
export OGMIOS_API_KEY='your-ogmios-secret-from-an-approved-secret-store'
pnpm --filter @invoice-veil/cardano-registry provider:verify
pnpm --filter @invoice-veil/cardano-registry provider:evaluate
```

## Internal modules

`blueprint.ts` verifies script identity. `encoding.ts` serializes and decodes
Plutus data. `queries.ts` holds the shared current and historical UTxO
authentication rules. `events.ts` reconstructs event history and lineages.
`confirmations.ts` implements bounded inclusion polling. `provider.ts`
implements the Preprod Blockfrost-compatible query and evaluation boundary.
`registry.ts`
composes these pieces and builds a fresh Mesh transaction for every call.
`wallet.ts` derives a testnet account and returns vkey-only partial witness
sets. `signing.ts` verifies and merges those witnesses without rebuilding the
transaction body. The
provider uses direct HTTP requests for
address UTxOs because the installed Mesh provider converts address-query
failures into empty arrays. Returning an empty array on a provider failure could
incorrectly authorize registration.

## Provider compatibility

Both transports use the same response validation and registry semantics.
Demeter direct calls use the verified `project_id` header against
`https://cardano-preprod.blockfrost-m1.demeter.run/api/v0/`; the credential is
never embedded in a URL. The base URL is configurable but restricted to the
approved HTTPS Preprod Demeter hosts and is normalized to one `/api/v0/` prefix.
Mesh 1.9.1 was inspected: its custom-URL constructor
sets only an Axios base URL and cannot set a provider key header, which is why
the package keeps its existing direct transport. This also avoids exposing the
complete credential-bearing URL described for Mesh interoperability.

| Package operation | Endpoint | Demeter status and notes |
| --- | --- | --- |
| Latest block | `GET /blocks/latest` | Supported; anchors history. |
| Protocol parameters | `GET /epochs/latest/parameters` | Supported, including Plutus V3 cost-model fields. |
| Address UTxOs | `GET /addresses/{address}/utxos` | Supported and fully paginated. |
| Asset-specific UTxOs | `GET /addresses/{address}/utxos/{asset}` | Supported and fully paginated. |
| Address history | `GET /addresses/{address}/transactions` | Supported with ascending order, page/count and block-height anchor; changing pages fail closed. |
| Transaction details | `GET /txs/{hash}` | Supported; a fresh submission may remain absent while indexing catches up. |
| Inputs and outputs | `GET /txs/{hash}/utxos` | Supported; collateral and reference flags are authenticated where supplied. |
| Inline/redeemer data | `GET /scripts/datum/{hash}/cbor`, `GET /txs/{hash}/redeemers` | Supported; historical completeness depends on retained indexed history. Missing evidence is never fabricated. |
| Transaction CBOR | `GET /txs/{hash}/cbor` | Supported and hash-checked by the event indexer. |
| Evaluation | `POST /utils/txs/evaluate` | Demeter sends the unquoted transaction CBOR hex body with `Content-Type: application/cbor`; the response maps direct or nested spend/mint budgets. The documented endpoint does not accept an additional UTxO set, so inputs are resolved from the transaction. Counts as ten requests. |
| Evaluation (legacy Blockfrost) | `POST /utils/txs/evaluate/utxos` | Blockfrost compatibility remains on the JSON endpoint with the empty additional-UTxO set. |
| Submission | `POST /tx/submit` | Supported as raw `application/cbor`; returned ID must match the local body ID. |

When `CARDANO_EVALUATOR=ogmios`, the query and submission provider remains
Demeter Blockfrost while Ogmios V7 is used only for `evaluateTransaction` over
HTTP JSON-RPC. The adapter verifies the Ogmios request ID, method, response
shape, Preprod Shelley `networkMagic`, and current tip. Confirmed ledger inputs
are resolved by Ogmios; unknown or spent inputs fail explicitly rather than
being replaced with fabricated additional UTxOs. Ogmios requests are queued
sequentially for the free-tier one-connection limit and retry only bounded
transient transport failures.

Demeter documents short shared caches: address and latest-epoch responses can
lag by about 20 seconds, while transactions, scripts and assets can lag by a
few minutes. A transaction 404 is therefore pending during the bounded
confirmation window, not definitive failure. The unsupported Demeter mempool,
metrics, IPFS, NutLink and webhook surfaces are not used by this package.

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
observed block height, follows every provider page, deduplicates history rows,
and fetches transaction evidence with four-worker bounded concurrency. Read
requests have a 20-second timeout and up to three attempts for network errors,
rate limits and transient server errors. Backoff is bounded and honors
`Retry-After` when present. Demeter's empty 429 without that header uses
bounded exponential backoff. Its shared pacing queue constrains request starts
to the free-tier rate and weights evaluation as ten requests, so the event
indexer's four workers cannot bypass the limit. Permanent authentication
errors and malformed JSON are not retried.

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
export CARDANO_PROVIDER=demeter
export DEMETER_BASE_URL=https://cardano-preprod.blockfrost-m1.demeter.run/api/v0
export DEMETER_API_KEY=your_opaque_demeter_port_key

# Read-only balances, usable UTxOs, protocol-derived fee/collateral bounds.
pnpm --filter @invoice-veil/cardano-registry wallet:readiness
```

When the buyer is funded but the supplier and lender are not, the distribution
utility creates a sanitized plan using current protocol parameters. The
default plan sends 90 ADA funding plus 10 ADA collateral to each recipient and
10 ADA collateral back to the buyer; the remaining buyer balance is change.
Planning never signs or submits:

```bash
pnpm --filter @invoice-veil/cardano-registry wallet:distribute
```

The plan uses only the buyer's ADA-only key-controlled UTxOs, preserves other
assets and registry/script UTxOs, checks current minimum ADA, collateral and
transaction-size bounds, and stores a credential-free manifest under
`.cardano-wallets/runs`. If wallets are already ready it exits without making
a transfer. A pending manifest must be resumed rather than duplicated.

Execution is separately authorized and must be developer-controlled:

```bash
CARDANO_LIVE_TEST=true \
pnpm --filter @invoice-veil/cardano-registry wallet:distribute -- --execute
```

The buyer is the only signer. The manifest is marked `submitting` before the
single POST, and ambiguous outcomes are reconciled using the original
transaction ID:

```bash
CARDANO_LIVE_TEST=true \
pnpm --filter @invoice-veil/cardano-registry wallet:distribute -- \
  --execute --resume .cardano-wallets/runs/distribution-<timestamp>.json
```

After confirmation the tool verifies all five expected outputs and reruns
wallet readiness. It never retries an uncertain submission or switches
providers. No distribution command was executed during this phase.

The developer can independently rerun the read-only readiness report afterward:

```bash
pnpm --filter @invoice-veil/cardano-registry wallet:readiness
```

The setup command refuses to overwrite an existing credential file and prints
only public key hashes and enterprise addresses. Alternatively configure the
existing `CARDANO_BUYER_MNEMONIC`, `CARDANO_SUPPLIER_MNEMONIC` and
`CARDANO_LENDER_A_MNEMONIC` variables through an approved secret store. Never
put funded-wallet mnemonics or provider credentials in tracked files or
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
registry output. The real builder and configured provider evaluator remain
authoritative.
It reports a wallet ready only when a suitable collateral UTxO can be reserved
without consuming all usable funding.

## Submission and uncertainty

`submit(tx, witnessSets)` accepts the frozen witness-set representation. It
assembles the verified witnesses into the original Mesh transaction and sends
the raw CBOR once to the selected Preprod `/tx/submit`. Provider acceptance returns
`{ txId, submittedAt }`; it is not confirmation and does not fabricate registry
state. The provider-returned ID must equal the locally derived body ID.

Authentication and rate-limit failures are `provider-unavailable`. Only
structured phase-2 execution evidence maps to `script-rejected`; validation
tag mismatches, missing scripts/cost models/redeemers and missing signatures
remain provider or authorization failures. Spent-input and fee/collateral
failures map to `not-found` and `insufficient-funds`. Other definite mempool
rejections use `submit-failed`. Network errors, HTTP 408 and server failures
are ambiguous because the provider may already have accepted the bytes; they
use `submit-failed`, retain the original transaction ID in `detail`, and are
never retried automatically. Submission diagnostics include only bounded
provider/status/category/outcome context and sanitized detail.
P2 must persist that ID before submission and reconcile it with
`awaitConfirmation`, `getEntry`, and `listEvents` before authorizing a
replacement.

## Opt-in live smoke test

Phase 6B funding distribution has been confirmed by the developer. Phase 6C
then exposed a Demeter evaluator incompatibility during the live smoke path;
the current Phase 6C.1, 6C.2 and 6C.3 adapters are covered offline, while a
fresh read-only provider/evaluator check remains the next live verification.
The existing smoke manifest records a confirmed registration and a recorded
pledge submission attempt without pledge confirmation. Preserve it and
reconcile it through read-only queries; do not create a replacement
registration or automatically resubmit the pledge.

After all three readiness entries report `ready: true`:

```bash
export CARDANO_NETWORK=preprod
export CARDANO_PROVIDER=demeter
export DEMETER_BASE_URL=https://cardano-preprod.blockfrost-m1.demeter.run/api/v0
export DEMETER_API_KEY=your_opaque_demeter_port_key
export CARDANO_LIVE_TEST=true
export CARDANO_CONFIRMATION_TIMEOUT_MS=120000
pnpm --filter @invoice-veil/cardano-registry preprod:smoke
```

The command verifies the reviewed blueprint, generates a unique synthetic key
and opaque commitment, registers it, confirms and authenticates `Available`,
pledges it with supplier+lender witnesses, confirms and authenticates
`Pledged`, checks both events, and asks the actual provider evaluator to reject
a second pledge. It never submits the known-invalid second pledge.

For a recorded pledge attempt, use the read-only diagnostic instead of smoke:

```bash
export CARDANO_SMOKE_MANIFEST=.cardano-wallets/runs/<recorded-run>.json
pnpm --filter @invoice-veil/cardano-registry preprod:diagnose-pledge
```

The diagnostic decodes the exact recorded unsigned CBOR, checks its local body
hash against the recorded ID, reports inputs/reference/collateral overlap,
fee, validity, redeemers and encoded budgets, fetches current input evidence,
decodes native assets and inline datums, calculates trusted serialized-output
minimum ADA, re-evaluates through the selected evaluator, and compares current
registry state. It also builds a fresh unsigned pledge preview for comparison;
this preview is never signed or submitted. It never funds, creates a replacement
transaction or writes the manifest. A provider 404 is not proof that an
ambiguous submission was rejected; wait for the bounded
confirmation/reconciliation result.

The builder preserves all existing registry assets and lovelace, but raises the
registry output to the greater of its existing lovelace and the current
serialized-output minimum required by the network parameters. This matters for
pledge and other datum-changing spends because the lender field increases the
inline datum size. The top-up is balanced from the authorized funding inputs;
the validator and state transitions are unchanged.

Smoke recovery keeps registration and pledge status independently. A confirmed
pledge is idempotently skipped. A pledge ID without confirmation is treated as
ambiguous and only the original transaction is reconciled. Building or
submitting a replacement requires an explicit operator recovery decision after
the diagnostic establishes that the original cannot confirm.

### Phase 6C.5 controlled recovery

`preprod:recover-pledge` is plan-only by default. It verifies the recorded
manifest identity, confirmed registration, unchanged Available UTxO, exact
original pledge body, positive serialized-output minimum-ADA shortfall and
current input/collateral evidence. It then builds and evaluates a corrected
unsigned pledge and writes a separate ignored recovery plan without rewriting
the original manifest. The current provider has no mempool query, so the plan
records that status as unsupported and requires a final operator check before
execution.

```bash
CARDANO_SMOKE_MANIFEST=.cardano-wallets/runs/<recorded-manifest>.json \
pnpm --filter @invoice-veil/cardano-registry preprod:recover-pledge
```

Only an explicit, separately approved execution may sign and submit. It
requires `CARDANO_LIVE_TEST=true`, `-- --execute`, the exact replacement ID and
plan hash from the plan, revalidates the UTxO and unsigned body, signs with the
existing supplier/lender wallets, submits once, and records a separate journal.
This execution path was not run in Phase 6C.5. Ambiguous submission is journaled
and never automatically retried; the existing smoke flow's second pledge is
read-only and accepted only for structured `script-rejected` evidence.

### Phase 6C.6 live verification

The 6C.6.1 correction carries correlated HTTP 200/400 Ogmios 3010/3012
evidence separately from diagnostic text and correlates its spend index with
the decoded transaction inputs. The original evaluator exception is captured
at the evaluation boundary. Reports distinguish this evidence from proof of a
particular validator predicate. Acceptance requires correlated rejection,
independently checked transaction context, unchanged authenticated state and
historical events. Empty traces do not automatically fail acceptance. The exact
runtime predicate is not claimed to have been observed.

Mesh's provisional body contains a 1000 ADA placeholder fee and dummy change.
For this diagnostic only, these are replaced with a conservative protocol fee
and change computed from actual selected inputs. The actual on-chain datum,
script, redeemer and signers are preserved. This balanced unsigned body is
the body sent to Ogmios and independently checked. It is never submitted.
The controlled offline comparison uses the same reviewed compiled validator:
Available-to-Pledged succeeds; Pledged-to-Pledged fails. Synthetic inputs
are confined to tests. Re-run the live verifier to verify this revised body.

After the developer confirms the recovery journal, the standalone verifier
reconciles the confirmed registration and replacement pledge, authenticates the
current Pledged UTxO and minimum ADA, then constructs a second pledge against
that current UTxO. It requires the transaction to reach the configured Ogmios
evaluator and accepts only structured phase-2 validator evidence; missing-input,
collateral, funding, authentication, rate-limit, timeout and generic provider
errors fail closed. The transaction is never signed or submitted.

```bash
export CARDANO_LIVE_TEST=false
export CARDANO_SMOKE_MANIFEST=.cardano-wallets/runs/<recorded-manifest>.json
export CARDANO_RECOVERY_PLAN=.cardano-wallets/runs/<confirmed-recovery-plan>.json
pnpm --filter @invoice-veil/cardano-registry preprod:verify-pledge
```

The command separately verifies exactly one registration and one confirmed
pledge event for the invoice, their slot ordering, absence of events for the
failed original and second-pledge evaluation, and exclusive-cursor behavior
after the registration slot. These checks do not establish global invoice-key
uniqueness across separately registered tokens; that remains an indexing and
application-level responsibility.

The developer has confirmed the corrected replacement on Preprod: the
registration is valid and confirmed, and the replacement pledge is valid with
a 4,076-byte signed body, a 1,913,640-lovelace registry output, one registry
token, no mint/burn, the expected lender and the original commitment. The
133,610-lovelace minimum-ADA defect was corrected without changing the
validator or frozen interfaces. Full standalone second-pledge and event
verification remains an explicit read-only command, not an automatic smoke
step.

Sanitized resumable manifests are stored under `.cardano-wallets/runs`. They
contain public signer hashes, transaction IDs, fees, execution budgets, UTxO
references, states, events and provider name—but no mnemonic or API key. A
resume refuses a provider mismatch, preventing an automatic switch during an
uncertain submission. Set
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
for registration and every permitted transition. The Blockfrost-compatible
adapters have
mocked HTTP tests. Local wallet witness collection and signed-CBOR assembly are
tested, but funded Preprod evaluation, network contention and exact live fee
behavior still need verification.
Mocked provider tests are not live Preprod verification. External batches can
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

Provider choice must be explicit in P2 server configuration. The frozen
`createCardanoRegistry` configuration remains the legacy Blockfrost factory;
the current Demeter selector is internal to P3 live tooling, so P2 should not
switch `CHAIN_MODE=real` to Demeter until an additive public configuration
factory is approved. The smallest backward-compatible proposal is:

```ts
export interface CardanoProviderConfig {
  network: "preprod";
  provider: "demeter" | "blockfrost";
  credential: string;
  baseUrl?: string;
}

export function createCardanoRegistryWithProvider(
  config: CardanoProviderConfig,
): CardanoRegistry;
```

It would be an additive export; the existing `createCardanoRegistry({ network,
blockfrostProjectId })` signature remains unchanged. P2 should pass
`{ network: "preprod", provider: "demeter", credential:
process.env.DEMETER_API_KEY!, baseUrl: process.env.DEMETER_BASE_URL }` only
after team approval. Provider transport, authentication, rate-limit exhaustion
and malformed API responses map to `provider-unavailable`. Authenticated but ambiguous or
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
evaluation. They never submit to a real network. Phase 6.1 local implementation
does not constitute Demeter Preprod acceptance; the developer-controlled smoke command
must produce confirmed public transaction evidence before that status changes.

To obtain a Demeter key, create a Blockfrost port in the
[Demeter Console](https://console.demeter.run), select `cardano-preprod`, and
copy its API key to an untracked secret store. New ports can start on the free
tier; qualifying public projects can follow the
[free-tier enrollment guidance](https://demeter.run/free-tier). Never place the
key in a frontend variable, log, exception, manifest, snapshot or tracked file.

## Phase 7.2.1 — Demeter rate limits

The existing weighted scheduler now defaults to 3 units/second (334 ms per
unit). Configure `DEMETER_REQUEST_UNITS_PER_SECOND` (0.1–5),
`DEMETER_READ_ATTEMPTS` (1–5, default 3), and `DEMETER_READ_TIMEOUT_MS`
(1–300000, default 180000). Explicit caller deadlines still apply. Queue
capacity is 128. Ogmios remains separate; Blockfrost evaluation retains weight
10. Submission is never retried. Do not resubmit the existing pledge.

A 429 extends a provider-instance-wide cooldown. Retry-After is honored when
supplied; otherwise delays start at 60 seconds, grow to 120 seconds, and add
up to five seconds of jitter. Requests stop at their deadline or attempt
limit. Other processes sharing a port and daily quotas can still cause 429s.
See https://demeter.run/docs/blockfrost for the port window limits.

Validated datum CBOR is cached by its Plutus data hash, with 256 entries and
at most 128 in-flight distinct datum requests. Concurrent requests share the
same validation. Failed or mismatched evidence is not cached. This cache is
in-process and provider-instance scoped; it stores no inclusion or mutable
ledger facts. Current UTxOs, protocol parameters, block metadata and history
remain fresh. Genesis retains its existing validated session deduplication.
History reconstruction, pagination and exclusive cursor checks are unchanged.
A failed verification does not persist partial acceptance or alter submission
evidence. Verification must complete before the operation becomes confirmed.

The mocked repeated-redeemer scenario uses four redeemer-list reads: datum
requests decrease from four in the previous implementation to one (total GETs
including genesis: nine to six). This is a component request-count comparison,
not a measured full live lifecycle benchmark. No persistent cache was added.

To reconcile the submitted pledge, with existing credentials exported:

```bash
export CARDANO_NETWORK=preprod CARDANO_PROVIDER=demeter CARDANO_EVALUATOR=ogmios
export CARDANO_LIVE_TEST=false
export CARDANO_LIFECYCLE_MANIFEST="$PWD/.cardano-wallets/runs/lifecycle-a57d943345ec4515785d4af267ad99f3.json"
pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle verify pledge
```

No live verification or submission was run during this implementation.

## Phase 7.3 closure acceptance

The same lifecycle CLI now supports `close` after a confirmed Pledged or
Defaulted predecessor. It uses the existing `registry.close` builder and
lender-only authorization, preserves the actual current commitment and version,
and retains the singleton registry token in a terminal Closed output. An
unresolved amendment blocks pledge; an unresolved default blocks direct closure.
The verified historical sequence depends on the chosen run, and actual chain
history is reconstructed before local confirmation is recorded. The reviewed
validator rejects every attempt to spend Closed (Aiken
`terminal_state_cannot_transition` and `audit_exact_spending_state_matrix`).
Closure records registry state; financial settlement and repayment evidence
remain P2/P4 integration requirements. Neither live scenario was executed here.

For Scenario A, use the existing confirmed Defaulted run. Export existing
Demeter and Ogmios credentials before these commands; root `.env` is not loaded
automatically. Review the plan's exact ID and hash before the separate
execution action:

```bash
export CARDANO_NETWORK=preprod CARDANO_PROVIDER=demeter CARDANO_EVALUATOR=ogmios
export CARDANO_LIVE_TEST=false
export CARDANO_LIFECYCLE_MANIFEST="$PWD/.cardano-wallets/runs/lifecycle-a57d943345ec4515785d4af267ad99f3.json"
pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle plan close
CARDANO_LIVE_TEST=true pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle execute close --execute --approve-tx <reviewed-close-tx-id> --approve-plan <reviewed-close-plan-hash>
pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle verify close
pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle status
```

For Scenario B, wait until Scenario A is reconciled. Clear the manifest variable
so `plan register` creates a new, independent `lifecycle-*.json` file. Record
the printed path and use it for every subsequent command. The existing funded
buyer, supplier and lender wallets are reused; no new wallet setup is needed:

```bash
export CARDANO_NETWORK=preprod CARDANO_PROVIDER=demeter CARDANO_EVALUATOR=ogmios
export CARDANO_LIVE_TEST=false
unset CARDANO_LIFECYCLE_MANIFEST
pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle plan register
export CARDANO_LIFECYCLE_MANIFEST="$PWD/.cardano-wallets/runs/lifecycle-<printed-id>.json"
CARDANO_LIVE_TEST=true pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle execute register --execute --approve-tx <reviewed-register-tx-id> --approve-plan <reviewed-register-plan-hash>
pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle verify register
pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle plan pledge
CARDANO_LIVE_TEST=true pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle execute pledge --execute --approve-tx <reviewed-pledge-tx-id> --approve-plan <reviewed-pledge-plan-hash>
pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle verify pledge
pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle plan close
CARDANO_LIVE_TEST=true pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle execute close --execute --approve-tx <reviewed-close-tx-id> --approve-plan <reviewed-close-plan-hash>
pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle verify close
pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle status
```

Each execution needs its own reviewed transaction ID and plan hash. Do not
retry `intent`, `submitted`, `ambiguous` or `confirmed` operations. Use read-only
verification/status to reconcile the same approved transaction. Scenario B
expects registered → pledged → closed, with version 0 throughout; Scenario A
expects registered → amended → pledged → defaulted → closed, with version 1
at closure. Local tests cover both paths; live acceptance remains pending.

## Phase 7.4 cancellation acceptance

`cancel` uses the existing Cancel builder and lifecycle approval, signing,
submission-intent, locking and verification functions. It accepts only the
current authenticated Available output after verified registration or amendment.
An unresolved amendment or any pledge/default/closure plan blocks cancellation.
The successor preserves the current commitment, version, invoice identity,
buyer and supplier, holds no lender, and retains exactly one registry token and
minimum ADA. Buyer and supplier authorize the transaction. Cancelled is a
terminal registry output, not a refund or token redemption. The reviewed Aiken
`cancel_requires_buyer_and_supplier`, `cancel_rejects_pledged_source`,
`terminal_state_cannot_transition` and `audit_exact_spending_state_matrix`
tests cover signature, invalid predecessor and terminal rules at the validator
boundary. CLI guards are separate from that on-chain enforcement.

Phase 7.3 Scenario A and B closures were live verified by the developer. For
Phase 7.4, use a fresh separate manifest and the existing funded demo wallets.
Export existing Demeter and Ogmios credentials before starting; the root `.env`
is not automatically loaded. Run from the repository root with pnpm 12.21.0:

```bash
export CARDANO_NETWORK=preprod CARDANO_PROVIDER=demeter CARDANO_EVALUATOR=ogmios
export CARDANO_LIVE_TEST=false
unset CARDANO_LIFECYCLE_MANIFEST
pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle plan register
# Replace <printed-id> with the new manifest filename from the plan output.
export CARDANO_LIFECYCLE_MANIFEST="$PWD/.cardano-wallets/runs/lifecycle-<printed-id>.json"
# Review the exact registration transaction ID and plan hash before approval.
CARDANO_LIVE_TEST=true pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle execute register --execute --approve-tx <reviewed-register-tx-id> --approve-plan <reviewed-register-plan-hash>
pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle verify register
pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle plan cancel
# Review the distinct cancellation transaction ID and plan hash before approval.
CARDANO_LIVE_TEST=true pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle execute cancel --execute --approve-tx <reviewed-cancel-tx-id> --approve-plan <reviewed-cancel-plan-hash>
CARDANO_LIVE_TEST=false pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle verify cancel
pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle status
```

The acceptance history is registered → cancelled, with Available v0 becoming
Cancelled v0. A separately amended Available v1 can also become Cancelled v1.
Verification requires the indexed valid transaction, consumed predecessor,
authenticated terminal output, singleton token, minimum ADA and complete actual
history. A missing or rate-limited verification response never authorizes
resubmission; reconcile the same approved transaction. Phase 7.4 live
confirmation remains pending.

## Phase 7.5 competing pledge acceptance

The `contest prepare` command requires a new run with verified registration
and a normal **planned** pledge. It evaluates two unsigned pledge candidates
against the same authenticated Available UTxO: the normal manifest lender and
the already funded buyer wallet as a distinct proposed lender. The buyer is
only a proposed lender in the diagnostic candidate. The normal manifest plan
is the only executable candidate; its approval hash and operation status remain
unchanged. An exclusively created, ignored `lifecycle-<id>-contest.json` artifact
holds the alternate unsigned body, identities, predecessor and evaluation
result. The alternate has no CLI signing or submission path. Keep that file
alongside the run for later read-only checks.

From the repository root, with existing provider credentials exported:

```bash
export CARDANO_NETWORK=preprod CARDANO_PROVIDER=demeter CARDANO_EVALUATOR=ogmios
export CARDANO_LIVE_TEST=false
unset CARDANO_LIFECYCLE_MANIFEST
pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle plan register
export CARDANO_LIFECYCLE_MANIFEST="$PWD/.cardano-wallets/runs/lifecycle-<printed-id>.json"
CARDANO_LIVE_TEST=true pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle execute register --execute --approve-tx <reviewed-register-tx-id> --approve-plan <reviewed-register-plan-hash>
pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle verify register
pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle plan pledge
pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle contest prepare
# Inspect the two transaction IDs, lender identities, shared predecessor and
# evaluation in the printed output and the -contest.json diagnostic artifact.
CARDANO_LIVE_TEST=true pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle execute pledge --execute --approve-tx <reviewed-primary-pledge-tx-id> --approve-plan <reviewed-primary-pledge-plan-hash>
pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle verify pledge
pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle contest check
```

`contest check` confirms the winning Pledged output and actual registered →
pledged history, verifies the unsigned alternate transaction was not indexed,
checks that its exact old registry input is stale, and evaluates a new second
pledge against the Pledged output to require script rejection. It never signs
or submits the alternate. A missing confirmation or rate-limited query is an
incomplete check, not permission to retry. The resulting Pledged output should
be retained as security evidence.

The offline test independently evaluates both original candidates with
Scalus, then **simulates** ledger consumption in both possible winner orders.
It demonstrates the loser fails current-input checks after the shared UTxO is
spent. The reviewed Aiken transition tests and Phase 6C live evidence cover
sequential second-pledge rejection. Controlled live winner/stale-loser testing
is not simultaneous network submission and does not prove a two-wallet network
race. Local file locking only serializes processes sharing that file. The
ledger's single-consumption rule protects one UTxO; global invoice uniqueness
and distributed reservations are separate P2 duties. P2 must establish
canonical invoice identity, database uniqueness, durable financing reservations,
idempotency, distributed concurrency control, submission reconciliation and
rollback-aware event processing.

Phase 7.4 Register → Cancel has been live verified in the supplied Scenario C
manifest. Phase 7.5 live acceptance remains developer controlled and pending.

## Phase 7.6 security acceptance

Phase 7.5 is developer reported live verified: Scenario D retains the confirmed
Pledged output, the original competitor is stale, and a second pledge was
script-rejected with registered → pledged history. Its contest artifact and all
prior confirmed manifests are preserved.

The read-only `security check` command operates on Scenario D. For Default and
Close it builds a valid unsigned control with the existing builder, checks
current authenticated inputs, minimum ADA, value/token conservation, reviewed
script, redeemer pointer, fees and required signers, then evaluates the control.
It constructs the unauthorized candidate by replacing only the script-visible
required lender with the buyer key. Restoring that field must reproduce the
control CBOR exactly and candidate size must be unchanged. Omitting a witness
alone is not used as authorization evidence. An evaluator `script-rejected`
outcome is required. Provider failures remain incomplete acceptance; unexpected
success fails the sequence. Every accepted case re-queries unchanged current
state. No signing, submission, execution approval or manifest update is exposed.

Run from the repository root with existing provider credentials exported:

```bash
export CARDANO_NETWORK=preprod CARDANO_PROVIDER=demeter CARDANO_EVALUATOR=ogmios
export CARDANO_LIVE_TEST=false
export CARDANO_LIFECYCLE_MANIFEST="$PWD/.cardano-wallets/runs/lifecycle-290f75a4ee455a7e12c0b612ea6c7938.json"
pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle security check
```

The output records case, operation/source/successor, predecessor, expected and
actual script-visible signers, control/candidate IDs, evaluator backend,
rejection category, context validation and unchanged-state checks. No precise
validator predicate is claimed from unavailable traces. Diagnostics are printed
separately; confirmed evidence and contest files are never overwritten. No live
negative evaluation was run during implementation. Phase 7.6 live acceptance
remains pending this developer command.

### Authorization coverage

| Operation | Negative cases | Validator evidence |
| --- | --- | --- |
| Register | Missing buyer; supplier only | Existing `validator_registration_requires_buyer_signature`; new supplier-only Scalus test |
| Amend | Missing buyer/supplier; unrelated replacement | Existing `validator_requires_each_signer_for_every_transition` |
| Pledge | Missing supplier/proposed lender; unrelated lender | Same per-transition signer test |
| MarkDefaulted | Missing or unrelated recorded lender | Same signer test; new controlled Scalus comparison; live command prepared |
| Close from Pledged or Defaulted | Missing or unrelated recorded lender | Same signer test includes both Close rows; new Pledged comparison; live command prepared |
| Cancel | Missing buyer or supplier | Same signer test and `cancel_requires_buyer_and_supplier` |

Extra signatures are not prohibited: existing
`audit_overlapping_roles_and_duplicate_signer_entries` and
`audit_registration_allows_unrelated_mint_output_and_signer` preserve the frozen
semantics. The new CLI evaluates representative live cases, not every offline
matrix row.

### Prohibited-transition coverage

| Source | Rejected actions | Existing actual validator evidence |
| --- | --- | --- |
| Available | MarkDefaulted, Close | `audit_exact_spending_state_matrix` |
| Pledged | Amend, repeated Pledge, Cancel | Same matrix plus Phase 6C/7.5 sequential pledge evidence |
| Defaulted | Amend, Pledge, Cancel | Same matrix |
| Closed | Amend, Pledge, MarkDefaulted, Close, Cancel | Same matrix |
| Cancelled | Amend, Pledge, MarkDefaulted, Close, Cancel | Same matrix |

The matrix runs through the reviewed Aiken spending handler, rather than a CLI
guard. Scalus tests add valid-control comparisons, unrelated script-visible
signers, supplier-only registration, unchanged state/evidence, provider-failure
classification, unexpected success failure and zero submissions. Existing
Phase 6C diagnostics continue to cover structured Ogmios errors. Transport,
rate limits and unavailable inputs are never counted as validator rejection.

## Phase 7.7 consolidated acceptance

One read-only command checks five explicitly selected scenarios and all fourteen
confirmed transactions. It loads confirmed lifecycle plans without mutation,
validates legacy recovery plan/journal identity, reconstructs registry history
once using the existing authenticated anchored reader, then compares current
records and each confirmation with the expected datum, UTxO, kind and slot.
Provider failures and missing or invalid evidence return incomplete; state or
history mismatches return failed. Only complete verification returns passed.
The command has no builders, signing, submission or plan-generation path.

Save this configuration as `.cardano-wallets/acceptance.json` (ignored by Git):

```json
{
  "version": 1,
  "lifecycle": [
    {
      "name": "A",
      "manifest": ".cardano-wallets/runs/lifecycle-a57d943345ec4515785d4af267ad99f3.json",
      "operations": [
        "register",
        "amend",
        "pledge",
        "default",
        "close"
      ],
      "excludedTransactions": []
    },
    {
      "name": "B",
      "manifest": ".cardano-wallets/runs/lifecycle-6a3284cf33d4229571e31d9195fc8d15.json",
      "operations": [
        "register",
        "pledge",
        "close"
      ],
      "excludedTransactions": []
    },
    {
      "name": "C",
      "manifest": ".cardano-wallets/runs/lifecycle-d62ad8945fecf1cfb63a1b0e22d0c825.json",
      "operations": [
        "register",
        "cancel"
      ],
      "excludedTransactions": []
    },
    {
      "name": "D",
      "manifest": ".cardano-wallets/runs/lifecycle-290f75a4ee455a7e12c0b612ea6c7938.json",
      "operations": [
        "register",
        "pledge"
      ],
      "excludedTransactions": [
        "86b0f90b37e2738b44eb3608fb284beb5c63ea1a113fc55ef674ba010100dada"
      ]
    }
  ],
  "legacy": {
    "manifest": ".cardano-wallets/runs/2026-12-05T09-21-19-845Z-207d4466.json",
    "recoveryPlan": ".cardano-wallets/runs/pledge-recovery-2026-12-06T08-55-10-536Z-9d969089.json",
    "recoveryJournal": ".cardano-wallets/runs/pledge-recovery-2026-12-06T08-55-10-536Z-9d969089.json.journal.json",
    "registrationSlot": 140779312,
    "pledgeSlot": 140864502
  }
}
```

With existing provider credentials exported, run from repository root:

```bash
export CARDANO_NETWORK=preprod CARDANO_PROVIDER=demeter CARDANO_EVALUATOR=ogmios
export CARDANO_LIVE_TEST=false
export CARDANO_ACCEPTANCE_CONFIG="$PWD/.cardano-wallets/acceptance.json"
pnpm --filter @invoice-veil/cardano-registry preprod:lifecycle acceptance check
```

No arbitrary manifest discovery or unused-plan execution occurs. Expected
commitments/participants come from validated local evidence, never from a
silently adopted current ledger response. Failed and unsigned transaction IDs
are excluded from the authenticated histories. No output artifact is written;
stdout contains the structured result and non-passing status sets a failure
exit code. Current records use fresh authenticated reads. The history scan is
anchored, but it is not an atomic snapshot with later current-state queries;
P2 must reconcile rollbacks, process complete slot groups and persist durable
idempotency. Existing event tests cover pagination, same-slot ordering,
exclusive cursors and malformed/ambiguous history. The shared event model is
unchanged.

Security provenance: Phase 6C sequential pledge rejection, Phase 7.5 controlled
winner/stale-loser and Phase 7.6 Default/Close unrelated-lender rejection reuse
developer-supplied live logs. They are not freshly re-evaluated by acceptance.
The Phase 7.6 default control/candidate IDs are
`9897b8d71e1bdf1b6b6fffd5b1e4f323be17fa913dc9d40e5427b2f1a3b1a395` /
`99933f233facbcf813cb0e78d43444bcc4f46868d88ed947602804a5b23f3db9`;
close control/candidate IDs are
`c29b0fbd99a31af6c567a8db27cde56a7e00864599bda4ce6aeeb4898ed261fe` /
`a2b4533067a4580133909d4773fc83f7974fee1e2f9289ff62d380a47a07acab`.
Both were reported Ogmios script-rejected, context validated, state unchanged,
unsigned and unsubmitted. These representative cases are live verified;
remaining combinations use the documented Aiken/Scalus coverage. Simulated
ledger conflicts and local locking do not establish distributed invoice
uniqueness. No negative evaluations are repeated by the final command.
