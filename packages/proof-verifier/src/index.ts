// @invoice-veil/proof-verifier: the Midnight MinimumValueProver (docs/interfaces.md § 4).
export { createMinimumValueProver, createProverOnBackend, type ClosableProver } from "./prover.js";
export { midnightConfigFromEnv, type MidnightProverConfig, type ProverConfig } from "./config.js";
export { createMidnightBackend, deployMinimumValueContract, stopMidnightWallet } from "./midnight-backend.js";
export { createMemoryBackend } from "./memory-backend.js";
export { computeCommitmentHex, toCircuitFields } from "./commitment.js";
export type { ProofBackend, SubmittedProof } from "./backend.js";
