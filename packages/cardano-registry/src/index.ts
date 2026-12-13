import { RegistryError } from "@invoice-veil/shared";
import type { CardanoRegistry, Signer } from "@invoice-veil/shared";
import { loadBlueprint } from "./blueprint.js";
import { blockfrostProvider, providerFromEnvironment } from "./provider.js";
import { createRegistry } from "./registry.js";
import type { RegistryOptions } from "./registry.js";
import { demoSigner } from "./wallet.js";
import { resolvePaymentKeyHash } from "@meshsdk/core";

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

/** Returns the payment verification-key hash represented by a Shelley address. */
export function paymentKeyHashFromAddress(address: string): string {
  const keyHash = resolvePaymentKeyHash(address);
  if (!/^[0-9a-f]{56}$/.test(keyHash)) throw new RegistryError("submit-failed", "The Cardano address has no payment key hash.");
  return keyHash;
}

/**
 * Uses the same provider and evaluator configuration as the Preprod acceptance tools. Pass `trustedParties`
 * (the deployment's supplier and buyer keys) so lookups ignore entries that other parties registered.
 */
export function createCardanoRegistryFromEnv(
  environment: Record<string, string | undefined> = process.env, options: RegistryOptions = {},
): CardanoRegistry {
  return createRegistry(loadBlueprint(), providerFromEnvironment(environment), options);
}

/** Read-only live check used by the API's network status route. */
export async function verifyCardanoProviderFromEnv(
  environment: Record<string, string | undefined> = process.env,
): Promise<{ height: number; slot: number; evaluatorSynchronized: boolean | null }> {
  const provider = providerFromEnvironment(environment);
  const [block, evaluator] = await Promise.all([
    provider.fetchLatestBlock!(),
    provider.verifyNetwork!(),
  ]);
  return { height: block.height, slot: block.slot, evaluatorSynchronized: evaluator?.synchronized ?? null };
}

export type { RegistryOptions } from "./registry.js";
export type { TrustedParties } from "./queries.js";
