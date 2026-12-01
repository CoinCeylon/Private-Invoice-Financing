use aiken/crypto.{VerificationKeyHash}

/// Frozen on-chain registry states from docs/interfaces.md section 3.
pub type RegistryState {
  Available
  Pledged
  Defaulted
  Closed
  Cancelled
}

/// Datum held by the single registry-token UTxO for an invoice.
pub type RegistryDatum {
  invoice_key: ByteArray,
  commitment: ByteArray,
  supplier: VerificationKeyHash,
  buyer: VerificationKeyHash,
  lender: Option<VerificationKeyHash>,
  state: RegistryState,
  version: Int,
}

/// Phase 2 will replace this marker with the frozen registry actions. Keeping
/// the foundation fail-closed prevents an unfinished validator from accepting
/// a transaction accidentally.
pub fn phase_two_ready() -> Bool {
  False
}

test phase_one_is_explicitly_not_ready() {
  phase_two_ready() == False
}
