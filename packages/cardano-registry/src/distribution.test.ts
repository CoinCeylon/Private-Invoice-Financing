import assert from "node:assert/strict";
import { test } from "node:test";
import { buildDistribution, DEFAULT_DISTRIBUTION, selectDistributionInputs } from "./distribution.js";
import type { BuildParameters } from "./provider.js";
import type { UTxO } from "@meshsdk/core";

const buyer = "addr_test1vr9gnm9lk9tv8psdrrv0d5cxxprf7ftsfaxkz35lqmjlessgeqh45";
const supplier = "addr_test1vrc7xmsp84m0wg9n2dawhtqx04sullppnv27hhd0uvnre5czrs98r";
const lender = "addr_test1vzplfax256l0z8uh6337623d6ejjfjdlnjkfw5qy0tzekrcqcj976";
const parameters: BuildParameters = { protocol: {
  minFeeA: 44, minFeeB: 155381, priceMem: 0.0577, priceStep: 0.0000721,
  coinsPerUtxoSize: 4310, maxTxSize: 16384, maxValSize: 5000, collateralPercent: 150,
  maxCollateralInputs: 3, maxTxExMem: "16000000", maxTxExSteps: "10000000000",
}, costModels: [[1], [2], [3]] };
function utxo(txHash: string, lovelace: string, address = buyer): UTxO {
  return { input: { txHash, outputIndex: 0 }, output: { address, amount: [{ unit: "lovelace", quantity: lovelace }] } };
}

test("distribution plan uses the default allocation and buyer-only signing", async () => {
  const buyerKeyHash = "11".repeat(28);
  const plan = await buildDistribution(parameters, { buyer, buyerKeyHash, supplier, lender }, [utxo("01".repeat(32), "10000000000")]);
  assert.deepEqual(plan.requiredSigners, [buyerKeyHash]);
  assert.equal(plan.outputs.find(output => output.role === "supplier-funding")?.lovelace, DEFAULT_DISTRIBUTION.supplierFunding);
  assert.equal(plan.outputs.find(output => output.role === "lender-collateral")?.lovelace, DEFAULT_DISTRIBUTION.lenderCollateral);
  assert.ok(plan.buyerChange > 0n);
  assert.ok(plan.fee > 0n);
  assert.equal(plan.selectedInputs.length, 1);
});

test("distribution rejects insufficient ADA, duplicate identities and non-ADA inputs", async () => {
  const buyerKeyHash = "11".repeat(28);
  await assert.rejects(buildDistribution(parameters, { buyer, buyerKeyHash, supplier, lender }, [utxo("02".repeat(32), "100000000")]), { code: "insufficient-funds" });
  await assert.rejects(buildDistribution(parameters, { buyer, buyerKeyHash, supplier, lender: supplier }, [utxo("03".repeat(32), "10000000000")]), { code: "submit-failed" });
  const mixed = { ...utxo("04".repeat(32), "10000000000"), output: { ...utxo("04".repeat(32), "10000000000").output, amount: [
    { unit: "lovelace", quantity: "10000000000" }, { unit: "ab".repeat(28) + "01", quantity: "1" },
  ] } };
  assert.deepEqual(selectDistributionInputs([mixed], buyer), []);
});
