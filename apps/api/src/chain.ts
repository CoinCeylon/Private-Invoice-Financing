// The chain libraries the API talks to, picked by CHAIN_MODE (docs/interfaces.md D6).
// fake (default): FakeRegistry and FakeProver from @invoice-veil/shared/fakes, so the whole flow runs without chains.
// real: P3's @invoice-veil/cardano-registry and P4's @invoice-veil/proof-verifier, wired in by P1 at integration.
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

export function createChainServices(mode: ChainMode): ChainServices {
  if (mode === "fake") return createFakeChain();
  // Integration (P1): build the registry with createCardanoRegistry(config) and the four demo signers with
  // createDemoSigner(CARDANO_*_MNEMONIC), the prover with createMinimumValueProver(config), and keyHashes
  // from the signers. Everything else in the API already codes against these interfaces.
  throw new Error(
    "CHAIN_MODE=real needs @invoice-veil/cardano-registry and @invoice-veil/proof-verifier, which are wired in " +
      "during integration. Use CHAIN_MODE=fake until then.",
  );
}

export function roleForKeyHash(chain: ChainServices, keyHash: KeyHash | null): DemoRole | null {
  if (!keyHash) return null;
  const roles = Object.keys(chain.keyHashes) as DemoRole[];
  return roles.find((role) => chain.keyHashes[role] === keyHash) ?? null;
}
