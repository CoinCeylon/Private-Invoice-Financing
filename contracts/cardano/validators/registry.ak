use aiken/collection/dict
use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use cardano/address.{Script}
use cardano/assets.{PolicyId}
use cardano/script_context.{ScriptContext, Withdrawing}
use cardano/transaction.{
  DatumHash, InlineDatum, Input, Output, OutputReference, Transaction,
}
use invoice_veil/registry.{
  Amend, Available, Cancel, Cancelled, Close, Closed, Defaulted, MarkDefaulted,
  Pledge, Pledged, Register, RegistryAction, RegistryDatum, RegistryMintAction,
  valid_registration, valid_transition,
}

fn registry_outputs(
  outputs: List<Output>,
  policy_id: PolicyId,
  invoice_key: ByteArray,
) -> List<Output> {
  outputs
    |> list.filter(
        fn(output) {
          assets.quantity_of(output.value, policy_id, invoice_key) != 0
        },
      )
}

fn registry_inputs(
  inputs: List<Input>,
  policy_id: PolicyId,
  invoice_key: ByteArray,
) -> List<Input> {
  inputs
    |> list.filter(
        fn(input) {
          assets.quantity_of(input.output.value, policy_id, invoice_key) != 0
        },
      )
}

fn inline_registry_datum(output: Output) -> RegistryDatum {
  expect InlineDatum(data) = output.datum
  expect datum: RegistryDatum = data
  datum
}

fn registration_is_valid(
  registration: RegistryDatum,
  policy_id: PolicyId,
  self: Transaction,
) -> Bool {
  let policy_tokens = assets.tokens(self.mint, policy_id)
  let matching_outputs = registry_outputs(
    self.outputs,
    policy_id,
    registration.invoice_key,
  )
  expect [registry_output] = matching_outputs
  and {
    valid_registration(registration),
    list.has(self.extra_signatories, registration.buyer),
    dict.size(policy_tokens) == 1,
    dict.get(policy_tokens, registration.invoice_key) == Some(1),
    registry_output.address.payment_credential == Script(policy_id),
    registry_output.address.stake_credential == None,
    assets.quantity_of(
      registry_output.value,
      policy_id,
      registration.invoice_key,
    ) == 1,
    dict.size(assets.tokens(registry_output.value, policy_id)) == 1,
    inline_registry_datum(registry_output) == registration,
  }
}

fn transition_is_valid(
  datum: Option<RegistryDatum>,
  action: RegistryAction,
  own_reference: OutputReference,
  self: Transaction,
) -> Bool {
  expect Some(current) = datum
  let own_input = transaction.resolve_input(self.inputs, own_reference)
  expect InlineDatum(input_data) = own_input.datum
  expect inline_current: RegistryDatum = input_data
  expect Script(policy_id) = own_input.address.payment_credential
  let matching_inputs = registry_inputs(
    self.inputs,
    policy_id,
    current.invoice_key,
  )
  let matching_outputs = registry_outputs(
    self.outputs,
    policy_id,
    current.invoice_key,
  )
  expect [authenticated_input] = matching_inputs
  expect [successor] = matching_outputs
  let next = inline_registry_datum(successor)
  and {
    inline_current == current,
    authenticated_input.output_reference == own_reference,
    assets.quantity_of(own_input.value, policy_id, current.invoice_key) == 1,
    dict.size(assets.tokens(own_input.value, policy_id)) == 1,
    dict.is_empty(assets.tokens(self.mint, policy_id)),
    successor.address == own_input.address,
    assets.quantity_of(successor.value, policy_id, current.invoice_key) == 1,
    dict.size(assets.tokens(successor.value, policy_id)) == 1,
    valid_transition(current, action, next, self.extra_signatories),
  }
}

