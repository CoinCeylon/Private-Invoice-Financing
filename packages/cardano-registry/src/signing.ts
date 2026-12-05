import { RegistryError } from "@invoice-veil/shared";
import type { UnsignedTx } from "@invoice-veil/shared";
import { cst, resolveTxHash } from "@meshsdk/core";
import type { BuildParameters } from "./provider.js";

function fail(code: "missing-signature" | "submit-failed", message: string): never {
  throw new RegistryError(code, message);
}

function validateUnsigned(tx: UnsignedTx) {
  if (!tx || !/^(?:[0-9a-f]{2})+$/.test(tx.cbor) || !/^[0-9a-f]{64}$/.test(tx.txId) ||
      !Array.isArray(tx.requiredSigners) || tx.requiredSigners.some(key => !/^[0-9a-f]{56}$/.test(key)) ||
      new Set(tx.requiredSigners).size !== tx.requiredSigners.length) {
    return fail("submit-failed", "Invalid unsigned transaction encoding or signer list.");
  }
  try {
    const transaction = cst.deserializeTx(tx.cbor);
    if (resolveTxHash(tx.cbor) !== tx.txId || transaction.body().hash() !== tx.txId) {
      return fail("submit-failed", "Unsigned transaction ID does not match its body.");
    }
    const bodySigners = transaction.body().requiredSigners()?.toCore().map(String) ?? [];
    if (bodySigners.length !== tx.requiredSigners.length ||
        bodySigners.some(key => !tx.requiredSigners.includes(key))) {
      return fail("submit-failed", "Required signer metadata differs from the transaction body.");
    }
    return transaction;
  } catch (error) {
    if (error instanceof RegistryError) throw error;
    return fail("submit-failed", "Invalid unsigned transaction CBOR.");
  }
}

function vkeysOnly(cbor: string) {
  if (!/^(?:[0-9a-f]{2})+$/.test(cbor)) return fail("submit-failed", "Malformed transaction witness set.");
  try {
    const witness = cst.TransactionWitnessSet.fromCbor(cst.HexBlob(cbor));
    if (witness.nativeScripts() || witness.bootstraps() || witness.plutusV1Scripts() ||
        witness.plutusV2Scripts() || witness.plutusV3Scripts() || witness.plutusData() || witness.redeemers()) {
      return fail("submit-failed", "External witness sets may contain verification-key witnesses only.");
    }
    const values = witness.vkeys()?.values() ?? [];
    if (!values.length) return fail("submit-failed", "Transaction witness set contains no signatures.");
    return values;
  } catch (error) {
    if (error instanceof RegistryError) throw error;
    return fail("submit-failed", "Malformed transaction witness set.");
  }
}

function checkFee(cbor: string, transaction: ReturnType<typeof cst.deserializeTx>, parameters: BuildParameters): void {
  const { protocol } = parameters;
  const bytes = cbor.length / 2;
  if (!Number.isSafeInteger(protocol.minFeeA) || !Number.isSafeInteger(protocol.minFeeB) ||
      !Number.isSafeInteger(protocol.maxTxSize) || bytes > protocol.maxTxSize ||
      !Number.isFinite(protocol.priceMem) || !Number.isFinite(protocol.priceStep)) {
    return fail("submit-failed", "Signed transaction size or fee parameters are invalid.");
  }
  let scriptFee = 0;
  for (const redeemer of transaction.witnessSet().redeemers()?.values() ?? []) {
    scriptFee += Number(redeemer.exUnits().mem()) * protocol.priceMem +
      Number(redeemer.exUnits().steps()) * protocol.priceStep;
  }
  if (!Number.isSafeInteger(Math.ceil(scriptFee))) {
    return fail("submit-failed", "Signed transaction execution fee is outside the supported range.");
  }
  const minimum = BigInt(protocol.minFeeA) * BigInt(bytes) + BigInt(protocol.minFeeB) + BigInt(Math.ceil(scriptFee));
  if (transaction.body().fee() < minimum) {
    return fail("submit-failed", "Signed transaction fee is insufficient; rebuild and collect new signatures.");
  }
}

export function assembleSignedTransaction(
  tx: UnsignedTx, witnessSets: string[], parameters: BuildParameters,
): string {
  const transaction = validateUnsigned(tx);
  if (!Array.isArray(witnessSets) || !witnessSets.length) {
    return fail("missing-signature", "No transaction witness sets were supplied.");
  }
  const bodyHash = transaction.body().hash();
  const byKey = new Map<string, ReturnType<typeof cst.VkeyWitness.fromCore>>();
  const allWitnesses = [transaction.witnessSet().vkeys()?.values() ?? [],
    ...witnessSets.map(vkeysOnly)].flat();
  for (const witness of allWitnesses) {
    try {
      const publicKey = cst.Ed25519PublicKey.fromHex(witness.vkey());
      const keyHash = publicKey.hash().hex();
      if (!tx.requiredSigners.includes(keyHash)) {
        return fail("missing-signature", "A witness does not belong to a required transaction signer.");
      }
      if (!publicKey.verify(cst.Ed25519Signature.fromHex(witness.signature()), cst.HexBlob(bodyHash))) {
        return fail("submit-failed", "A transaction witness signature is invalid.");
      }
      const previous = byKey.get(keyHash);
      if (previous && previous.toCbor() !== witness.toCbor()) {
        return fail("submit-failed", "Conflicting witnesses were supplied for one signing key.");
      }
      byKey.set(keyHash, witness);
    } catch (error) {
      if (error instanceof RegistryError) throw error;
      return fail("submit-failed", "A transaction witness is malformed.");
    }
  }
  const missing = tx.requiredSigners.filter(key => !byKey.has(key));
  if (missing.length) return fail("missing-signature", "Not all required transaction signatures were supplied.");

  const assembledWitnesses = transaction.witnessSet();
  assembledWitnesses.setVkeys(cst.CborSet.fromCore(
    [...byKey.values()].map(witness => witness.toCore()), cst.VkeyWitness.fromCore,
  ));
  const assembled = new cst.Transaction(transaction.body(), assembledWitnesses, transaction.auxiliaryData());
  const signed = assembled.toCbor();
  if (resolveTxHash(signed) !== tx.txId || assembled.body().hash() !== tx.txId) {
    return fail("submit-failed", "Witness assembly changed the transaction body.");
  }
  checkFee(signed, assembled, parameters);
  return signed;
}
