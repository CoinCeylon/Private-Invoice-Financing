// createMinimumValueProver: the MinimumValueProver from packages/shared, on Midnight.
import {
  ProofError,
  thresholds,
  type CommitmentFieldsV1,
  type Hex32,
  type MinimumValueProver,
  type ProofCheck,
  type ProofProgress,
  type ProofReceipt,
  type ThresholdId,
} from "@invoice-veil/shared";
import type { ProofBackend } from "./backend.js";
import { computeCommitmentHex, hexToBytes, toCircuitFields } from "./commitment.js";
import type { ProverConfig } from "./config.js";
import { circuitError, toProofError } from "./errors.js";
import { createMemoryBackend } from "./memory-backend.js";
import { createMidnightBackend } from "./midnight-backend.js";

export interface ClosableProver extends MinimumValueProver {
  readonly contractAddress: string;
  /** Stops the wallet if one was started. */
  close(): Promise<void>;
  warmup(): Promise<void>;
  status(): Promise<unknown>;
  registrationPlan(): Promise<unknown>;
  approveRegistration(planId: unknown, confirmation: unknown): Promise<unknown>;
}

export function createProverOnBackend(backend: ProofBackend | Promise<ProofBackend>): ClosableProver {
  const ready = Promise.resolve(backend);
  // Tx ids of proofs made by this instance. The ledger itself does not store them.
  const txIds = new Map<string, string>();
  let contractAddress = "";
  void ready.then((b) => (contractAddress = b.contractAddress));

  return {
    get contractAddress() {
      return contractAddress;
    },

    async computeCommitment(fields: CommitmentFieldsV1, salt: Hex32): Promise<Hex32> {
      return computeCommitmentHex(fields, salt);
    },

    async prove(
      commitment: Hex32,
      fields: CommitmentFieldsV1,
      salt: Hex32,
      thresholdId: ThresholdId,
      onProgress?: (stage: ProofProgress) => void,
    ): Promise<ProofReceipt> {
      const threshold = thresholds[thresholdId];
      // Fail fast with the same checks, in the same order, as the circuit (which enforces them anyway).
      if (computeCommitmentHex(fields, salt) !== commitment) throw circuitError("commitment-mismatch");
      if (fields.currency !== threshold.currency) throw circuitError("wrong-currency");
      if (fields.amountMinor < threshold.minimumMinor) throw circuitError("below-threshold");

      const b = await ready;
      const commitmentBytes = hexToBytes(commitment, "commitment");
      const { txId } = await b.proveMinimum(commitmentBytes, BigInt(threshold.code), toCircuitFields(fields, salt), () =>
        onProgress?.("local"),
      );
      onProgress?.("chain");
      txIds.set(`${commitment}|${thresholdId}`, txId);
      return { commitment, thresholdId, contractAddress: b.contractAddress, txId, provenAt: new Date().toISOString() };
    },

    async verify(commitment: Hex32, thresholdId: ThresholdId): Promise<ProofCheck> {
      const b = await ready;
      let code: bigint | undefined;
      try {
        code = await b.readProven(hexToBytes(commitment, "commitment"));
      } catch (error) {
        throw error instanceof ProofError
          ? error
          : new ProofError("submit-failed", "The Midnight ledger could not be read.", toProofError(error, "submitting").detail);
      }
      const verified = code === BigInt(thresholds[thresholdId].code);
      return { verified, thresholdId, txId: verified ? (txIds.get(`${commitment}|${thresholdId}`) ?? null) : null };
    },

    async close() {
      await (await ready).close();
    },
    async warmup() { await (await ready).warmup?.(); },
    async status() { return (await ready).status?.() ?? { phase: "simulated", proofReady: false }; },
    async registrationPlan() {
      const plan = (await ready).registrationPlan;
      if (!plan) throw new Error("NIGHT registration is unavailable in simulated mode.");
      return plan();
    },
    async approveRegistration(planId, confirmation) {
      const approve = (await ready).approveRegistration;
      if (!approve) throw new Error("NIGHT registration is unavailable in simulated mode.");
      return approve(planId, confirmation);
    },
  };
}

/**
 * The real prover (`MidnightProverConfig`, usually from `midnightConfigFromEnv()`), or `{ backend: "memory" }`
 * for the same circuit run in process without proofs or a network.
 */
export function createMinimumValueProver(config: ProverConfig): ClosableProver {
  if ("backend" in config) return createProverOnBackend(createMemoryBackend());
  return createProverOnBackend(createMidnightBackend(config));
}

