// The chain libraries the API talks to, picked by CHAIN_MODE (docs/interfaces.md D6).
// fake (default): in-memory stand-ins for local development.
// real: Cardano Preprod registry and Midnight proof-verifier, initialized from testnet environment settings.
import type { CardanoRegistry, KeyHash, MinimumValueProver, Signer } from "@invoice-veil/shared";
import { FakeProver, FakeRegistry, fakeKeyHashes, fakeSigner } from "@invoice-veil/shared/fakes";
import type { DemoRole } from "./demo-organizations.js";

export const chainModes = ["fake", "real"] as const;
export type ChainMode = (typeof chainModes)[number];

export interface ChainServices {
  mode: ChainMode;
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

  // Load the network libraries only for real mode. Fake-mode development does not need the generated Midnight
  // contract artifacts or the chain SDKs to be initialized.
  const [{ createCardanoRegistry, createDemoSigner }, { createMinimumValueProver, midnightConfigFromEnv }] =
    await Promise.all([
      import("@invoice-veil/cardano-registry"),
      import("@invoice-veil/proof-verifier"),
    ]);

  const projectId = process.env.BLOCKFROST_PROJECT_ID?.trim();
  if (!projectId) throw new Error("BLOCKFROST_PROJECT_ID is required when CHAIN_MODE=real.");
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

  return {
    mode: "real",
    registry: createCardanoRegistry({ network: "preprod", blockfrostProjectId: projectId }),
    prover: createMinimumValueProver(midnightConfigFromEnv()),
    keyHashes: Object.fromEntries(
      Object.entries(signers).map(([role, signer]) => [role, signer.keyHash]),
    ) as Record<DemoRole, KeyHash>,
    signer: (role) => signers[role],
  };
}

export function roleForKeyHash(chain: ChainServices, keyHash: KeyHash | null): DemoRole | null {
  if (!keyHash) return null;
  const roles = Object.keys(chain.keyHashes) as DemoRole[];
  return roles.find((role) => chain.keyHashes[role] === keyHash) ?? null;
}
