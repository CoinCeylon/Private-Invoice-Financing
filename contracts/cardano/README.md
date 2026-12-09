# Invoice-Veil Cardano registry

This Aiken project implements the public, authenticated invoice-state registry
defined in `docs/interfaces.md` section 3. It targets Plutus V3 on Cardano
preprod. It does not contain private invoice fields, verify a Midnight proof,
construct Mesh transactions, create wallets, or submit transactions.

## Architecture

`invoice_registry` is one multi-purpose Plutus V3 script with two handlers:

- `mint` creates a registry token and its initial `Available` state UTxO.
- `spend` validates every subsequent state transition.

The same script hash is both the registry-token policy ID and the payment
credential of the registry address. A spend derives the authentic policy ID
from its own script input. This avoids a circular dependency between a separate
minting policy and spending validator.

Each invoice state UTxO must contain exactly one registry token:

```text
policy id  = invoice_registry script hash (28 bytes)
asset name = invoiceKey (32 bytes)
quantity   = 1
```

The token remains in exactly one successor at the same address for every
transition, including terminal transitions. `Closed` and `Cancelled` records
therefore remain discoverable. Their full ADA balance, including the minimum ADA
required by the ledger, is permanently locked under the terminal-state rule.

## Public datum

```aiken
RegistryDatum {
  invoice_key: ByteArray,
  commitment: ByteArray,
  supplier: VerificationKeyHash,
  buyer: VerificationKeyHash,
  lender: Option<VerificationKeyHash>,
  state: RegistryState,
  version: Int,
}
```

`invoice_key` and `commitment` must each decode to exactly 32 bytes. Supplier,
buyer and lender hashes must be 28 bytes. Hex casing and the absence of a `0x`
prefix are enforced by the future TypeScript/Mesh serialization boundary, not
by Aiken after bytes have been decoded.

State invariants:

- `Available`: lender is `None`.
- `Pledged`, `Defaulted`, `Closed`: lender is `Some(28-byte key hash)`.
- `Cancelled`: lender is `None`.
- `version` is non-negative, starts at zero, and changes only on amendment.

No amount, currency, due date, invoice number, organization name, bank account,
document, salt, witness, or proof secret is stored in this datum.

## Datum and redeemer serialization

Aiken data constructors are zero-indexed. Field ordering and indices are part
of the future Mesh integration contract.

| Type | Constructor index | Fields in order |
| --- | ---: | --- |
| `RegistryDatum` | 0 | invoice key, commitment, supplier, buyer, lender, state, version |
| `RegistryState.Available` | 0 | none |
| `RegistryState.Pledged` | 1 | none |
| `RegistryState.Defaulted` | 2 | none |
| `RegistryState.Closed` | 3 | none |
| `RegistryState.Cancelled` | 4 | none |
| `RegistryMintAction.Register` | 0 | complete initial datum |
| `RegistryAction.Amend` | 0 | new 32-byte commitment |
| `RegistryAction.Pledge` | 1 | lender verification-key hash |
| `RegistryAction.MarkDefaulted` | 2 | none |
| `RegistryAction.Close` | 3 | none |
| `RegistryAction.Cancel` | 4 | none |

Standard Aiken `Option` encoding is `Some` constructor 0 and `None`
constructor 1. The generated `plutus.json` is the final schema authority after
every successful `aiken build`.

## Registration policy

`Register(initialDatum)` requires all of the following:

- a valid initial datum in state `Available`, lender `None`, version `0`;
- the datum's buyer key hash in the transaction's actual extra signatories;
- exactly one asset name minted under this policy;
- that asset name equal to the datum's 32-byte `invoice_key`;
- mint quantity exactly one;
- exactly one output containing that token;
- token quantity one and no second asset from this policy in that output;
- the enterprise address of this same script (no stake credential);
- an inline datum exactly equal to the registration redeemer datum.

Burning and any registration mint with a negative, zero, or non-unit quantity
are rejected. Minting an unexpected second registry asset under the policy is
also rejected.

## Lifecycle transition matrix

All rows preserve the invoice key, supplier and buyer. Except for `Amend`, all
rows also preserve the commitment and version.

| Redeemer | Source | Destination | Required actual signers | Permitted change |
| --- | --- | --- | --- | --- |
| `Amend(newCommitment)` | Available | Available | buyer + supplier | commitment becomes the supplied 32 bytes; version increments by exactly 1 |
| `Pledge(lender)` | Available | Pledged | supplier + supplied lender | lender becomes exactly the supplied signer |
| `MarkDefaulted` | Pledged | Defaulted | recorded lender | state only |
| `Close` | Pledged or Defaulted | Closed | recorded lender | state only |
| `Cancel` | Available | Cancelled | buyer + supplier | state only |

The frozen interface specifies no validity-range or due-date condition for
default or close, so the validator invents none. Bank settlement is an
off-chain fact recorded by P2 before the recorded lender authorizes `Close`;
Cardano does not independently attest that a bank payment occurred.

`Closed` and `Cancelled` are terminal because no redeemer accepts either as a
source state. A second pledge is rejected from `Pledged` by the spending
validator. The off-chain `pledge` builder must not pre-check lifecycle state;
the failed transaction evaluation is exposed as `RegistryError` code
`script-rejected`.

## Token continuity and payment-recipient protection

For every spend, the validator requires:

- an inline input datum equal to the handler datum;
- exactly one authenticated input for this policy ID and invoice asset name;
- exactly one token in that input and no other asset from the registry policy;
- no mint or burn under the registry policy;
- exactly one successor containing the invoice token;
- exactly one token in that successor and no other registry-policy asset;
- the successor's complete address equal to the consumed address;
- an inline successor datum satisfying the selected transition.

