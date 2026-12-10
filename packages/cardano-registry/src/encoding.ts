import { cst, serializeData } from "@meshsdk/core";
import type { Data } from "@meshsdk/core";
import { RegistryError, registryStates } from "@invoice-veil/shared";
import type { RegistryEntry } from "@invoice-veil/shared";

export type RegistryDatum = Omit<RegistryEntry, "utxoRef">;
export type SpendAction = "amend" | "pledge" | "markDefaulted" | "close" | "cancel";

const makeConstr = (alternative: number, fields: Data[] = []): Data => ({ alternative, fields });

export function hex(value: unknown, bytes: number, field: string): string {
  if (typeof value !== "string" || value.length !== bytes * 2 || !/^[0-9a-f]+$/.test(value)) {
    throw new RegistryError("submit-failed", `${field} must be ${bytes} bytes of lowercase hexadecimal.`);
  }
  return value;
}

function datumData(datum: RegistryDatum): Data {
  const state = registryStates.indexOf(datum.state);
  const financed = state >= 1 && state <= 3;
  if (state < 0 || financed !== (datum.lender !== null) ||
      !Number.isSafeInteger(datum.version) || datum.version < 0) {
    throw new RegistryError("submit-failed", "Invalid registry datum state, lender or version.");
  }
  return makeConstr(0, [
    hex(datum.invoiceKey, 32, "Invoice key"), hex(datum.commitment, 32, "Commitment"),
    hex(datum.supplier, 28, "Supplier key"), hex(datum.buyer, 28, "Buyer key"),
    datum.lender === null ? makeConstr(1) : makeConstr(0, [hex(datum.lender, 28, "Lender key")]),
    makeConstr(state), BigInt(datum.version),
  ]);
}

export function encodeDatum(datum: RegistryDatum): string {
  return serializeData(datumData(datum));
}

export function encodeRegister(datum: RegistryDatum): string {
  return serializeData(makeConstr(0, [datumData(datum)]));
}

export function encodeSpend(action: SpendAction, value?: string): string {
  switch (action) {
    case "amend": return serializeData(makeConstr(0, [hex(value, 32, "Commitment")]));
    case "pledge": return serializeData(makeConstr(1, [hex(value, 28, "Lender key")]));
    case "markDefaulted": return serializeData(makeConstr(2));
    case "close": return serializeData(makeConstr(3));
    case "cancel": return serializeData(makeConstr(4));
  }
}

function fields(data: cst.PlutusData, alternative: bigint, length: number): cst.PlutusData[] {
  const constr = data.asConstrPlutusData();
  if (!constr || constr.getAlternative() !== alternative || constr.getData().getLength() !== length) {
    throw new Error("Invalid constructor");
  }
  return Array.from({ length }, (_, i) => constr.getData().get(i)!);
}

function bytes(data: cst.PlutusData, length: number): string {
  const value = data.asBoundedBytes();
  return hex(value && Buffer.from(value).toString("hex"), length, "Datum byte string");
}

export function decodeDatum(cbor: string): RegistryDatum {
  try {
    if (!/^(?:[0-9a-f]{2})+$/.test(cbor)) throw new Error("Invalid datum hex");
    const [key, commitment, supplier, buyer, lender, state, version] =
      fields(cst.deserializePlutusData(cbor), 0n, 7);
    const stateNumber = state.asConstrPlutusData()?.getAlternative();
    if (stateNumber === undefined || stateNumber < 0n || stateNumber >= BigInt(registryStates.length)) {
      throw new Error("Invalid state");
    }
    fields(state, stateNumber, 0);
    const lenderKey = lender.asConstrPlutusData()?.getAlternative() === 1n
      ? (fields(lender, 1n, 0), null)
      : bytes(fields(lender, 0n, 1)[0], 28);
    const integer = version.asInteger();
    if (integer === undefined || integer < 0n || integer > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error("Invalid version");
    }
    const datum = {
      invoiceKey: bytes(key, 32), commitment: bytes(commitment, 32),
      supplier: bytes(supplier, 28), buyer: bytes(buyer, 28), lender: lenderKey,
      state: registryStates[Number(stateNumber)], version: Number(integer),
    };
    datumData(datum);
    return datum;
  } catch {
    throw new RegistryError("submit-failed", "Registry output contains invalid inline datum.");
  }
}
