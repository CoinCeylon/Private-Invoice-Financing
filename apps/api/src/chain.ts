// The chain libraries the API talks to, picked by CHAIN_MODE (docs/interfaces.md D6).
// fake (default): in-memory stand-ins for local development.
// real: Cardano Preprod registry and Midnight proof-verifier, initialized from testnet environment settings.
import type { CardanoRegistry, KeyHash, MinimumValueProver, Signer } from "@invoice-veil/shared";
import { FakeProver, FakeRegistry, fakeKeyHashes, fakeSigner } from "@invoice-veil/shared/fakes";
import type { DemoRole } from "./demo-organizations.js";
import { HttpError } from "./errors.js";

export const chainModes = ["fake", "real"] as const;
export type ChainMode = (typeof chainModes)[number];

export interface ChainServices {
  mode: ChainMode;
  unavailableReason?: string;
  registry: CardanoRegistry;
  prover: MinimumValueProver;
  /** Cardano payment key hash of each demo organization's wallet. */
  keyHashes: Record<DemoRole, KeyHash>;
  /** The server-side demo wallet that signs for a role (D2). */
  signer(role: DemoRole): Signer;
}

export function parseChainMode(value: string | undefined): ChainMode {
  const mode = (value ?? "").trim() || "fake";
  if ((chainModes as readonly string[]).includes(mode)) return mode as ChainMode;
  throw new Error(`CHAIN_MODE must be "fake" or "real", not "${mode}".`);
}

export function createFakeChain(): ChainServices {
  return {
    mode: "fake",
    registry: new FakeRegistry(),
    prover: new FakeProver(),
    keyHashes: { ...fakeKeyHashes },
    signer: (role) => fakeSigner(fakeKeyHashes[role]),
  };
}

export async function createChainServices(mode: ChainMode): Promise<ChainServices> {
  if (mode === "fake") return createFakeChain();

  const required = ["CARDANO_SUPPLIER_MNEMONIC", "CARDANO_BUYER_MNEMONIC",
    "CARDANO_LENDER_A_MNEMONIC", "CARDANO_LENDER_B_MNEMONIC", "MIDNIGHT_WALLET_SEED",
    "MIDNIGHT_CONTRACT_ADDRESS"];
  const missing = required.filter((name) => !process.env[name]?.trim());
  if (missing.length) throw new Error(`Real chain configuration missing: ${missing.join(", ")}.`);

  // Load the network libraries only for real mode. Fake-mode development does not need the generated Midnight
  // contract artifacts or the chain SDKs to be initialized.
  const [{ createCardanoRegistryFromEnv, createDemoSigner }, { createMinimumValueProver, midnightConfigFromEnv }] =
    await Promise.all([
      import("@invoice-veil/cardano-registry"),
      import("@invoice-veil/proof-verifier"),
    ]);

  const mnemonicNames = {
    supplier: "CARDANO_SUPPLIER_MNEMONIC",
    buyer: "CARDANO_BUYER_MNEMONIC",
    "lender-a": "CARDANO_LENDER_A_MNEMONIC",
    "lender-b": "CARDANO_LENDER_B_MNEMONIC",
  } as const;
  const signers = Object.fromEntries(await Promise.all(
    Object.entries(mnemonicNames).map(async ([role, name]) => {
      const mnemonic = process.env[name]?.trim();
      if (!mnemonic) throw new Error(`${name} is required when CHAIN_MODE=real.`);
      return [role, await createDemoSigner(mnemonic)];
    }),
  )) as Record<DemoRole, Signer>;
  // Lookups trust only entries naming the platform's supplier and buyer keys: anyone can mint an entry for any
  // invoice key, and a foreign duplicate must not block or impersonate the platform's entry.
  const registry = createCardanoRegistryFromEnv(process.env, {
    trustedParties: { supplier: signers.supplier.keyHash, buyer: signers.buyer.keyHash },
  });

  return {
    mode: "real",
    registry,
    prover: createMinimumValueProver(midnightConfigFromEnv()),
    keyHashes: Object.fromEntries(
      Object.entries(signers).map(([role, signer]) => [role, signer.keyHash]),
    ) as Record<DemoRole, KeyHash>,
    signer: (role) => signers[role],
  };
}

/** Keep account services online without ever substituting simulated chain results. */
export function createUnavailableChain(): ChainServices {
  const unavailableReason = "Real chain services are unavailable. Complete the testnet wallet configuration and compile the Midnight contract, then restart the API.";
  const fail = (): never => { throw new HttpError(503, "chain-unavailable", unavailableReason); };
  return {
    mode: "real", unavailableReason,
    registry: new Proxy({} as CardanoRegistry, { get: fail }),
    prover: new Proxy({} as MinimumValueProver, { get: fail }),
    keyHashes: new Proxy({} as Record<DemoRole, KeyHash>, { get: fail }),
    signer: fail,
  };
}

export function roleForKeyHash(chain: ChainServices, keyHash: KeyHash | null): DemoRole | null {
  if (!keyHash) return null;
  const roles = Object.keys(chain.keyHashes) as DemoRole[];
  return roles.find((role) => chain.keyHashes[role] === keyHash) ?? null;
}

/** The supplier and buyer keys the platform registers with: only entries naming both are the platform's own. */
export function platformParties(chain: ChainServices): { supplier: KeyHash; buyer: KeyHash } {
  return { supplier: chain.keyHashes.supplier, buyer: chain.keyHashes.buyer };
}

/**
 * Whether a registry entry was registered by this platform. Anyone can mint an entry for any invoice key, so an
 * entry with other supplier or buyer keys must never be linked to, or update, a platform invoice.
 */
export function isPlatformEntry(chain: ChainServices, entry: { supplier: KeyHash; buyer: KeyHash }): boolean {
  const parties = platformParties(chain);
  return entry.supplier === parties.supplier && entry.buyer === parties.buyer;
}