These checks reject token substitution, removal, splitting, merging, multiple
successors, forged replacement datums, address changes, and double satisfaction
with multiple inputs carrying the same registry token. An arbitrary UTxO sent
to the script is not an authenticated record unless it carries the expected
token under the script's own policy.

The lender supplied by `Pledge` must also sign. Later transitions preserve that
same key hash and require it to authorize default or close. The buyer therefore
reads the protected `lender` field as the payment recipient; neither supplier
nor another lender can replace it through a valid transition.

## Invoice identity and uniqueness limitation

The API computes:

```text
invoiceKey = SHA-256("<buyer organization id>|<normalised invoice number>")
```

Normalization trims the invoice number, collapses whitespace and uppercases it.
The token asset name is exactly the 32 decoded digest bytes. This makes repeated uploads of
the same normalized invoice discoverable under one lookup key, but token
identity alone does **not** prove global uniqueness.

The frozen one-UTxO-per-invoice design has no global registry state, canonical
seed input, or on-chain organization directory. A non-parameterized minting
policy cannot inspect chain history, so a buyer can technically authorize a
later mint of another unit with the same asset name. Consequently:

- the validator guarantees one pledge per authenticated token lineage;
- P2 must serialize competing attempts for the same invoice key and reject an existing
  `invoiceKey`, including terminal entries;
- the buyer registration key is trusted to authorize a given invoice only once;
- organization-to-key ownership is established by P2. The mint policy accepts
  consent by the key named as buyer in the datum and has no organization mapping.

This is the explicit trust assumption in `docs/interfaces.md` section 10. Full
ledger-wide duplicate-registration prevention would require an incompatible
global registry, a canonical one-shot authorization token, or another agreed
uniqueness oracle. None is silently introduced here.

## Cardano, P2 and P4 boundaries

Cardano enforces datum shape, buyer consent to registration, lifecycle signer
authorization, token continuity, immutable fields, the single-pledge state
transition, and lender/payment-recipient preservation.

P2 remains responsible for organization/key mapping, normalized invoice-key
creation, duplicate registration control, and bank-settlement workflow. P3’s
future Mesh library owns transaction construction, event decoding and mapping
provider or script failures to the frozen registry errors. P2 consumes those
events and de-duplicates replays. Public event kinds are `registered`, `amended`, `pledged`,
`defaulted`, `closed`, and `cancelled`; they are derived from confirmed
transactions by the off-chain indexer, in ascending slot order with an exclusive
`afterSlot` cursor. The interface identifies a replay by `(txId, kind)`. Mesh
should construct one registry action per transaction. A third party can batch
distinct invoice spends with the same action when each has its own successor.
Such a transaction produces two records with the same event identity. General
indexing of these external batches needs an agreed event identity before they
can enter the frozen feed. The [security review and P2 handoff](SECURITY.md)
cover durable registration reservations, submission reconciliation, and event
identity options.

P4 alone computes and interprets the opaque 32-byte commitment and verifies the
minimum-value proof on Midnight. P2 supplies a fresh salt to P4 for amendments. This Cardano script only preserves those
bytes. Their presence is not evidence that Cardano independently verified a
Midnight proof.

## Tests and build

The Aiken suite contains pure transition-matrix tests plus handler-level tests
using realistic `Transaction`, input, output, token, datum and signer contexts.
It covers valid registration and lifecycle paths, malformed byte lengths,
missing signers, immutable-field and recipient tampering, second pledge,
terminal states, wrong token identity/quantity/destination, missing or
substituted tokens, multiple successors, mint/burn attempts, and double
satisfaction. These are local script tests, not ledger concurrency tests;
concurrent submission remains a later preprod test.

Run inside `contracts/cardano` in the pinned Dev Container:

```bash
aiken fmt
aiken fmt --check
aiken check -D
aiken build
```

`aiken build` regenerates `plutus.json`. Verify its preamble reports Plutus V3
and Aiken `v1.1.24`. The entries are
`registry.invoice_registry.mint`, `registry.invoice_registry.spend`, and
`registry.invoice_registry.else`. Each has identical compiled code and hash.
There are no script parameters. The spend entry supplies the datum schema and
each supported entry supplies its purpose-specific redeemer schema. Use the
shared hash as both policy ID and enterprise payment script credential.
The reviewed hash is `a0e5aa37dedff28124083196c03f060731bffab473ba1827febad78c`.
Role authorization checks key membership. Coincident role hashes can be
satisfied by one witness, and unrelated signers do not grant authority.

Preprod verification must cover V3 serialization, real required-signature
handling, sequential and competing pledges, event decoding, and execution
limits with representative wallet inputs and outputs.

## Future Mesh integration

`packages/cardano-registry` intentionally continues to fail closed until the
separate Mesh transaction-building phase. That implementation must:

- load the generated mint and spend handlers from `plutus.json`;
- encode the constructors and field order listed above;
- use inline datums and the exact 32-byte asset name;
- add every validator-required key to `requiredSigners`;
- preserve the authenticated token and address for state transitions;
- avoid a lifecycle pre-check in `pledge` (the current fake pre-checks during
  construction, while the real builder must let validator evaluation reject);
- query/index the current UTxO and six public event kinds;
- map provider and evaluation failures only to frozen `RegistryError` codes.

No mainnet use, wallet funding, deployment, or real transaction submission is
part of this on-chain foundation.