/// One Plutus V3 script supplies both the registry-token policy and spending
/// validator. Its hash is both policy id and payment script hash, avoiding a
/// circular script dependency.
validator invoice_registry {
  mint(redeemer: RegistryMintAction, policy_id: PolicyId, self: Transaction) {
    let Register(registration) = redeemer
    registration_is_valid(registration, policy_id, self)
  }

  spend(
    datum: Option<RegistryDatum>,
    action: RegistryAction,
    own_reference: OutputReference,
    self: Transaction,
  ) {
    transition_is_valid(datum, action, own_reference, self)
  }

  else(_) {
    fail
  }
}

const test_policy = #"dddddddddddddddddddddddddddddddddddddddddddddddddddddddd"

const other_policy = #"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"

const test_invoice_key =
  #"1111111111111111111111111111111111111111111111111111111111111111"

const other_invoice_key =
  #"9999999999999999999999999999999999999999999999999999999999999999"

const test_commitment =
  #"2222222222222222222222222222222222222222222222222222222222222222"

const test_supplier =
  #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const test_buyer = #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

const test_lender = #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

const test_transaction_id =
  #"abababababababababababababababababababababababababababababababab"

fn test_available_datum() -> RegistryDatum {
  RegistryDatum {
    invoice_key: test_invoice_key,
    commitment: test_commitment,
    supplier: test_supplier,
    buyer: test_buyer,
    lender: None,
    state: Available,
    version: 0,
  }
}

fn test_reference() -> OutputReference {
  OutputReference { transaction_id: test_transaction_id, output_index: 0 }
}

fn test_registry_output(
  datum: RegistryDatum,
  policy_id: PolicyId,
  invoice_key: ByteArray,
  quantity: Int,
) -> Output {
  Output {
    address: address.from_script(test_policy),
    value: assets.from_lovelace(2_000_000)
      |> assets.add(policy_id, invoice_key, quantity),
    datum: InlineDatum(datum),
    reference_script: None,
  }
}

fn test_registration_transaction(
  datum: RegistryDatum,
  quantity: Int,
  signatories: List<VerificationKeyHash>,
) -> Transaction {
  Transaction {
    ..transaction.placeholder,
    mint: assets.from_asset(test_policy, datum.invoice_key, quantity),
    outputs: [
      test_registry_output(datum, test_policy, datum.invoice_key, quantity),
    ],
    extra_signatories: signatories,
  }
}

fn test_pledged_datum() -> RegistryDatum {
  RegistryDatum {
    ..test_available_datum(),
    lender: Some(test_lender),
    state: Pledged,
  }
}

fn test_spend_transaction(
  current: RegistryDatum,
  next: RegistryDatum,
  input_policy: PolicyId,
  output_policy: PolicyId,
  signatories: List<VerificationKeyHash>,
) -> Transaction {
  let input = Input {
    output_reference: test_reference(),
    output: test_registry_output(current, input_policy, current.invoice_key, 1),
  }
  Transaction {
    ..transaction.placeholder,
    inputs: [input],
    outputs: [test_registry_output(next, output_policy, next.invoice_key, 1)],
    extra_signatories: signatories,
  }
}

test validator_accepts_authorized_registration() {
  let datum = test_available_datum()
  invoice_registry.mint(
    Register(datum),
    test_policy,
    test_registration_transaction(datum, 1, [test_buyer]),
  )
}

test validator_registration_requires_buyer_signature() fail {
  let datum = test_available_datum()
  expect
    invoice_registry.mint(
      Register(datum),
      test_policy,
      test_registration_transaction(datum, 1, [test_supplier]),
    )
}

test validator_registration_rejects_wrong_quantity() fail {
  let datum = test_available_datum()
  expect
    invoice_registry.mint(
      Register(datum),
      test_policy,
      test_registration_transaction(datum, 2, [test_buyer]),
    )
}

test validator_registration_rejects_wrong_asset_name() fail {
  let datum = test_available_datum()
  let tx = Transaction {
    ..test_registration_transaction(datum, 1, [test_buyer]),
    mint: assets.from_asset(test_policy, other_invoice_key, 1),
  }
  expect invoice_registry.mint(Register(datum), test_policy, tx)
}

