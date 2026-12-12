import { RegistryError } from "@invoice-veil/shared";
import type { CardanoRegistry, Signer } from "@invoice-veil/shared";
import { loadBlueprint } from "./blueprint.js";
import { blockfrostProvider, providerFromEnvironment } from "./provider.js";
import { createRegistry } from "./registry.js";
import { demoSigner } from "./wallet.js";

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

export async function createDemoSigner(mnemonic: string): Promise<Signer> {
  return demoSigner(mnemonic);
}

/** Uses the same provider and evaluator configuration as the Preprod acceptance tools. */
export function createCardanoRegistryFromEnv(environment: Record<string, string | undefined> = process.env): CardanoRegistry {
  return createRegistry(loadBlueprint(), providerFromEnvironment(environment));
}
