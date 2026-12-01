use cardano/assets.{PolicyId}
use cardano/transaction.{OutputReference, Transaction}
use invoice_veil/registry.{RegistryDatum, phase_two_ready}

/// Phase 1 foundation only. Both entry points reject every transaction until
/// the registry minting and state-transition rules are implemented in Phase 2.
validator invoice_registry {
  mint(_redeemer: Data, _policy_id: PolicyId, _self: Transaction) {
    phase_two_ready()
  }

  spend(
    _datum: Option<RegistryDatum>,
    _redeemer: Data,
    _utxo: OutputReference,
    _self: Transaction,
  ) {
    phase_two_ready()
  }

  else(_) {
    fail
  }
}
