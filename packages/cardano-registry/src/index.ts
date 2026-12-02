import { RegistryError } from "@invoice-veil/shared";
import type { CardanoRegistry, Signer } from "@invoice-veil/shared";
import { loadBlueprint } from "./blueprint.js";
import { blockfrostProvider } from "./provider.js";
import { createRegistry, unavailable } from "./registry.js";

export interface CardanoRegistryConfig {
  network: "preprod";
  blockfrostProjectId: string;
}

export function createCardanoRegistry(config: CardanoRegistryConfig): CardanoRegistry {
  if (config?.network !== "preprod" || typeof config.blockfrostProjectId !== "string" ||
      !/^preprod[A-Za-z0-9]+$/.test(config.blockfrostProjectId)) {
    throw new RegistryError("provider-unavailable", "A Cardano Preprod Blockfrost project ID is required.");
  }
  return createRegistry(loadBlueprint(), blockfrostProvider(config.blockfrostProjectId));
}

/** Demo signing is deferred to the wallet phase. */
export async function createDemoSigner(_mnemonic: string): Promise<Signer> {
  return unavailable();
}