test validator_registration_rejects_multiple_outputs() fail {
  let datum = test_available_datum()
  let output = test_registry_output(datum, test_policy, datum.invoice_key, 1)
  let tx = Transaction {
    ..test_registration_transaction(datum, 1, [test_buyer]),
    outputs: [output, output],
  }
  expect invoice_registry.mint(Register(datum), test_policy, tx)
}

test validator_registration_rejects_wrong_destination() fail {
  let datum = test_available_datum()
  let output = Output {
    ..test_registry_output(datum, test_policy, datum.invoice_key, 1),
    address: address.from_verification_key(test_buyer),
  }
  let tx = Transaction {
    ..test_registration_transaction(datum, 1, [test_buyer]),
    outputs: [output],
  }
  expect invoice_registry.mint(Register(datum), test_policy, tx)
}

test validator_accepts_first_pledge() {
  let current = test_available_datum()
  let next = test_pledged_datum()
  invoice_registry.spend(
    Some(current),
    Pledge(test_lender),
    test_reference(),
    test_spend_transaction(
      current,
      next,
      test_policy,
      test_policy,
      [test_supplier, test_lender],
    ),
  )
}

test validator_rejects_missing_registry_token() fail {
  let current = test_available_datum()
  let next = test_pledged_datum()
  expect
    invoice_registry.spend(
      Some(current),
      Pledge(test_lender),
      test_reference(),
      test_spend_transaction(
        current,
        next,
        other_policy,
        test_policy,
        [test_supplier, test_lender],
      ),
    )
}

test validator_rejects_registry_token_substitution() fail {
  let current = test_available_datum()
  let next = test_pledged_datum()
  expect
    invoice_registry.spend(
      Some(current),
      Pledge(test_lender),
      test_reference(),
      test_spend_transaction(
        current,
        next,
        test_policy,
        other_policy,
        [test_supplier, test_lender],
      ),
    )
}

test validator_rejects_multiple_successors() fail {
  let current = test_available_datum()
  let next = test_pledged_datum()
  let output = test_registry_output(next, test_policy, next.invoice_key, 1)
  let tx = Transaction {
    ..test_spend_transaction(
      current,
      next,
      test_policy,
      test_policy,
      [test_supplier, test_lender],
    ),
    outputs: [output, output],
  }
  expect
    invoice_registry.spend(
      Some(current),
      Pledge(test_lender),
      test_reference(),
      tx,
    )
}

test validator_rejects_token_burning_during_transition() fail {
  let current = test_available_datum()
  let next = test_pledged_datum()
  let tx = Transaction {
    ..test_spend_transaction(
      current,
      next,
      test_policy,
      test_policy,
      [test_supplier, test_lender],
    ),
    mint: assets.from_asset(test_policy, test_invoice_key, -1),
  }
  expect
    invoice_registry.spend(
      Some(current),
      Pledge(test_lender),
      test_reference(),
      tx,
    )
}

test validator_rejects_double_satisfaction() fail {
  let current = test_available_datum()
  let next = test_pledged_datum()
  let original = test_spend_transaction(
    current,
    next,
    test_policy,
    test_policy,
    [test_supplier, test_lender],
  )
  let second_input = Input {
    output_reference: OutputReference {
      transaction_id: test_transaction_id,
      output_index: 1,
    },
    output: test_registry_output(current, test_policy, current.invoice_key, 1),
  }
  let tx = Transaction { ..original, inputs: [second_input, ..original.inputs] }
  expect
    invoice_registry.spend(
      Some(current),
      Pledge(test_lender),
      test_reference(),
      tx,
    )
}

const test_amended_commitment =
  #"3333333333333333333333333333333333333333333333333333333333333333"

fn test_transition_cases() -> List<
  (RegistryDatum, RegistryAction, RegistryDatum, List<VerificationKeyHash>),
