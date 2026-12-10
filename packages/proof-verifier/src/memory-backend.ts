// Runs the compiled circuit in memory with the Compact runtime: real checks, no proofs, no network.
import { randomBytes } from "node:crypto";
import {
  createCircuitContext,
  createConstructorContext,
  dummyContractAddress,
  type CircuitContext,
} from "@midnight-ntwrk/compact-runtime";
import type { ProofBackend, SubmittedProof } from "./backend.js";
import type { CircuitFields } from "./commitment.js";
import { MinimumValue } from "./contract.js";

const coinPublicKey = "0".repeat(64);

export async function createMemoryBackend(): Promise<ProofBackend> {
  let fields: CircuitFields | undefined;
  const contract = new MinimumValue.Contract<undefined>({
    invoiceFields: ({ privateState }) => {
      if (!fields) throw new Error("No invoice fields for the witness.");
      return [privateState, fields];
    },
  });
  const address = dummyContractAddress();
  const initial = await contract.initialState(createConstructorContext(undefined, coinPublicKey));
  let context: CircuitContext<undefined> = createCircuitContext({
    circuitId: "proveMinimum",
    contractAddress: address,
    coinPublicKeyOrZswapState: coinPublicKey,
    contractState: initial.currentContractState,
    privateState: initial.currentPrivateState,
  });
  const ledger = () => MinimumValue.ledger(context.queryContexts[address].state);

  return {
    contractAddress: `memory-${address}`,
    async proveMinimum(commitment, thresholdCode, witnessFields, onLocalProof): Promise<SubmittedProof> {
      fields = witnessFields;
      try {
        const result = await contract.impureCircuits.proveMinimum(context, commitment, thresholdCode);
        onLocalProof();
        context = result.context;
      } finally {
        fields = undefined;
      }
      return { txId: randomBytes(32).toString("hex") };
    },
    async readProven(commitment) {
      const proven = ledger().proven;
      return proven.member(commitment) ? proven.lookup(commitment) : undefined;
    },
    async close() {},
  };
}
