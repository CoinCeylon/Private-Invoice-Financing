use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use aiken/primitive/bytearray

/// Frozen on-chain registry states from docs/interfaces.md section 3.
/// Constructor indices are part of the off-chain serialization contract.
pub type RegistryState {
  Available
  Pledged
  Defaulted
  Closed
  Cancelled
}

/// Datum held by the single registry-token UTxO for an invoice.
/// Constructor 0 fields, in order: invoice_key, commitment, supplier, buyer,
/// lender, state, version.
pub type RegistryDatum {
  RegistryDatum {
    invoice_key: ByteArray,
    commitment: ByteArray,
    supplier: VerificationKeyHash,
    buyer: VerificationKeyHash,
    lender: Option<VerificationKeyHash>,
    state: RegistryState,
    version: Int,
  }
}

/// Registration is the only permitted minting operation.
pub type RegistryMintAction {
  Register(RegistryDatum)
}

/// Spending constructor order is frozen for future Mesh encoding.
pub type RegistryAction {
  Amend(ByteArray)
  Pledge(VerificationKeyHash)
  MarkDefaulted
  Close
  Cancel
}

const invoice_key_bytes = 32

const commitment_bytes = 32

const key_hash_bytes = 28

fn valid_key_hash(hash: VerificationKeyHash) -> Bool {
  bytearray.length(hash) == key_hash_bytes
}

/// Validate public datum shape and state-specific invariants.
pub fn valid_datum(datum: RegistryDatum) -> Bool {
  and {
    bytearray.length(datum.invoice_key) == invoice_key_bytes,
    bytearray.length(datum.commitment) == commitment_bytes,
    valid_key_hash(datum.supplier),
    valid_key_hash(datum.buyer),
    datum.version >= 0,
    when datum.state is {
      Available -> datum.lender == None
      Cancelled -> datum.lender == None
      Pledged ->
        when datum.lender is {
          Some(lender) -> valid_key_hash(lender)
          None -> False
        }
      Defaulted ->
        when datum.lender is {
          Some(lender) -> valid_key_hash(lender)
          None -> False
        }
      Closed ->
        when datum.lender is {
          Some(lender) -> valid_key_hash(lender)
          None -> False
        }
    },
  }
}

/// Registration starts at Available, with no lender and version zero.
pub fn valid_registration(datum: RegistryDatum) -> Bool {
  and {
    valid_datum(datum),
    datum.state == Available,
    datum.lender == None,
    datum.version == 0,
  }
}

fn signed_by(
  signatories: List<VerificationKeyHash>,
  signer: VerificationKeyHash,
) -> Bool {
  list.has(signatories, signer)
}

fn immutable_fields_equal(current: RegistryDatum, next: RegistryDatum) -> Bool {
  and {
    current.invoice_key == next.invoice_key,
    current.supplier == next.supplier,
    current.buyer == next.buyer,
  }
}

/// Validate a lifecycle transition and its actual transaction signatories.
/// No time rule is applied because the frozen interface defines none.
pub fn valid_transition(
  current: RegistryDatum,
  action: RegistryAction,
  next: RegistryDatum,
  signatories: List<VerificationKeyHash>,
) -> Bool {
  and {
    valid_datum(current),
    valid_datum(next),
    immutable_fields_equal(current, next),
    when action is {
      Amend(new_commitment) -> and {
          current.state == Available,
          current.lender == None,
          bytearray.length(new_commitment) == commitment_bytes,
          next.commitment == new_commitment,
          next.lender == None,
          next.state == Available,
          next.version == current.version + 1,
          signed_by(signatories, current.buyer),
          signed_by(signatories, current.supplier),
        }
      Pledge(lender) -> and {
          current.state == Available,
          current.lender == None,
          valid_key_hash(lender),
          next.commitment == current.commitment,
          next.lender == Some(lender),
          next.state == Pledged,
          next.version == current.version,
          signed_by(signatories, current.supplier),
          signed_by(signatories, lender),
        }
      MarkDefaulted ->
        when current.lender is {
          None -> False
          Some(lender) -> and {
              current.state == Pledged,
              next.commitment == current.commitment,
              next.lender == current.lender,
              next.state == Defaulted,
              next.version == current.version,
              signed_by(signatories, lender),
            }
        }
      Close ->
        when current.lender is {
          None -> False
          Some(lender) -> and {
              or {
                current.state == Pledged,
                current.state == Defaulted,
              },
              next.commitment == current.commitment,
              next.lender == current.lender,
              next.state == Closed,
              next.version == current.version,
              signed_by(signatories, lender),
            }
        }
      Cancel -> and {
          current.state == Available,
          current.lender == None,
          next.commitment == current.commitment,
          next.lender == None,
          next.state == Cancelled,
          next.version == current.version,
          signed_by(signatories, current.buyer),
          signed_by(signatories, current.supplier),
        }
    },
  }
}

const sample_invoice_key =
  #"1111111111111111111111111111111111111111111111111111111111111111"

const sample_commitment =
  #"2222222222222222222222222222222222222222222222222222222222222222"

const amended_commitment =
  #"3333333333333333333333333333333333333333333333333333333333333333"

const sample_supplier =
  #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const sample_buyer = #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

const sample_lender =
  #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

fn available_datum() -> RegistryDatum {
  RegistryDatum {
    invoice_key: sample_invoice_key,
    commitment: sample_commitment,
    supplier: sample_supplier,
    buyer: sample_buyer,
    lender: None,
    state: Available,
    version: 0,
  }
}