> {
  let available = test_available_datum()
  let pledged = test_pledged_datum()
  let defaulted = RegistryDatum { ..pledged, state: Defaulted }
  let closed = RegistryDatum { ..pledged, state: Closed }
  let cancelled = RegistryDatum { ..available, state: Cancelled }
  let amended = RegistryDatum {
    ..available,
    commitment: test_amended_commitment,
    version: 1,
  }
  [
    (
      available,
      Amend(test_amended_commitment),
      amended,
      [test_buyer, test_supplier],
    ),
    (available, Pledge(test_lender), pledged, [test_supplier, test_lender]),
    (pledged, MarkDefaulted, defaulted, [test_lender]),
    (pledged, Close, closed, [test_lender]),
    (defaulted, Close, closed, [test_lender]),
    (available, Cancel, cancelled, [test_buyer, test_supplier]),
  ]
}

fn spend_test_record(
  current: RegistryDatum,
  action: RegistryAction,
  next: RegistryDatum,
  signatories: List<VerificationKeyHash>,
) -> Bool {
  invoice_registry.spend(
    Some(current),
    action,
    test_reference(),
    test_spend_transaction(current, next, test_policy, test_policy, signatories),
  )
}

fn accept_transition_case(case_index: Int) -> Bool {
  expect Some((current, action, next, signers)) = list.at(
    test_transition_cases(),
    case_index,
  )
  spend_test_record(current, action, next, signers)
}

test validator_accepts_amend() {
  accept_transition_case(0)
}

test validator_accepts_mark_defaulted() {
  accept_transition_case(2)
}

test validator_accepts_close_from_pledged() {
  accept_transition_case(3)
}

test validator_accepts_close_from_defaulted() {
  accept_transition_case(4)
}

test validator_accepts_cancel() {
  accept_transition_case(5)
}

test validator_requires_each_signer_for_every_transition() {
  test_transition_cases()
    |> list.all(
        fn(row) {
          let (current, action, next, signers) = row
          list.all(
            signers,
            fn(signer) {
              let others = list.filter(signers, fn(key) { key != signer })
              !spend_test_record(current, action, next, others) && !spend_test_record(
                current,
                action,
                next,
                [other_policy, ..others],
              )
            },
          )
        },
      )
}

