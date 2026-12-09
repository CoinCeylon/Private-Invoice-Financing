import assert from "node:assert/strict";
import { test } from "node:test";
import { cst, pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import { encodeDatum } from "./encoding.js";
import { compareRedeemerBudgets, decodeCstOutput, normalizeRedeemerPurpose } from "./ledgerDiagnostics.js";

const generatedAddress = serializeAddressObj(pubKeyAddress("bb".repeat(28)), 0);
const generatedMultiAssetOutput = cst.TransactionOutput.fromCore({ address: generatedAddress,
  value: { coins: 3000000n, assets: new Map([["a0".repeat(28) + "01", 2n]]) } }).toCbor().toString();
const generatedInlineDatumOutput = (() => {
  const output = cst.TransactionOutput.fromCore({ address: generatedAddress,
    value: { coins: 1780030n, assets: new Map([["a0".repeat(28) + "01", 1n]]) } });
  output.setDatum(cst.Datum.newInlineData(cst.deserializePlutusData(encodeDatum({
    invoiceKey: "11".repeat(32), commitment: "22".repeat(32), supplier: "aa".repeat(28), buyer: "bb".repeat(28),
    lender: null, state: "Available", version: 0,
  }))));
  return output.toCbor().toString();
})();

test("normalizes encoded and Ogmios redeemer purposes and compares exact budgets", () => {
  assert.equal(normalizeRedeemerPurpose(0), "spend");
  assert.equal(normalizeRedeemerPurpose("SPEND"), "spend");
  assert.equal(normalizeRedeemerPurpose(1), "mint");
  assert.equal(normalizeRedeemerPurpose("Mint"), "mint");
  const encoded = [{ purpose: "spend" as const, index: "0", memory: "374878", steps: "130903070" }];
  assert.equal(compareRedeemerBudgets(encoded, [{ ...encoded[0], purpose: "SPEND" as never }]).matches, true);
  assert.equal(compareRedeemerBudgets(encoded, [{ ...encoded[0], memory: "374879" }]).matches, false);
  assert.equal(compareRedeemerBudgets(encoded, [{ ...encoded[0], index: "1" }]).matches, false);
  assert.throws(() => normalizeRedeemerPurpose("certificate"));
});

test("decodes native assets, inline datum and trusted minimum ADA from serialized outputs", () => {
  const output = cst.TransactionOutput.fromCbor(generatedMultiAssetOutput);
  const decoded = decodeCstOutput(output, 4310);
  assert.equal(decoded.assets.find(asset => asset.unit === "lovelace")?.quantity, "3000000");
  assert.equal(decoded.assets.find(asset => asset.unit === "a0".repeat(28) + "01")?.quantity, "2");
  assert.equal(decoded.serializedSize, Buffer.from(generatedMultiAssetOutput, "hex").length);
  assert.equal(decoded.actualLovelace, "3000000");
  assert.ok(BigInt(decoded.minimumLovelace) > 0n);

  const datumOutput = cst.TransactionOutput.fromCbor(generatedInlineDatumOutput);
  const datumDecoded = decodeCstOutput(datumOutput, 4310);
  assert.equal(datumDecoded.assets.find(asset => asset.unit === "a0".repeat(28) + "01")?.quantity, "1");
  assert.ok(datumDecoded.inlineDatum?.startsWith("d879"));
  assert.equal(datumDecoded.actualLovelace, "1780030");
  assert.equal(datumDecoded.minimumLovelace, "1642110");
});