test valid_registration_shape() {
  valid_registration(available_datum())
}

test malformed_invoice_key_is_rejected() fail {
  let datum = RegistryDatum { ..available_datum(), invoice_key: #"00" }
  expect valid_registration(datum)
}

test malformed_commitment_is_rejected() fail {
  let datum = RegistryDatum { ..available_datum(), commitment: #"00" }
  expect valid_registration(datum)
}

test valid_amendment() {
  let current = available_datum()
  let next = RegistryDatum {
    ..current,
    commitment: amended_commitment,
    version: 1,
  }
  valid_transition(
    current,
    Amend(amended_commitment),
    next,
    [sample_buyer, sample_supplier],
  )
}

test amendment_requires_both_signers() fail {
  let current = available_datum()
  let next = RegistryDatum {
    ..current,
    commitment: amended_commitment,
    version: 1,
  }
  expect
    valid_transition(current, Amend(amended_commitment), next, [sample_buyer])
}

test amendment_rejects_invoice_identity_change() fail {
  let current = available_datum()
  let next = RegistryDatum {
    ..current,
    invoice_key: amended_commitment,
    commitment: amended_commitment,
    version: 1,
  }
  expect
    valid_transition(
      current,
      Amend(amended_commitment),
      next,
      [sample_buyer, sample_supplier],
    )
}

test valid_first_pledge() {
  let current = available_datum()
  let next = RegistryDatum {
    ..current,
    lender: Some(sample_lender),
    state: Pledged,
  }
  valid_transition(
    current,
    Pledge(sample_lender),
    next,
    [sample_supplier, sample_lender],
  )
}

test second_pledge_is_rejected() fail {
  let current = RegistryDatum {
    ..available_datum(),
    lender: Some(sample_lender),
    state: Pledged,
  }
  expect
    valid_transition(
      current,
      Pledge(sample_lender),
      current,
      [sample_supplier, sample_lender],
    )
}

test pledge_rejects_commitment_tampering() fail {
  let current = available_datum()
  let next = RegistryDatum {
    ..current,
    commitment: amended_commitment,
    lender: Some(sample_lender),
    state: Pledged,
  }
  expect
    valid_transition(
      current,
      Pledge(sample_lender),
      next,
      [sample_supplier, sample_lender],
    )
}

test pledge_requires_supplier_and_lender() fail {
  let current = available_datum()
  let next = RegistryDatum {
    ..current,
    lender: Some(sample_lender),
    state: Pledged,
  }
  expect
    valid_transition(current, Pledge(sample_lender), next, [sample_supplier])
}

test pledge_rejects_unauthorized_recipient() fail {
  let current = available_datum()
  let next = RegistryDatum {
    ..current,
    lender: Some(sample_buyer),
    state: Pledged,
  }
  expect
    valid_transition(
      current,
      Pledge(sample_lender),
      next,
      [sample_supplier, sample_lender],
    )
}

test valid_default_and_close() {
  let pledged = RegistryDatum {
    ..available_datum(),
    lender: Some(sample_lender),
    state: Pledged,
  }
  let defaulted = RegistryDatum { ..pledged, state: Defaulted }
  let closed = RegistryDatum { ..defaulted, state: Closed }
  and {
    valid_transition(pledged, MarkDefaulted, defaulted, [sample_lender]),
    valid_transition(defaulted, Close, closed, [sample_lender]),
  }
}

test default_requires_pledged_source() fail {
  let current = available_datum()
  let next = RegistryDatum { ..current, state: Defaulted }
  expect valid_transition(current, MarkDefaulted, next, [sample_lender])
}

test default_requires_recorded_lender() fail {
  let current = RegistryDatum {
    ..available_datum(),
    lender: Some(sample_lender),
    state: Pledged,
  }
  let next = RegistryDatum { ..current, state: Defaulted }
  expect valid_transition(current, MarkDefaulted, next, [sample_buyer])
}

test close_rejects_available_source() fail {
  let current = available_datum()
  let next = RegistryDatum { ..current, state: Closed }
  expect valid_transition(current, Close, next, [sample_lender])
}

test close_requires_recorded_lender() fail {
  let current = RegistryDatum {
    ..available_datum(),
    lender: Some(sample_lender),
    state: Pledged,
  }
  let next = RegistryDatum { ..current, state: Closed }
  expect valid_transition(current, Close, next, [sample_buyer])
}

test valid_cancel() {
  let current = available_datum()
  let next = RegistryDatum { ..current, state: Cancelled }
  valid_transition(current, Cancel, next, [sample_buyer, sample_supplier])
}

test cancel_requires_buyer_and_supplier() fail {
  let current = available_datum()
  let next = RegistryDatum { ..current, state: Cancelled }
  expect valid_transition(current, Cancel, next, [sample_buyer])
}

test cancel_rejects_pledged_source() fail {
  let current = RegistryDatum {
    ..available_datum(),
    lender: Some(sample_lender),
    state: Pledged,
  }
  let next = RegistryDatum { ..current, state: Cancelled }
  expect
    valid_transition(current, Cancel, next, [sample_buyer, sample_supplier])
}

test terminal_state_cannot_transition() fail {
  let current = RegistryDatum { ..available_datum(), state: Cancelled }
  expect
    valid_transition(current, Cancel, current, [sample_buyer, sample_supplier])
}
