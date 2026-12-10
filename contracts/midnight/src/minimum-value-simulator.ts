/**
 * Runs the minimum-value contract in memory with the Compact runtime: same circuit logic as on chain,
 * but no proof server, wallet or network. Used by the tests.
 */
import {
  createCircuitContext,
  createConstructorContext,
  dummyContractAddress,
  type CircuitContext,
} from "@midnight-ntwrk/compact-runtime";
import { MinimumValue } from "./minimum-value.js";

export type InvoiceFields = MinimumValue.InvoiceCommitmentV1;

const coinPublicKey = "0".repeat(64);

export class MinimumValueSimulator {
  private fields: InvoiceFields | undefined;
  private readonly contract: MinimumValue.Contract<undefined>;
  private context!: CircuitContext<undefined>;
  private readonly address = dummyContractAddress();

  private constructor() {
    this.contract = new MinimumValue.Contract<undefined>({
      invoiceFields: ({ privateState }) => {
        if (!this.fields) throw new Error("No invoice fields set for the witness.");
        return [privateState, this.fields];
      },
    });
  }

  static async deploy(): Promise<MinimumValueSimulator> {
    const sim = new MinimumValueSimulator();
    const { currentContractState, currentPrivateState } = await sim.contract.initialState(
      createConstructorContext(undefined, coinPublicKey),
    );
    sim.context = createCircuitContext({
      circuitId: "proveMinimum",
      contractAddress: sim.address,
      coinPublicKeyOrZswapState: coinPublicKey,
      contractState: currentContractState,
      privateState: currentPrivateState,
    });
    return sim;
  }

  /** The prover's private input: the fields the witness hands to the circuit. */
  async proveMinimum(commitment: Uint8Array, thresholdCode: bigint, fields: InvoiceFields): Promise<void> {
    this.fields = fields;
    const result = await this.contract.impureCircuits.proveMinimum(this.context, commitment, thresholdCode);
    this.context = result.context;
  }

  ledger(): MinimumValue.Ledger {
    return MinimumValue.ledger(this.context.queryContexts[this.address].state);
  }
}
