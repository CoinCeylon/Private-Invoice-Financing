import { RegistryError } from "@invoice-veil/shared";
import type { RegistryEntry } from "@invoice-veil/shared";
import type { UTxO } from "@meshsdk/core";
import type { RegistryScript } from "./blueprint.js";
import { decodeDatum } from "./encoding.js";
import type { RegistryDatum } from "./encoding.js";

export interface AuthenticatedRecord {
  utxo: UTxO;
  datum: RegistryDatum;
}

export const utxoRef = (utxo: UTxO) => `${utxo.input.txHash}#${utxo.input.outputIndex}`;

export function validValue(utxo: UTxO): boolean {
  const units = new Set<string>();
  return /^[0-9a-f]{64}$/.test(utxo.input.txHash) &&
    Number.isSafeInteger(utxo.input.outputIndex) && utxo.input.outputIndex >= 0 &&
    Array.isArray(utxo.output.amount) &&
    utxo.output.amount.every(({ unit, quantity }) => {
      if (units.has(unit)) return false;
      units.add(unit);
      return (unit === "lovelace" || /^[0-9a-f]{56}(?:[0-9a-f]{2}){0,32}$/.test(unit)) &&
        /^[1-9][0-9]*$/.test(quantity);
    }) && units.has("lovelace");
}

export function valueFingerprint(utxo: UTxO): string {
  return JSON.stringify([
    utxo.output.address, utxo.output.plutusData, utxo.output.scriptHash,
    utxo.output.amount.map(asset => asset.unit + ":" + asset.quantity).sort(),
  ]);
}

/** Authenticate a policy-bearing UTxO. Tokenless UTxOs are unrelated. */
export function authenticateRecord(script: RegistryScript, utxo: UTxO): AuthenticatedRecord | null {
  const policyAssets = utxo.output.amount.filter(asset => asset.unit.startsWith(script.policyId));
  if (!policyAssets.length) return null;
  const asset = policyAssets[0];
  if (utxo.output.address !== script.address || !validValue(utxo) || policyAssets.length !== 1 ||
      asset.quantity !== "1" || asset.unit.length !== script.policyId.length + 64 ||
      !utxo.output.plutusData) {
    throw new RegistryError("submit-failed", "Registry token output failed authentication.");
  }
  const datum = decodeDatum(utxo.output.plutusData);
  if (asset.unit !== script.policyId + datum.invoiceKey) {
    throw new RegistryError("submit-failed", "Registry token and datum invoice key differ.");
  }
  return { utxo, datum };
}

/** The supplier and buyer keys whose entries a deployment treats as its own. */
export interface TrustedParties {
  supplier: string;
  buyer: string;
}

/**
 * The one authenticated record for `invoiceKey`. With `trusted`, records naming other supplier or buyer keys are
 * ignored: the mint policy lets anyone register any key, so a foreign duplicate must not make the lookup fail
 * (or be returned as this deployment's entry). Two records with the trusted parties still fail closed.
 */
export function uniqueRecord(
  script: RegistryScript, outputs: UTxO[], invoiceKey: string, trusted?: TrustedParties,
): AuthenticatedRecord | null {
  const unit = script.policyId + invoiceKey;
  const records = new Map<string, AuthenticatedRecord>();
  for (const utxo of outputs) {
    // Asset-filtered provider responses can still contain unrelated entries.
    if (!utxo.output.amount.some(asset => asset.unit === unit)) continue;
    const record = authenticateRecord(script, utxo);
    if (!record || record.datum.invoiceKey !== invoiceKey) {
      throw new RegistryError("submit-failed", "Registry token and datum invoice key differ.");
    }
    if (trusted && (record.datum.supplier !== trusted.supplier || record.datum.buyer !== trusted.buyer)) continue;
    const reference = utxoRef(utxo);
    const previous = records.get(reference);
    if (previous && valueFingerprint(previous.utxo) !== valueFingerprint(utxo)) {
      throw new RegistryError("submit-failed", "The provider reported conflicting versions of a registry output.");
    }
    records.set(reference, record);
  }
  if (records.size > 1) {
    throw new RegistryError("submit-failed", "Multiple authenticated registry outputs exist for the invoice key.");
  }
  return records.values().next().value ?? null;
}

export function toRegistryEntry(record: AuthenticatedRecord): RegistryEntry {
  return { ...record.datum, utxoRef: utxoRef(record.utxo) };
}
