// Where proofs are recorded. The Midnight backend talks to testnet; the memory backend runs the same
// circuit in process, for tests and for demos without a network.
import type { CircuitFields } from "./commitment.js";

export interface SubmittedProof {
  txId: string;
}

export interface ProofBackend {
  readonly contractAddress: string;
  warmup?(): Promise<void>;
  status?(): Promise<unknown>;
  registrationPlan?(): Promise<unknown>;
  approveRegistration?(planId: unknown, confirmation: unknown): Promise<unknown>;
  /**
   * Runs `proveMinimum` with `fields` as the private witness, proves it and records it.
   * Calls `onLocalProof` once the proof exists, before it is submitted.
   */
  proveMinimum(
    commitment: Uint8Array,
    thresholdCode: bigint,
    fields: CircuitFields,
    onLocalProof: () => void,
  ): Promise<SubmittedProof>;
  /** The threshold code `proven` holds for this commitment, or undefined. */
  readProven(commitment: Uint8Array): Promise<bigint | undefined>;
  close(): Promise<void>;
}
