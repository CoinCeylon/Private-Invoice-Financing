# P3 Phase 3 internal security review

## Phase 7.2 pledge/default harness

The same lifecycle run now supports Pledge and MarkDefaulted. Pledge requires
supplier and selected lender authorization and preserves version 1. Default
requires lender authorization and also preserves version 1, as required by the
frozen transition logic. The transition does not establish repayment deadlines
or business authorization. Live Phase 7.2 confirmation remains pending.

## Phase 7.1 lifecycle harness acceptance — 8 December 2026

The internal lifecycle harness adds fresh synthetic registration/amendment
acceptance without changing contracts, provider architecture or frozen public
interfaces. See the [command and reconciliation guide](../../packages/cardano-registry/README.md#phase-71-lifecycle-acceptance-locally-implemented-live-acceptance-pending).
Plan approval binds operation, public identities, invoice/commitments,
predecessor, protocol fingerprint and unsigned body. Execution revalidates
current UTxOs and Ogmios evaluation, verifies final witnesses/fees, and persists
submission intent before one POST. Atomic manifest updates and exclusive run
locks prevent simultaneous execution. Ambiguous outcomes cannot automatically
retry or replan; local files remain trusted operator evidence, not an adversarial
tamper-proof authorization service. Read-only confirmation uses actual chain
IO/current state/history, including the exclusive slot cursor.

The Phase 6C invoice is denied explicitly. Original smoke/recovery evidence,
wallet credentials and environment configuration remain untouched. Synthetic
keys and commitments do not prove business uniqueness or P4 proof validity.
Existing Aiken state/signature/identity/version/token negative coverage is reused;
new harness tests cover approvals, stale inputs, minimum ADA, locks and ambiguous
submission reconciliation. Live Phase 7.1 acceptance is still pending developer
execution. No live transaction was signed or submitted during implementation.
The reviewed validator and blueprint identities remain unchanged.

Reviewed the registry against the frozen [interfaces](../../docs/interfaces.md)
sections 2, 3, 8 and 10. The review traced mint and spend authorization from the
ledger-provided purpose and signatories to the policy, token, consumed output and
successor datum. It compared the generated schema with the declared constructors
and used local Aiken handler tests to check state pairs, field mutations, and
transaction composition. This is an internal review. Ledger admission, actual
witnesses and multi-transaction ordering require Preprod verification.

## Findings register

| ID | Severity | Component and finding | Evidence | Impact | Frozen spec | Mitigation | Owner | Resolution |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| P3-01 | High | Mint authenticates consent from the buyer key in the datum. Organization identity and invoice-key uniqueness are external. | Source review and `validator_represents_buyer_and_api_uniqueness_trust` | Separate authenticated records for one key can each be pledged. | §§2, 3, 10 | Adopt the P2 registration controls below. A stronger on-chain uniqueness rule requires a team design decision. | P2 | Requires P2 implementation |
| P3-02 | High | Mint and spend preserve exact registry-token policy, asset, placement and quantity. | Handler tests for mint quantity, extra assets, burns, successor identity, hashed datums, excess input tokens and double satisfaction | A failure would allow an unauthenticated or incorrectly continued record. | §3 | Preserve the token and inline datum in Mesh. Verify competing spends and context encoding on Preprod. | P3 | Verified not vulnerable |
| P3-03 | High | Lifecycle, field immutability and recorded lender signatures hold at the handler boundary. | `audit_exact_spending_state_matrix`, signer omission tests, and financed-output mutation tests | A failure would allow a repeated pledge or financing-recipient reassignment. | §§3, 8 | Use ledger-required signers. Preserve the on-chain eligibility check in the Mesh pledge path. | P3 | Verified not vulnerable |
| P3-04 | Medium | Externally batched actions can collide on the frozen event key. | `audit_distinct_invoices_can_each_continue_in_one_transaction` and Phase 5 history tests | Deduplication by transaction and kind can lose a valid event. | §3 | Phase 5 rejects a colliding scan. Agree a successor-output replay identity before supporting it. | P2 / P3 | Safely rejected; interface change pending |
| P3-05 | Informational | Terminal outputs retain tokens and ADA indefinitely. | Closed and Cancelled are rejected as sources for every spend. | The output's full ADA balance, including minimum ADA, remains locked. | §3 | Budget the required minimum ADA and keep terminal records indexed. | P3 | Accepted design limitation |
| P3-06 | Medium | Settlement and commitment proof interpretation belong to external systems. | Close checks the recorded lender and datum transition. Commitment validation checks byte length and continuity. | A close signature or commitment alone cannot establish bank settlement or a verified proof. | §§1–4 | P2 validates settlement. P4 supplies the commitment and proof verification. | P2 / P4 | Accepted design limitation |
| P3-07 | Medium | Direct handler evaluation exercises synthetic transaction contexts. | The local suite uses transaction fixtures without full ledger validation. | Serialization, witness collection, contention and production-sized transaction limits remain unverified. | §§3, 8 | Exercise signed transactions, sequential and concurrent pledges, and representative context sizes on Preprod. | P3 | Requires Preprod verification |
| P3-08 | High | Server-held demo mnemonics can authorize public-chain transactions but do not establish backend-user business authority. | Phase 6 headless signer and submission flow | An unrestricted signing route could let an authenticated key be abused outside the approved workflow. | §§3, 8 | Store demo secrets server-side, validate P2 organization mappings and action authorization, and expose no general signing endpoint. | P2 / P3 | Local custody boundary documented; live review pending |

No confirmed in-scope validator defect required a logic change. The additions
exercise existing validation rules. Distinct role keys require each matching
signature. If role hashes coincide, one signature satisfies both memberships
under the frozen rules. Unrelated signatures have no authority and may be
present alongside the required signatures.

## P2 handoff

- Authenticate the registration request and authorize the buyer organization.
  Derive the canonical invoice key on the server from the approved organization
  identifier and normalized invoice number. Use the approved organization-to-key
  mapping when signing or accepting a record. Any signer can consent as the
  buyer of a datum bearing its own key. The script sees no organization record.
- The real-world invoice is a business fact. The deterministic key identifies
  the canonical inputs. A policy and asset name identify a fungible asset whose
  supply can exceed one unit. A particular output reference identifies one UTxO.
  That UTxO's lifecycle allows one pledge in its authenticated lineage.
- Use a durable uniqueness constraint on the invoice key and reserve it
  atomically across backend processes before signing or submitting. Hold the
  reservation for submitted, pending, confirmed and terminal records. Track the
  intended transaction ID and submission state durably, reconcile ambiguous
  timeouts or restarts against chain/provider state, and retry the same signed
  transaction where appropriate. Confirm that a failed or expired transaction
  cannot subsequently confirm before authorizing a replacement. A process-local
  lock or a lookup followed by an unguarded submit can admit competing requests.
- For chain discovery, correlate the registry policy, invoice key, approved
  buyer key and accepted registration lineage. If the observed records do not
  uniquely match the authoritative lineage, surface the ambiguity.
- Resolve settlement using P2's bank and slip workflow. Read the protected
  lender identity from the confirmed registry datum for payment instructions.
  Cardano authorizes the recipient identity in the record and the closing
  transition. Execution and confirmation of a bank payment remain external.

## Event collision and concurrency

A transaction that pledges invoice A and invoice B can produce two independent
successors and two `pledged` events with the same transaction ID. Replaying by
`(txId, kind)` collapses these distinct events. `invoiceKey` and `entry.utxoRef`
are available for diagnosis, but the frozen replay contract designates neither
as a discriminator. Use one registry action per application-built transaction.
External batches remain possible. On a collision, retain the records for
reconciliation and raise the ambiguity before acknowledging the batch as
indexed. The team could approve an identity based on the continuing output index
or include an invoice key for batches with distinct invoice keys. The output
index also distinguishes separate outputs sharing an invoice key when available.

Sequential second pledges against the successor fail its state transition.
Concurrent spends of the same output reference compete for one ledger input.
Once the ledger consumes that input, the other transaction cannot consume it.
Concurrent registrations create separate outputs and are governed by P2's
durable reservation. Local handler tests verify the sequential state rule and
per-input successor checks. Funded contention tests belong to Preprod.

## Phase 5 read-side controls

Current-state queries reuse the transaction builder's policy, token, address,
inline-datum and invoice-key authentication. A genuine absence is `null`, while
provider failure, malformed authenticated state and multiple live records stay
distinct fail-closed outcomes. No current UTxO response is cached.

Historical scans are anchored to the latest observed block height and retrieve
every ascending address-history page. Transaction detail requests are bounded
to four workers. Each event requires a phase-2-valid transaction, matching
reviewed script redeemer, authenticated predecessor and successor, exact datum
transition and registration mint evidence where applicable. Transaction CBOR
must hash to the discovered transaction identifier. Collateral, reference
inputs, unrelated transfers and phase-2-invalid transactions do not produce
events. Live output references, rather than invoice keys, establish lineage;
missing and double-spent predecessors abort the scan.

The public cursor is only an exclusive absolute slot. It cannot distinguish
transactions within the same slot, so P2 must persist a checkpoint only after
processing the complete returned slot group. Reads are stateless observations,
not exactly-once delivery or finality. P2 must replay a rollback window and
reconcile records if canonical provider results change. No confirmation depth
is present in the frozen interface; `awaitConfirmation` reports observed block
inclusion and slot only.

## Phase 6 signing and submission controls

The demo signer derives the CIP-1852 account-0 external payment key and matching
testnet enterprise address without a network request. It returns a vkey-only
partial witness set. Before assembly, the library independently hashes every
public key, matches it to the body-required signer set, and verifies its Ed25519
signature over the immutable transaction-body hash. Duplicate identical
witnesses are harmless; extra, missing, conflicting, malformed and
cross-transaction witnesses fail closed. The original Plutus V3 script,
redeemers, datums, auxiliary data, transaction ID, size and fee are checked
after assembly.

Blockfrost-compatible submission sends the same signed CBOR once. It does not
retry a POST.
An HTTP/network failure can occur after acceptance, so the original transaction
ID must be persisted before submission and reconciled through confirmation and
authenticated reads. A replacement must not be authorized merely because the
provider temporarily returns 404. Local tests cover witness and transport
behavior, but no funded Preprod transaction was submitted during Phase 6
implementation.

Generated demo mnemonics live only in ignored, access-restricted local storage.
The setup tool refuses overwrite and routine output contains public identity
only. Public BIP-39 vectors are confined to offline tests and the live tooling
explicitly rejects them. These controls are suitable for dedicated valueless
Preprod demo wallets, not production key custody.

## Phase 6B funding distribution controls

The funding utility is planning-only by default. It selects only buyer
enterprise-address ADA-only UTxOs, excludes script/reference outputs and
registry assets, and creates ordinary key-controlled outputs: independent
funding and collateral for supplier and lender plus buyer collateral and
change. It does not execute Plutus scripts or mint assets. Minimum ADA,
protocol-derived collateral, fee and transaction-size bounds are checked using
current provider parameters.

Execution requires both `CARDANO_LIVE_TEST=true` and `--execute`. The buyer is
the sole required signer. A sanitized ignored manifest is persisted before
submission, transitions to `submitting` before the single POST, and retains
the original transaction ID for reconciliation. Provider ambiguity never
causes an automatic retry, replacement transaction or provider switch.

## Phase 6.1 provider controls

Demeter is the recommended Preprod transport following Blockfrost's announced
30 December 2026 Preprod shutdown. Provider choice is explicit and missing or
unknown configuration fails closed. Direct Demeter calls use the
`project_id` header, never a credential-bearing URL; errors, manifests and
routine output omit both API keys and project IDs. The opaque Demeter key is
not trusted to encode a network. Before other Demeter operations, `/genesis`
must report Preprod network magic `1`.

Demeter requests use the verified `project_id` header and share a provider-level
pacing queue. This constrains the
four-worker history reconstruction and gives evaluation calls weight ten.
Empty 401 and 429 responses remain provider failures, reads retry only within
their overall deadline, and cached or delayed transaction absence remains a
pending observation. Submission is still one POST with no automatic provider
switch or retry. Resumable smoke manifests record the selected provider and
refuse a mismatch during reconciliation. These controls are covered by mocked
transport tests; live Demeter evaluation, submission and indexing remain
unverified.

## Phase 6C.1 evaluator compatibility controls

Demeter evaluation uses the documented `POST /utils/txs/evaluate` transport:
the request body is raw, even-length hexadecimal transaction CBOR with
`Content-Type: application/cbor`. The legacy Blockfrost adapter retains its
JSON `/utils/txs/evaluate/utxos` path, including an empty additional-UTxO set.
Demeter evaluation is one POST with no automatic retry and is weighted as ten
requests in the provider pacing queue. The adapter accepts only non-negative
safe-integer `spend:<index>` and `mint:<index>` budgets and rejects unknown
pointer shapes or malformed responses.

Evaluation errors expose only provider, method, endpoint, HTTP status, attempt
count, bounded `Retry-After` and sanitized provider detail. API keys, project
IDs and transaction CBOR are never included in messages, manifests or routine
output. Script failures map to `script-rejected`; unknown inputs map to
`not-found`; authentication, rate-limit, malformed and other transport
failures map to `provider-unavailable`.

`provider:evaluate` builds and evaluates a synthetic registration from current
Preprod data without signing, submitting, funding or writing a manifest. It is
the required live compatibility diagnostic before any smoke continuation.

## Phase 6C.2 hybrid evaluator controls

The query and submission transport remains the selected Blockfrost-compatible
provider. Setting `CARDANO_EVALUATOR=ogmios` composes an independent Ogmios V7
HTTP JSON-RPC evaluator without changing transaction submission. The Ogmios
URL is restricted to the approved HTTPS Preprod V7 hostname and the
`dmtr-api-key` is kept in a header. JSON-RPC IDs are unique and correlated;
redirects, authenticated URLs, malformed responses, oversized responses and
wrong network magic fail closed.

Ogmios maps only schema-shaped `spend` and `mint` redeemers with safe,
non-negative memory/CPU units. Duplicate, unexpected or empty results fail
closed. Script execution failures are distinguished from unknown inputs,
unsupported eras, malformed transactions, unsynchronized nodes,
authentication failures, rate limits and unknown evaluator errors. Confirmed
ledger inputs are not replaced with synthetic additional UTxOs.

The evaluator queue permits one request at a time and retries only bounded
transient transport failures. Ogmios has no submission implementation in this
package. Empty `CARDANO_EVALUATOR` preserves the pre-existing Demeter or
Blockfrost evaluator behavior.

## Phase 6C.3 submission diagnostics and recovery controls

Submission classification is conservative. Only structured phase-2 execution
identifiers are mapped to `script-rejected`; a validation-tag mismatch,
missing script/cost model/redeemer, missing signature, fee/value/collateral
failure or generic script text remains a distinct provider, authorization or
funding outcome. HTTP 408, HTTP 5xx and network failures are ambiguous even
when their body mentions a script. They retain the expected transaction ID for
reconciliation and never retry the POST. Diagnostics are bounded and
sanitized: provider, status, category, definite/ambiguous outcome and safe
detail only; credentials, CBOR and witnesses are excluded.

`preprod:diagnose-pledge` is read-only. It requires
`CARDANO_SMOKE_MANIFEST`, decodes the exact recorded unsigned pledge with Mesh
CST, checks the body hash/transaction ID, inputs, reference inputs,
collateral overlap, fee, validity interval, outputs, redeemer pointers,
encoded budgets and reviewed script identity, then fetches current input and
registry evidence and re-evaluates the same CBOR through the selected
evaluator. It does not sign, submit, fund, create a replacement or rewrite a
manifest. It reports an unverified status when script-integrity or output-min-
ADA recomputation is unavailable rather than guessing a root cause.

Smoke manifests now keep registration and pledge lifecycle status separately.
Legacy manifests are normalized in memory: a pledge ID without confirmation is
ambiguous and cannot be resubmitted automatically; a confirmed pledge is
skipped; an unsigned pledge may proceed only as the exact recorded build. A
failed second pledge never creates another first pledge. Provider, network,
reviewed validator/blueprint, script-address and signer identities must match
before reconciliation. The recorded manifest remains the source of the
original transaction ID and attempt history.

## Phase 6C.5 controlled pledge recovery

Recovery is a separate plan and journal workflow. Eligibility requires the
original pledge to be unconfirmed/unindexed, a positive serialized-output
minimum-ADA shortfall proving ledger invalidity, available input and collateral
evidence, and the same authenticated Available registry UTxO. A provider 404
alone never authorizes replacement. Mempool status is explicitly unsupported
by the current Blockfrost-compatible interface and is a required final manual
check. The original smoke manifest and unsigned transaction remain unchanged.

Planning builds and evaluates one corrected unsigned pledge and persists its
body hash, CBOR, signer hashes, reviewed validator/blueprint identity, min-ADA
evidence and immutable plan hash in a separate ignored file. Execution requires
`CARDANO_LIVE_TEST=true`, `--execute`, an exact approved replacement ID and plan
hash, fresh provider/UTxO/body revalidation and a non-reentrant lock. It loads
the existing wallets only after those checks, submits exactly once and records
intent, confirmation or ambiguity in a separate journal. Ambiguous submission
is never retried automatically. After confirmation the registry state, lender,
commitment and events are checked; a second pledge is read-only and must produce
structured `script-rejected` evidence.

Developer-confirmed Preprod evidence for the corrected recovery includes a
valid confirmed registration and valid confirmed replacement pledge. The final
signed pledge is 4,076 bytes, carries 1,913,640 lovelace and exactly one
registry token, performs no mint or burn, records the expected lender and
preserves the original commitment. This confirms the prior 133,610-lovelace
construction defect was corrected; it does not by itself complete the
standalone second-pledge or historical-event verification command.

## Phase 6C.6 live second-pledge and event verification

6C.6.1 now consumes a separate numeric Ogmios validation evidence object and
captures the original evaluator exception alongside its CBOR. Textual schema
names no longer authorize acceptance. Decoded input positions are compared
with the failed spend pointer. Independent context checks now require the
reviewed V3 script, intended Pledge/lender redeemer, actual Pledged inline datum,
supplier/lender signers, unchanged successor datum, singleton token, conserved
value, minimum ADA, live funding and separate adequate collateral, with no
minting or unrelated actions. Mesh's dummy provisional fee/change are balanced
from actual inputs before evaluation; no live datum is replaced.

The reviewed Pledge branch requires current.state == Available and
current.lender == None. A controlled offline Scalus comparison holds the
invoice identity, funding, signers, script and successor constant while
changing source state/lender: Available succeeds and Pledged fails.
Acceptance combines this reviewed rule/test evidence with live correlated
rejection, verified context, unchanged state and historical events. Generic
validationError and empty traces do not identify an exact runtime predicate;
that limitation is reported without imposing an unconditional failure.

`preprod:verify-pledge` is a standalone read-only verifier. It requires a
confirmed recovery journal and validates the recovery plan hash, original versus
replacement transaction identity, reviewed script/blueprint identity and
manifest consistency. It then queries the current authenticated registry state,
checks supplier, buyer, lender, commitment, validator address, singleton token
and current serialized minimum ADA, and confirms both registration and
replacement pledge transactions are indexed with `valid_contract=true`.

The second pledge is built against the current Pledged UTxO and sent only to the
configured Ogmios evaluator. A bare `script-rejected` label is insufficient:
the verifier requires structured phase-2/validator evidence, the current UTxO
among evaluated inputs and a spend redeemer pointer. Missing inputs, spent
outputs, malformed bodies, missing scripts/datums, invalid collateral, funding
errors, unsupported eras, authentication, rate limiting, timeouts and generic
provider errors are rejected as false positives. The second transaction is
never signed or submitted, and the original Pledged state is fetched again
after evaluation.

Historical events are reconstructed through `registry.listEvents`, never from
manifest data. The verifier requires exactly one registration event and one
replacement pledge event for the invoice, correct slots and Available-to-Pledged
ordering, no event for the failed original or second-pledge evaluation, and a
registration-slot exclusive cursor returning only the pledge event. This
prevents repeated pledging of one authenticated record but does not prove global
invoice-key uniqueness across separately registered tokens.

## Phase 6C.4 ledger-validity diagnostics and output minimums

Mesh CST redeemer tags are normalized from the encoded numeric enumeration
(`Spend=0`, `Mint=1`) and Ogmios string tags before comparing purpose/index and
execution units. Memory and CPU are compared as integers; missing, duplicate,
unexpected and unsupported redeemers fail the comparison.

Diagnostics decode the actual CST output value map, including lovelace, policy
IDs, asset names, quantities, addresses and inline datum CBOR. They use the
trusted Mesh serialized-output minimum-ADA calculation with the current
`coinsPerUtxoSize`; no JSON-length estimate or fabricated invoice asset is
used. The recorded pledge's registry output is 284 bytes and requires
1,913,640 lovelace at 4,310 coins/byte, but contains 1,780,030, confirming a
133,610-lovelace shortfall. The original registration output is 253 bytes and
contains its required 1,780,030 lovelace.

The spending builder now preserves all input assets and existing lovelace while
raising the successor registry output to the greater of the preserved amount
and the current serialized-output minimum. Mesh rebalances the difference from
authorized funding inputs and change. This is covered by a regression test for
Available-to-Pledged datum growth and does not alter the Aiken validator,
interfaces or state transitions. Fresh pledge preview remains unsigned and
read-only. Script-data-hash recomputation with an independent ledger library is
still reported as unverified.

P4 continues to compute and interpret the opaque commitment, including fresh
salt on amendments, and verifies proofs on Midnight. P2 should match a verified
proof to the confirmed registry commitment.

## Local execution measurements

Representative Aiken test execution units from the pinned compiler. Values
include test harness work and fixture construction. The batched row evaluates
two handlers. These figures do not represent fees or confirmed Preprod
performance.

| Scenario | Memory units | CPU units |
| --- | ---: | ---: |
| Register | 224,374 | 76,772,220 |
| Amend | 468,988 | 159,256,153 |
| Pledge | 424,927 | 143,170,523 |
| MarkDefaulted | 487,557 | 162,659,855 |
| Close from Pledged | 493,530 | 164,380,915 |
| Close from Defaulted | 500,959 | 167,883,235 |
| Cancel | 491,262 | 165,838,417 |
| Register with unrelated asset, output and signer | 296,340 | 96,825,475 |
| Two independent pledges in one context | 931,205 | 311,896,124 |
| Reject hashed pledge successor | 295,763 | 95,560,715 |

The original registration and pledge fixtures match the Phase 2 measurements
exactly. Mint scans outputs for the token. Spend resolves its own input and
scans transaction inputs and outputs. As those lists grow, each invocation
must inspect more values. Batched spends repeat this work. Actual context size
and transaction limits still need measurement on Preprod.

## Blueprint reproducibility

Original and reviewed validator hash
`a0e5aa37dedff28124083196c03f060731bffab473ba1827febad78c`.

The starting blueprint and two regenerated builds matched byte for byte.
Their SHA-256 checksum is
`4125b45559707fd8d57606699efd53bac95324ea4b4d0413f9009b6e491873b3`.
The purpose entries share the same compiled V3 script and have no parameters.
The generated definitions confirm the datum field order, byte encoding and
constructor indices documented in the [README](README.md).

## Phase 7.2.1

Demeter pacing, shared cooldown and validated bounded datum caching added.
Existing pledge submission evidence is preserved; full live verification is
still pending. See the Cardano package README for configuration, request-count
comparison and the read-only verification command. No live transaction was
signed or submitted.

## Phase 7.3 local closure review

The existing Close builder is now accepted by the lifecycle harness after a
confirmed Pledged or Defaulted output. It requires the recorded lender signer,
keeps the current commitment, identities, version and registry token, and leaves
a Closed terminal output. The reviewed Aiken
`terminal_state_cannot_transition` test exercises validator rejection of
spending Closed; `audit_exact_spending_state_matrix` covers the state/action
matrix, including Amend, Pledge, MarkDefaulted, Cancel and repeated Close from
Closed. These are validator tests, separate from the CLI predecessor guard.
Local harness tests cover both permitted predecessor paths, exact approved
body checks, historical event continuity and unresolved-operation guards.
Financial settlement remains an external integration requirement. Live closure
acceptance for both scenarios remains pending.

## Phase 7.4 cancellation harness

The lifecycle CLI now plans Cancel only from a confirmed current Available
output. It requires buyer and supplier, preserves identity, commitment,
version, no lender and the registry token in a terminal Cancelled output.
Unresolved amendment and any financing/closure operation block planning.
Aiken's `cancel_requires_buyer_and_supplier`, `cancel_rejects_pledged_source`,
`terminal_state_cannot_transition` and `audit_exact_spending_state_matrix`
are validator evidence for authorization, invalid sources and terminal states.
The harness tests separately cover exact predecessor, plan approval and actual
historical verification. The developer reported live verification of both
Phase 7.3 closure scenarios. Phase 7.4 live acceptance remains pending.

## Phase 7.5 competing pledge evidence

The diagnostic contest builds two separately evaluated unsigned pledge bodies
against one authenticated Available UTxO. The chosen lender and a distinct
buyer-as-lender identity produce separate transaction IDs and approval hashes.
The alternate body is stored outside the executable manifest and has no signing
or submission command. Offline tests simulate both possible ledger winner
orders and show the other candidate's original input becomes stale. This is
simulated ledger conflict evidence, separate from actual Scalus evaluation of
both original candidates and existing Aiken/Phase 6C sequential rejection
coverage. The live command executes at most one reviewed candidate and verifies
stale loser, one Pledged output and authentic two-event history afterward.
Local locking is not distributed concurrency control. Cardano UTxO consumption
is scoped to one output and does not establish global invoice uniqueness. P2
must provide canonical identities, durable reservations, idempotency and
rollback-aware processing. Phase 7.5 live acceptance remains pending.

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

Added read-only `preprod:lifecycle acceptance check` with explicit JSON
configuration, one authenticated history scan, current-state comparisons and
fourteen expected confirmations across five existing scenarios. See the
Cardano package README for exact configuration and command. No plans or
confirmed artifacts are written. Phase 7.6 Default/Close unrelated-lender
checks are live verified from developer-supplied logs; these representative
checks are distinguished from offline Aiken/Scalus coverage and fresh read
verification. Provider failure is incomplete acceptance, never a pass.
Fresh consolidated live read verification remains pending developer execution.