test validator_rejects_invalid_states_and_tampering_for_every_transition() {
  let pledged = test_pledged_datum()
  let closed = RegistryDatum { ..pledged, state: Closed }
  let cancelled = RegistryDatum { ..test_available_datum(), state: Cancelled }
  test_transition_cases()
    |> list.all(
        fn(row) {
          let (current, action, next, signers) = row
          let wrong_destination = if next.state == Closed {
            RegistryDatum { ..next, state: Pledged }
          } else if next.state == Cancelled {
            RegistryDatum { ..next, state: Available }
          } else {
            RegistryDatum { ..next, state: Closed, lender: Some(test_lender) }
          }
          and {
            !spend_test_record(closed, action, next, signers),
            !spend_test_record(cancelled, action, next, signers),
            !spend_test_record(current, action, wrong_destination, signers),
            !spend_test_record(
              current,
              action,
              RegistryDatum { ..next, buyer: other_policy },
              signers,
            ),
            !spend_test_record(
              current,
              action,
              RegistryDatum { ..next, commitment: #"00" },
              signers,
            ),
          }
        },
      )
}

test validator_rejects_pledge_from_all_non_available_states() {
  let pledged = test_pledged_datum()
  let sources = [
    pledged,
    RegistryDatum { ..pledged, state: Defaulted },
    RegistryDatum { ..pledged, state: Closed },
    RegistryDatum { ..test_available_datum(), state: Cancelled },
  ]
  list.all(
    sources,
    fn(current) {
      !spend_test_record(
        current,
        Pledge(test_lender),
        pledged,
        [test_supplier, test_lender],
      )
    },
  )
}

test validator_rejects_pledge_field_changes() {
  let available = test_available_datum()
  let pledged = test_pledged_datum()
  let altered = [
    RegistryDatum { ..pledged, lender: Some(test_buyer) },
    RegistryDatum { ..pledged, commitment: test_amended_commitment },
    RegistryDatum { ..pledged, version: 1 },
    RegistryDatum { ..pledged, supplier: test_buyer },
  ]
  list.all(
    altered,
    fn(next) {
      !spend_test_record(
        available,
        Pledge(test_lender),
        next,
        [test_supplier, test_lender],
      )
    },
  )
}

test validator_rejects_pledge_with_replaced_invoice_identity() fail {
  let next = RegistryDatum {
    ..test_pledged_datum(),
    invoice_key: other_invoice_key,
  }
  expect
    spend_test_record(
      test_available_datum(),
      Pledge(test_lender),
      next,
      [test_supplier, test_lender],
    )
}

test validator_rejects_invalid_registration_datums() {
  let datum = test_available_datum()
  let malformed = [
    RegistryDatum { ..datum, invoice_key: #"00" },
    RegistryDatum { ..datum, commitment: #"00" },
    RegistryDatum { ..datum, supplier: #"00" },
    RegistryDatum { ..datum, version: 1 },
    test_pledged_datum(),
  ]
  list.all(
    malformed,
    fn(initial) {
      !invoice_registry.mint(
        Register(initial),
        test_policy,
        test_registration_transaction(initial, 1, [test_buyer]),
      )
    },
  )
}

test validator_represents_buyer_and_api_uniqueness_trust() {
  let datum = test_available_datum()
  let first = test_registration_transaction(datum, 1, [test_buyer])
  let another_registration = RegistryDatum {
    ..datum,
    commitment: test_amended_commitment,
  }
  let second = test_registration_transaction(
    another_registration,
    1,
    [test_buyer],
  )
  // Independent transactions can each satisfy the mint policy for the same key.
  and {
    invoice_registry.mint(Register(datum), test_policy, first),
    invoice_registry.mint(Register(another_registration), test_policy, second),
  }
}

test validator_rejects_additional_registry_asset_mint() {
  let datum = test_available_datum()
  let original = test_registration_transaction(datum, 1, [test_buyer])
  let tx = Transaction {
    ..original,
    mint: assets.add(original.mint, test_policy, other_invoice_key, 1),
  }
  !invoice_registry.mint(Register(datum), test_policy, tx)
}

test validator_rejects_standalone_burn() fail {
  let datum = test_available_datum()
  let tx = Transaction {
    ..transaction.placeholder,
    mint: assets.from_asset(test_policy, datum.invoice_key, -1),
  }
  expect invoice_registry.mint(Register(datum), test_policy, tx)
}

test validator_rejects_invalid_successor_address_or_quantity() {
  let current = test_available_datum()
  let next = test_pledged_datum()
  let original = test_spend_transaction(
    current,
    next,
    test_policy,
    test_policy,
    [test_supplier, test_lender],
  )
  let output = test_registry_output(next, test_policy, next.invoice_key, 1)
  let incorrect = [
    Output { ..output, address: address.from_script(other_policy) },
    test_registry_output(next, test_policy, next.invoice_key, 2),
  ]
  list.all(
    incorrect,
    fn(successor) {
      let tx = Transaction { ..original, outputs: [successor] }
      !invoice_registry.spend(
        Some(current),
        Pledge(test_lender),
        test_reference(),
        tx,
      )
    },
  )
}

test validator_rejects_tokenless_successor() fail {
  let current = test_available_datum()
  let next = test_pledged_datum()
  let original = test_spend_transaction(
    current,
    next,
    test_policy,
    test_policy,
    [test_supplier, test_lender],
  )
  let output = test_registry_output(next, test_policy, next.invoice_key, 0)
  let tx = Transaction { ..original, outputs: [output] }
  expect
    invoice_registry.spend(
      Some(current),
      Pledge(test_lender),
      test_reference(),
      tx,
    )
}

test validator_rejects_unsupported_handler() fail {
  invoice_registry.else(
    ScriptContext {
      transaction: transaction.placeholder,
      redeemer: 0,
      info: Withdrawing(Script(test_policy)),
    },
  )
}

test validator_requires_a_distinct_successor_for_each_invoice() fail {
  let current = test_available_datum()
  let next = test_pledged_datum()
  let second = RegistryDatum { ..current, invoice_key: other_invoice_key }
  let second_reference = OutputReference { ..test_reference(), output_index: 1 }
  let second_input = Input {
    output_reference: second_reference,
    output: test_registry_output(second, test_policy, second.invoice_key, 1),
  }
  let original = test_spend_transaction(
    current,
    next,
    test_policy,
    test_policy,
    [test_supplier, test_lender],
  )
  let tx = Transaction { ..original, inputs: [second_input, ..original.inputs] }
  expect
    invoice_registry.spend(
      Some(current),
      Pledge(test_lender),
      test_reference(),
      tx,
    )
  expect
    invoice_registry.spend(
      Some(second),
      Pledge(test_lender),
      second_reference,
      tx,
    )
}

test validator_rejects_non_registry_successor_datum() fail {
  let current = test_available_datum()
  let next = test_pledged_datum()
  let original = test_spend_transaction(
    current,
    next,
    test_policy,
    test_policy,
    [test_supplier, test_lender],
  )
  let successor = Output {
    ..test_registry_output(next, test_policy, next.invoice_key, 1),
    datum: InlineDatum(0),
  }
  let tx = Transaction { ..original, outputs: [successor] }
  expect
    invoice_registry.spend(
      Some(current),
      Pledge(test_lender),
      test_reference(),
      tx,
    )
}

fn spend_without_registry_token(case_index: Int) -> Bool {
  // A valid transition fixture with the consumed token replaced by another
  // policy's token at the same address. The successor and signers stay valid.
  expect Some(row) = list.at(test_transition_cases(), case_index)
  let (current, action, next, signers) = row
  let tx = test_spend_transaction(
    current,
    next,
    other_policy,
    test_policy,
    signers,
  )
  invoice_registry.spend(Some(current), action, test_reference(), tx)
}

test validator_rejects_amend_of_unauthenticated_input() fail {
  expect spend_without_registry_token(0)
}

test validator_rejects_default_of_unauthenticated_input() fail {
  expect spend_without_registry_token(2)
}

test validator_rejects_close_pledged_of_unauthenticated_input() fail {
  expect spend_without_registry_token(3)
}

test validator_rejects_close_defaulted_of_unauthenticated_input() fail {
  expect spend_without_registry_token(4)
}

test validator_rejects_cancel_of_unauthenticated_input() fail {
  expect spend_without_registry_token(5)
}

fn audit_states() -> List<RegistryDatum> {
  let available = test_available_datum()
  let pledged = test_pledged_datum()
  [
    available,
    pledged,
    RegistryDatum { ..pledged, state: Defaulted },
    RegistryDatum { ..pledged, state: Closed },
    RegistryDatum { ..available, state: Cancelled },
  ]
}

test audit_exact_spending_state_matrix() {
  // Test every source and destination with otherwise eligible fields and all role signatures.
  list.all(
    [
      Amend(test_amended_commitment),
      Pledge(test_lender),
      MarkDefaulted,
      Close,
      Cancel,
    ],
    fn(action) {
      list.all(
        audit_states(),
        fn(current) {
          list.all(
            audit_states(),
            fn(candidate) {
              let next = when action is {
                Amend(commitment) ->
                  RegistryDatum {
                    ..candidate,
                    commitment,
                    version: current.version + 1,
                  }
                _ -> candidate
              }
              let allowed = when action is {
                Amend(_) ->
                  current.state == Available && next.state == Available
                Pledge(_) -> current.state == Available && next.state == Pledged
                MarkDefaulted ->
                  current.state == Pledged && next.state == Defaulted
                Close ->
                  ( current.state == Pledged || current.state == Defaulted ) && next.state == Closed
                Cancel -> current.state == Available && next.state == Cancelled
              }
              spend_test_record(
                current,
                action,
                next,
                [test_buyer, test_supplier, test_lender],
              ) == allowed
            },
          )
        },
      )
    },
  )
}

test audit_spend_preserves_transition_specific_fields() {
  list.all(
    test_transition_cases(),
    fn(row) {
      let (current, action, next, signers) = row
      let changed_commitment = if next.commitment == test_commitment {
        test_amended_commitment
      } else {
        test_commitment
      }
      let changed_lender = if next.lender == None {
        Some(test_lender)
      } else {
        Some(test_supplier)
      }
      let alterations = [
        RegistryDatum { ..next, supplier: other_policy },
        RegistryDatum { ..next, commitment: changed_commitment },
        RegistryDatum { ..next, version: next.version + 1 },
        RegistryDatum { ..next, lender: changed_lender },
      ]
      list.all(
        alterations,
        fn(altered) { !spend_test_record(current, action, altered, signers) },
      )
    },
  )
}

test audit_financed_outputs_require_the_recorded_lender() {
  list.all(
    test_transition_cases(),
    fn(row) {
      let (current, action, next, signers) = row
      when action is {
        MarkDefaulted | Close -> and {
            !spend_test_record(
              current,
              action,
              RegistryDatum { ..next, lender: None },
              signers,
            ),
            !spend_test_record(
              current,
              action,
              RegistryDatum { ..next, lender: Some(other_policy) },
              [other_policy],
            ),
          }
        _ -> True
      }
    },
  )
}

test audit_overlapping_roles_and_duplicate_signer_entries() {
  let current = RegistryDatum { ..test_available_datum(), buyer: test_supplier }
  let cancelled = RegistryDatum { ..current, state: Cancelled }
  let pledged = RegistryDatum {
    ..current,
    lender: Some(test_supplier),
    state: Pledged,
  }
  and {
    spend_test_record(current, Cancel, cancelled, [test_supplier]),
    spend_test_record(current, Pledge(test_supplier), pledged, [test_supplier]),
    !spend_test_record(
      test_available_datum(),
      Pledge(test_lender),
      test_pledged_datum(),
      [test_supplier, test_supplier],
    ),
  }
}

test audit_registration_allows_unrelated_mint_output_and_signer() {
  let current = test_available_datum()
  let original = test_registration_transaction(
    current,
    1,
    [other_policy, test_buyer],
  )
  let unrelated_output = Output {
    ..test_registry_output(current, other_policy, other_invoice_key, 1),
    address: address.from_verification_key(other_policy),
  }
  let tx = Transaction {
    ..original,
    mint: assets.add(original.mint, other_policy, other_invoice_key, 1),
    outputs: [unrelated_output, ..original.outputs],
  }
  invoice_registry.mint(Register(current), test_policy, tx)
}

test audit_registration_rejects_stake_credential_or_divergent_datum() {
  let current = test_available_datum()
  let original = test_registration_transaction(current, 1, [test_buyer])
  let output = test_registry_output(
    current,
    test_policy,
    current.invoice_key,
    1,
  )
  let alternate_outputs = [
    Output {
      ..output,
      address: address.with_delegation_key(output.address, test_buyer),
    },
    Output {
      ..output,
      datum: InlineDatum(RegistryDatum { ..current, buyer: other_policy }),
    },
  ]
  list.all(
    alternate_outputs,
    fn(alternate) {
      let tx = Transaction { ..original, outputs: [alternate] }
      !invoice_registry.mint(Register(current), test_policy, tx)
    },
  )
}

test audit_register_requires_inline_datum() fail {
  let current = test_available_datum()
  let original = test_registration_transaction(current, 1, [test_buyer])
  let output = test_registry_output(
    current,
    test_policy,
    current.invoice_key,
    1,
  )
  let hashed = Output { ..output, datum: DatumHash(test_commitment) }
  let tx = Transaction { ..original, outputs: [hashed] }
  expect invoice_registry.mint(Register(current), test_policy, tx)
}

test audit_pledge_requires_inline_successor_datum() fail {
  let current = test_available_datum()
  let next = test_pledged_datum()
  let original = test_spend_transaction(
    current,
    next,
    test_policy,
    test_policy,
    [test_supplier, test_lender],
  )
  let output = test_registry_output(next, test_policy, next.invoice_key, 1)
  let hashed = Output { ..output, datum: DatumHash(test_commitment) }
  let tx = Transaction { ..original, outputs: [hashed] }
  expect
    invoice_registry.spend(
      Some(current),
      Pledge(test_lender),
      test_reference(),
      tx,
    )
}

test audit_pledge_rejects_excess_input_tokens_and_full_address_change() {
  let current = test_available_datum()
  let next = test_pledged_datum()
  let original = test_spend_transaction(
    current,
    next,
    test_policy,
    test_policy,
    [test_supplier, test_lender],
  )
  let input = test_registry_output(current, test_policy, current.invoice_key, 1)
  let extra_inputs = [
    Output {
      ..input,
      value: assets.add(input.value, test_policy, current.invoice_key, 1),
    },
    Output {
      ..input,
      value: assets.add(input.value, test_policy, other_invoice_key, 1),
    },
  ]
  let output = test_registry_output(next, test_policy, next.invoice_key, 1)
  let changed = Output {
    ..output,
    address: address.with_delegation_key(output.address, test_buyer),
  }
  let moved = Transaction { ..original, outputs: [changed] }
  and {
    !invoice_registry.spend(
      Some(current),
      Pledge(test_lender),
      test_reference(),
      moved,
    ),
    list.all(
      extra_inputs,
      fn(candidate) {
        let input = Input {
          output_reference: test_reference(),
          output: candidate,
        }
        let tx = Transaction { ..original, inputs: [input] }
        !invoice_registry.spend(
          Some(current),
          Pledge(test_lender),
          test_reference(),
          tx,
        )
      },
    ),
  }
}

test audit_distinct_invoices_can_each_continue_in_one_transaction() {
  let current = test_available_datum()
  let next = test_pledged_datum()
  let second = RegistryDatum { ..current, invoice_key: other_invoice_key }
  let second_next = RegistryDatum { ..next, invoice_key: other_invoice_key }
  let second_reference = OutputReference { ..test_reference(), output_index: 1 }
  let second_input = Input {
    output_reference: second_reference,
    output: test_registry_output(second, test_policy, second.invoice_key, 1),
  }
  let original = test_spend_transaction(
    current,
    next,
    test_policy,
    test_policy,
    [test_supplier, test_lender],
  )
  let tx = Transaction {
    ..original,
    inputs: [second_input, ..original.inputs],
    outputs: [
      test_registry_output(second_next, test_policy, second_next.invoice_key, 1),
      ..original.outputs
    ],
  }
  and {
    invoice_registry.spend(
      Some(current),
      Pledge(test_lender),
      test_reference(),
      tx,
    ),
    invoice_registry.spend(
      Some(second),
      Pledge(test_lender),
      second_reference,
      tx,
    ),
  }
}

test audit_pledge_requires_input_asset_name_to_match_datum() fail {
  let current = test_available_datum()
  let next = test_pledged_datum()
  let original = test_spend_transaction(
    current,
    next,
    test_policy,
    test_policy,
    [test_supplier, test_lender],
  )
  let input = Input {
    output_reference: test_reference(),
    output: test_registry_output(current, test_policy, other_invoice_key, 1),
  }
  let tx = Transaction { ..original, inputs: [input] }
  expect
    invoice_registry.spend(
      Some(current),
      Pledge(test_lender),
      test_reference(),
      tx,
    )
}
