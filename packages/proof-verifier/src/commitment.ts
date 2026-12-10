// InvoiceCommitmentV1 (docs/interfaces.md § 2) as the circuit sees it, and the commitment hash.
import {
  commitmentVersion,
  currencyCodes,
  dueDateDays,
  type CommitmentFieldsV1,
  type Hex32,
} from "@invoice-veil/shared";
import { MinimumValue } from "./contract.js";

export type CircuitFields = MinimumValue.InvoiceCommitmentV1;

export function hexToBytes(hex: Hex32, name: string): Uint8Array {
  if (!/^[0-9a-f]{64}$/.test(hex)) {
    throw new RangeError(`${name} must be 64 lower-case hex characters.`);
  }
  return Uint8Array.from(Buffer.from(hex, "hex"));
}

export function bytesToHex(bytes: Uint8Array): Hex32 {
  return Buffer.from(bytes).toString("hex");
}

const maxUint64 = (1n << 64n) - 1n;

/** The struct the circuit hashes, built from the shared fields and the salt. */
export function toCircuitFields(fields: CommitmentFieldsV1, salt: Hex32): CircuitFields {
  if (fields.amountMinor < 0n || fields.amountMinor > maxUint64) {
    throw new RangeError("amountMinor must fit in Uint<64>.");
  }
  return {
    version: BigInt(commitmentVersion),
    invoiceKey: hexToBytes(fields.invoiceKey, "invoiceKey"),
    amountMinor: fields.amountMinor,
    currency: BigInt(currencyCodes[fields.currency]),
    dueDateDays: BigInt(dueDateDays(fields.dueDate)),
    documentHash: hexToBytes(fields.documentHash, "documentHash"),
    salt: hexToBytes(salt, "salt"),
  };
}

/**
 * `persistentHash<InvoiceCommitmentV1>` computed by the contract's own pure circuit `commitmentOf`,
 * so it is the same function the proof checks. Local, no network.
 */
export function computeCommitmentHex(fields: CommitmentFieldsV1, salt: Hex32): Hex32 {
  return bytesToHex(MinimumValue.pureCircuits.commitmentOf(toCircuitFields(fields, salt)));
}
