// Mesh + Blockfrost implementation of the frozen CardanoRegistry interface.
// Phase 1 exposes the integration boundary only; Phase 2 supplies chain logic.

import { RegistryError } from "@invoice-veil/shared";
import type { CardanoRegistry, Signer } from "@invoice-veil/shared";

export interface CardanoRegistryConfig {
  network: "preprod";
  blockfrostProjectId: string;
}

function phaseTwoUnavailable(): never {
  throw new RegistryError(
    "provider-unavailable",
    "The Cardano registry foundation is installed, but Phase 2 chain logic is not implemented.",
  );
}

/**
 * Creates the real Mesh-backed registry in Phase 2.
 *
 * This Phase 1 implementation fails explicitly so it cannot be mistaken for a
 * working registry or used to submit a transaction.
 */
export function createCardanoRegistry(_config: CardanoRegistryConfig): CardanoRegistry {
  return phaseTwoUnavailable();
}

/** Creates a server-side preprod test-wallet signer in Phase 2. */
export async function createDemoSigner(_mnemonic: string): Promise<Signer> {
  return phaseTwoUnavailable();
}
