import assert from "node:assert/strict";
import { RegistryError } from "@invoice-veil/shared";
import { test } from "node:test";
import { DEFAULT_PROTOCOL_PARAMETERS, DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST, cst, getOutputMinLovelace, pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import type { IFetcher, UTxO } from "@meshsdk/core";
import { loadBlueprint } from "./blueprint.js";
import { createRegistry } from "./registry.js";
import { decodeDatum, encodeDatum, encodeRegister, encodeSpend } from "./encoding.js";
import type { RegistryProvider } from "./provider.js";
import { verifyPledgeContext, pledgeAcceptance, balancePledgeEvaluation } from "./liveVerification.js";

const script = loadBlueprint();
const buyer = "bb".repeat(28);
const supplier = "aa".repeat(28);
const lender = "cc".repeat(28);
const invoiceKey = "11".repeat(32);
const commitment = "22".repeat(32);
const buyerAddress = serializeAddressObj(pubKeyAddress(buyer), 0);
const supplierAddress = serializeAddressObj(pubKeyAddress(supplier), 0);
const lenderAddress = serializeAddressObj(pubKeyAddress(lender), 0);

function utxo(txHash: string, outputIndex: number, address: string, amount: UTxO["output"]["amount"], plutusData?: string): UTxO {
  return { input: { txHash, outputIndex }, output: { address, amount, plutusData } };
}
const funds = [
  utxo("01".repeat(32), 0, buyerAddress, [{ unit: "lovelace", quantity: "30000000" }]),
  utxo("02".repeat(32), 0, buyerAddress, [{ unit: "lovelace", quantity: "5000000" }]),
  utxo("03".repeat(32), 0, supplierAddress, [{ unit: "lovelace", quantity: "30000000" }]),
  utxo("04".repeat(32), 0, supplierAddress, [{ unit: "lovelace", quantity: "5000000" }]),
  utxo("05".repeat(32), 0, lenderAddress, [{ unit: "lovelace", quantity: "30000000" }]),
  utxo("06".repeat(32), 0, lenderAddress, [{ unit: "lovelace", quantity: "5000000" }]),
];
const offlineFetcher = { fetchUTxOs: async () => [] } as unknown as IFetcher;
const states = ["Available", "Pledged", "Defaulted", "Closed", "Cancelled"] as const;
function record(state: typeof states[number] = "Available") {
  const datum = { invoiceKey, commitment, supplier, buyer, lender: state === "Available" || state === "Cancelled" ? null : lender, state, version: 0 };
  return utxo("10".repeat(32), 0, script.address, [
    { unit: "lovelace", quantity: "3000000" }, { unit: script.policyId + invoiceKey, quantity: "1" },
  ], encodeDatum(datum));
}
function provider(registryRecord?: UTxO, evaluate?: RegistryProvider["evaluate"]): RegistryProvider {
  return {
    async fetchAddressUTxOs(address) { return address === script.address ? registryRecord ? [registryRecord] : [] : funds.filter(f => f.output.address === address); },
    async fetchUTxOs() { return registryRecord ? [registryRecord] : []; },
    async parameters() { return { protocol: DEFAULT_PROTOCOL_PARAMETERS, costModels: [DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST] }; },
    evaluate: evaluate ?? (async (cbor, inputs) => new cst.OfflineEvaluatorScalus(
      offlineFetcher, "preprod",
    ).evaluateTx(cbor, inputs)),
  };
}

function body(tx: { cbor: string }) {
  return cst.deserializeTx(tx.cbor).body().toCore();
}

test("dust sent to a wallet does not reach coin selection or evaluation", async () => {
  const dust = Array.from({ length: 400 }, (_, index) =>
    utxo(index.toString(16).padStart(64, "9"), 0, buyerAddress, [{ unit: "lovelace", quantity: "1000000" }]));
  let evaluatedInputs = 0;
  const flooded: RegistryProvider = {
    ...provider(undefined, async (cbor, inputs) => {
      evaluatedInputs = inputs.length;
      return new cst.OfflineEvaluatorScalus(offlineFetcher, "preprod").evaluateTx(cbor, inputs);
    }),
    async fetchAddressUTxOs(address) {
      return address === script.address ? [] : [...dust, ...funds].filter(f => f.output.address === address);
    },
  };
  const tx = await createRegistry(script, flooded).register({ invoiceKey, commitment, supplier, buyer });
  assert.ok(evaluatedInputs > 0 && evaluatedInputs <= 105, `evaluated ${evaluatedInputs} candidate inputs`);
  assert.deepEqual(tx.requiredSigners, [buyer], "the registration still builds");
});

test("constructs and evaluates a balanced Mesh registration", async () => {
  const tx = await createRegistry(script, provider()).register({ invoiceKey, commitment, supplier, buyer });
  const decoded = body(tx);
  assert.deepEqual(tx.requiredSigners, [buyer]);
  assert.deepEqual(decoded.requiredExtraSignatures, [buyer]);
  assert.equal(decoded.collaterals?.length, 1);
  assert.ok(BigInt(decoded.fee) > 0n);
  assert.ok(decoded.mint);
  const output = decoded.outputs.find(output => output.address === script.address);
  assert.ok(output?.datum && typeof output.datum === "object" && "cbor" in output.datum);
  assert.deepEqual(decodeDatum(output.datum.cbor), {
    invoiceKey, commitment, supplier, buyer, lender: null, state: "Available", version: 0,
  });
  const redeemer = cst.deserializeTx(tx.cbor).witnessSet().redeemers()?.values()[0];
  assert.equal(redeemer?.data().toCbor(), encodeRegister({ invoiceKey, commitment, supplier, buyer, lender: null, state: "Available", version: 0 }));
  assert.deepEqual((await new cst.OfflineEvaluatorScalus(offlineFetcher, "preprod").evaluateTx(tx.cbor, funds)).map(x => x.tag), ["MINT"]);
});

test("all spending builders preserve the token and pass offline Plutus evaluation", async () => {
  const amendedCommitment = "33".repeat(32);
  const cases = [
    { state: "Available", action: "amend", call: (r: ReturnType<typeof createRegistry>) => r.amend(invoiceKey, amendedCommitment), signers: [buyer, supplier], next: "Available", redeemer: encodeSpend("amend", amendedCommitment) },
    { state: "Available", action: "pledge", call: (r: ReturnType<typeof createRegistry>) => r.pledge(invoiceKey, lender), signers: [supplier, lender], next: "Pledged", redeemer: encodeSpend("pledge", lender) },
    { state: "Pledged", action: "default", call: (r: ReturnType<typeof createRegistry>) => r.markDefaulted(invoiceKey), signers: [lender], next: "Defaulted", redeemer: encodeSpend("markDefaulted") },
    { state: "Pledged", action: "close", call: (r: ReturnType<typeof createRegistry>) => r.close(invoiceKey), signers: [lender], next: "Closed", redeemer: encodeSpend("close") },
    { state: "Defaulted", action: "close", call: (r: ReturnType<typeof createRegistry>) => r.close(invoiceKey), signers: [lender], next: "Closed", redeemer: encodeSpend("close") },
    { state: "Available", action: "cancel", call: (r: ReturnType<typeof createRegistry>) => r.cancel(invoiceKey), signers: [buyer, supplier], next: "Cancelled", redeemer: encodeSpend("cancel") },
  ] as const;
  for (const item of cases) {
    const input = record(item.state);
    const tx = await item.call(createRegistry(script, provider(input)));
    const decoded = body(tx);
    assert.deepEqual(tx.requiredSigners, item.signers, item.action);
    assert.deepEqual(decoded.requiredExtraSignatures, item.signers, item.action);
    assert.ok(decoded.inputs.some(i => i.txId === input.input.txHash && i.index === input.input.outputIndex), item.action);
    assert.equal(decoded.collaterals?.length, 1, item.action);
    assert.ok(!decoded.inputs.some(i => i.txId === decoded.collaterals?.[0].txId && i.index === decoded.collaterals?.[0].index), item.action);
    assert.ok(BigInt(decoded.fee) > 0n, item.action);
    assert.equal(decoded.mint?.size ?? 0, 0, item.action);
    const successor = decoded.outputs.filter(output => output.address === script.address);
    assert.equal(successor.length, 1, item.action);
    assert.ok(successor[0].datum && typeof successor[0].datum === "object" && "cbor" in successor[0].datum);
    const next = decodeDatum(successor[0].datum.cbor);
    assert.equal(next.state, item.next, item.action);
    assert.equal(next.invoiceKey, invoiceKey, item.action);
    assert.equal(next.supplier, supplier, item.action);
    assert.equal(next.buyer, buyer, item.action);
    assert.equal(next.commitment, item.action === "amend" ? amendedCommitment : commitment, item.action);
    assert.equal(next.version, item.action === "amend" ? 1 : 0, item.action);
    assert.equal(next.lender, item.action === "pledge" || item.state !== "Available" ? lender : null, item.action);
    assert.ok(BigInt(successor[0].value.coins) >= 3000000n, item.action);
    const successorDatum = successor[0].datum && typeof successor[0].datum === "object" && "cbor" in successor[0].datum ? successor[0].datum.cbor : "";
    const minimum = getOutputMinLovelace({ address: script.address,
      amount: [{ unit: "lovelace", quantity: "0" }, ...[...(successor[0].value.assets ?? new Map())].map(([unit, quantity]) => ({ unit, quantity: quantity.toString() }))],
      datum: { type: "Inline", data: { content: successorDatum, type: "CBOR" } },
    }, DEFAULT_PROTOCOL_PARAMETERS.coinsPerUtxoSize);
    assert.ok(BigInt(successor[0].value.coins) >= minimum, `${item.action} output is below minimum ADA`);
    assert.ok(successor[0].value.assets?.has(script.policyId + invoiceKey), item.action);
    assert.equal(cst.deserializeTx(tx.cbor).witnessSet().redeemers()?.values()[0]?.data().toCbor(), item.redeemer, item.action);
    const result = await new cst.OfflineEvaluatorScalus(offlineFetcher, "preprod").evaluateTx(tx.cbor, [...funds, input]);
    assert.deepEqual(result.map(x => x.tag), ["SPEND"], item.action);
  }
});

test("pledge tops up the registry output when the Pledged datum increases minimum ADA", async () => {
  const source = record();
  source.output.amount[0] = { unit: "lovelace", quantity: "1780030" };
  const tx = await createRegistry(script, provider(source)).pledge(invoiceKey, lender);
  const successor = body(tx).outputs.find(output => output.address === script.address);
  assert.ok(successor);
  const expectedMinimum = getOutputMinLovelace({
    address: script.address,
    amount: successor.value.assets ? [
      { unit: "lovelace", quantity: "0" },
      ...[...successor.value.assets.entries()].map(([unit, quantity]) => ({ unit, quantity: quantity.toString() })),
    ] : [{ unit: "lovelace", quantity: "0" }],
    datum: { type: "Inline", data: { content: successor.datum && typeof successor.datum === "object" && "cbor" in successor.datum ? successor.datum.cbor : "", type: "CBOR" } },
  }, DEFAULT_PROTOCOL_PARAMETERS.coinsPerUtxoSize);
  assert.ok(BigInt(successor.value.coins) >= expectedMinimum);
  assert.ok(BigInt(successor.value.coins) > 1780030n);
  assert.equal(successor.value.assets?.get(script.policyId + invoiceKey), 1n);
});

test("ineligible pledge reaches the script evaluator", async () => {
  let calls = 0;
  const base = provider(record("Pledged"));
  const registry = createRegistry(script, {
    ...base,
    evaluate: async (cbor, inputs) => {
      calls++;
      try { return await base.evaluate(cbor, inputs); }
      catch (error) {
        if (error && typeof error === "object" && "message" in error &&
            String(error.message).startsWith("Error evaluated")) {
          throw new RegistryError("script-rejected", "The registry script rejected the pledge.");
        }
        throw error;
      }
    },
  });
  await assert.rejects(registry.pledge(invoiceKey, lender), { code: "script-rejected" });
  assert.ok(calls > 0);
});

test("controlled reviewed-validator comparison isolates Available versus Pledged pledge", async () => {
  // Synthetic offline UTxOs only: same identity, value, funds, signers and script.
  // The source state/lender change; the intended successor is identical.
  const available = record("Available");
  const pledged = record("Pledged");
  const positiveProvider = provider(available);
  const valid = await createRegistry(script, { ...positiveProvider, evaluate: async (cbor, inputs) =>
    positiveProvider.evaluate(balancePledgeEvaluation(cbor, inputs, await positiveProvider.parameters(), script), inputs)
  }).pledge(invoiceKey, lender);
  assert.ok(valid.cbor);
  let captured = "";
  let original: unknown;
  const base = provider(pledged);
  await assert.rejects(createRegistry(script, { ...base, evaluate: async (cbor, inputs) => {
    cbor = balancePledgeEvaluation(cbor, inputs, await base.parameters(), script);
    captured = cbor;
    try { return await base.evaluate(cbor, inputs); }
    catch (error) {
      assert.ok(error && typeof error === "object" && "message" in error &&
        String(error.message).startsWith("Error evaluated"),
        "Controlled failure must originate from offline script evaluation.");
      original = new RegistryError("script-rejected", "Synthetic offline Scalus validation failure");
      throw original;
    }
  } }).pledge(invoiceKey, lender), error => error === original);
  const inputs = cst.deserializeTx(captured).body().toCore().inputs;
  const index = inputs.findIndex(input => input.txId === pledged.input.txHash);
  const parameters = await base.parameters();
  const check = (cbor = captured, expected = pledged, reviewed = script, pointer = index) =>
    verifyPledgeContext(cbor, reviewed, expected, [...funds, pledged], parameters, pointer);
  assert.deepEqual(check().failedConditions, []);
  assert.equal(check().valid, true);
  assert.equal(check(captured, pledged, script, index + 1).valid, false);
  assert.equal(check(captured, available).valid, false);
  assert.equal(check(captured, pledged, { ...script, policyId: "ff".repeat(28) }).valid, false);
  const altered = cst.deserializeTx(captured);
  const witness = altered.witnessSet();
  const redeemers = witness.redeemers()!;
  const redeemer = redeemers.values()[0];
  redeemer.setData(cst.deserializePlutusData(encodeSpend("close")));
  redeemers.setValues([redeemer]);
  witness.setRedeemers(redeemers);
  assert.equal(check(new cst.Transaction(altered.body(), witness, altered.auxiliaryData()).toCbor()).checks.pledgeRedeemer, false);
  redeemer.setData(cst.deserializePlutusData(encodeSpend("pledge", buyer)));
  redeemers.setValues([redeemer]); witness.setRedeemers(redeemers);
  assert.equal(check(new cst.Transaction(altered.body(), witness, altered.auxiliaryData()).toCbor()).checks.pledgeRedeemer, false);
  assert.equal(check(captured, { ...pledged, output: { ...pledged.output, plutusData: available.output.plutusData } }).valid, false);
  const alteredCore = cst.deserializeTx(captured).toCore();
  alteredCore.body.requiredExtraSignatures = [];
  assert.equal(check(cst.Transaction.fromCore(alteredCore).toCbor()).checks.signers, false);
  alteredCore.body.fee += 1n;
  assert.equal(check(cst.Transaction.fromCore(alteredCore).toCbor()).checks.valueConservation, false);
  assert.equal(pledgeAcceptance(true, true, true, true), true); // Empty traces do not affect this decision.
  for (let missing = 0; missing < 4; missing++) {
    const flags = [true, true, true, true]; flags[missing] = false;
    assert.equal(pledgeAcceptance(flags[0], flags[1], flags[2], flags[3]), false);
  }
});

test("concurrent diagnostic evaluations preserve their own original exception and CBOR", async () => {
  const attempts = await Promise.all([1, 2].map(async marker => {
    const original = new RegistryError("script-rejected", `Synthetic rejection ${marker}`);
    const calls: string[] = [];
    const base = provider(record("Pledged"));
    const registry = createRegistry(script, { ...base, evaluate: async cbor => {
      calls.push(cbor);
      await Promise.resolve();
      throw original;
    } });
    await assert.rejects(registry.pledge(invoiceKey, lender), error => error === original);
    return { original, calls };
  }));
  assert.notEqual(attempts[0].original, attempts[1].original);
  assert.notEqual(attempts[0].calls, attempts[1].calls);
  assert.ok(attempts.every(attempt => attempt.calls.length === 1 && attempt.calls[0].length > 0));
});

test("rejects missing, duplicate, forged and stale registry records", async () => {
  await assert.rejects(createRegistry(script, provider()).pledge(invoiceKey, lender), { code: "not-found" });
  const valid = record();
  await assert.rejects(createRegistry(script, provider(valid)).register({ invoiceKey, commitment, supplier, buyer }), { code: "already-registered" });
  const wrongPolicy = { ...valid, output: { ...valid.output, amount: [
    { unit: "lovelace", quantity: "3000000" }, { unit: "ee".repeat(28) + invoiceKey, quantity: "1" },
  ] } };
  await assert.rejects(createRegistry(script, provider(wrongPolicy)).pledge(invoiceKey, lender), { code: "not-found" });
  const duplicate = { ...valid, input: { txHash: "12".repeat(32), outputIndex: 0 } };
  const duplicateProvider = { ...provider(valid), fetchAddressUTxOs: async (address: string) => address === script.address ? [valid, duplicate] : funds.filter(f => f.output.address === address) };
  await assert.rejects(createRegistry(script, duplicateProvider).pledge(invoiceKey, lender), { code: "submit-failed" });
  const tokenless = { ...valid, output: { ...valid.output, amount: [{ unit: "lovelace", quantity: "3000000" }, { unit: script.policyId + invoiceKey, quantity: "2" }] } };
  await assert.rejects(createRegistry(script, provider(tokenless)).pledge(invoiceKey, lender), { code: "submit-failed" });
  const extraAsset = { ...valid, output: { ...valid.output, amount: [
    ...valid.output.amount, { unit: script.policyId + "99".repeat(32), quantity: "1" },
  ] } };
  await assert.rejects(createRegistry(script, provider(extraAsset)).pledge(invoiceKey, lender), { code: "submit-failed" });
  const noDatum = { ...valid, output: { ...valid.output, plutusData: undefined } };
  await assert.rejects(createRegistry(script, provider(noDatum)).pledge(invoiceKey, lender), { code: "submit-failed" });
  const mismatched = { ...valid, output: { ...valid.output, plutusData: encodeDatum({ ...decodeDatum(valid.output.plutusData!), invoiceKey: "99".repeat(32) }) } };
  await assert.rejects(createRegistry(script, provider(mismatched)).pledge(invoiceKey, lender), { code: "submit-failed" });
  const stale = { ...provider(valid), fetchUTxOs: async () => [] };
  await assert.rejects(createRegistry(script, stale).pledge(invoiceKey, lender), { code: "not-found" });
});

test("rejects missing funds, missing collateral and network failures", async () => {
  const input = { invoiceKey, commitment, supplier, buyer };
  const noFunds = { ...provider(), fetchAddressUTxOs: async () => [] };
  await assert.rejects(createRegistry(script, noFunds).register(input), { code: "insufficient-funds" });
  const noCollateral = { ...provider(), fetchAddressUTxOs: async (address: string) => address === script.address ? [] :
    funds.filter(f => f.output.address === address).map(f => ({ ...f, output: { ...f.output, amount: [...f.output.amount, { unit: "ee".repeat(28), quantity: "1" }] } })) };
  await assert.rejects(createRegistry(script, noCollateral).register(input), { code: "insufficient-funds" });
  const unavailable = { ...provider(), fetchAddressUTxOs: async (): Promise<UTxO[]> => { throw new Error("timeout"); } };
  await assert.rejects(createRegistry(script, unavailable).register(input), { code: "provider-unavailable" });
});

test("preserves unrelated registry output assets", async () => {
  const source = record();
  const asset = { unit: "ee".repeat(28) + "01", quantity: "5" };
  source.output.amount.push(asset);
  const tx = await createRegistry(script, provider(source)).pledge(invoiceKey, lender);
  const successor = body(tx).outputs.find(output => output.address === script.address);
  assert.equal(successor?.value.assets?.get(asset.unit), 5n);
  assert.equal(successor?.value.assets?.get(script.policyId + invoiceKey), 1n);
});

test("provider failures stay distinct from script rejections", async () => {
  let calls = 0;
  const base = provider(record());
  const failing = { ...base, evaluate: async (): Promise<never> => { calls++; throw new Error("provider timeout"); } };
  await assert.rejects(createRegistry(script, failing).pledge(invoiceKey, lender), { code: "provider-unavailable" });
  assert.ok(calls > 0);
});


test("isolates simultaneous builders and deduplicates coincident role signers", async () => {
  const base = provider();
  const registry = createRegistry(script, base);
  const [first, second] = await Promise.all([
    registry.register({ invoiceKey, commitment, supplier, buyer }),
    registry.register({ invoiceKey: "99".repeat(32), commitment, supplier, buyer }),
  ]);
  assert.notEqual(first.txId, second.txId);
  assert.deepEqual(first.requiredSigners, [buyer]);
  assert.deepEqual(second.requiredSigners, [buyer]);
  const sameRole = record();
  const datum = decodeDatum(sameRole.output.plutusData!);
  sameRole.output.plutusData = encodeDatum({ ...datum, supplier: buyer });
  const overlapping = await createRegistry(script, provider(sameRole)).amend(invoiceKey, "33".repeat(32));
  assert.deepEqual(overlapping.requiredSigners, [buyer]);
});

test("getEntry maps every supported authenticated state and returns null when absent", async () => {
  for (const state of states) {
    const source = record(state);
    const entry = await createRegistry(script, provider(source)).getEntry(invoiceKey);
    assert.deepEqual(entry, { ...decodeDatum(source.output.plutusData!), utxoRef: `${source.input.txHash}#0` });
  }
  assert.equal(await createRegistry(script, provider()).getEntry(invoiceKey), null);
});

test("getEntry fails closed for malformed, ambiguous and unavailable current state", async () => {
  const valid = record();
  const wrongAddress = { ...valid, output: { ...valid.output, address: buyerAddress } };
  await assert.rejects(createRegistry(script, provider(wrongAddress)).getEntry(invoiceKey), { code: "submit-failed" });
  const wrongQuantity = { ...valid, output: { ...valid.output, amount: valid.output.amount.map(asset =>
    asset.unit === script.policyId + invoiceKey ? { ...asset, quantity: "2" } : asset) } };
  await assert.rejects(createRegistry(script, provider(wrongQuantity)).getEntry(invoiceKey), { code: "submit-failed" });
  const malformed = { ...valid, output: { ...valid.output, plutusData: "00" } };
  await assert.rejects(createRegistry(script, provider(malformed)).getEntry(invoiceKey), { code: "submit-failed" });
  const duplicate = { ...valid, input: { txHash: "13".repeat(32), outputIndex: 1 } };
  const ambiguous = { ...provider(), fetchAddressUTxOs: async (address: string) =>
    address === script.address ? [valid, duplicate] : funds.filter(f => f.output.address === address) };
  await assert.rejects(createRegistry(script, ambiguous).getEntry(invoiceKey), { code: "submit-failed" });
  const unavailableProvider = { ...provider(), fetchAddressUTxOs: async (): Promise<UTxO[]> => { throw new Error("offline"); } };
  await assert.rejects(createRegistry(script, unavailableProvider).getEntry(invoiceKey), { code: "provider-unavailable" });
});

test("with trusted parties, lookups ignore entries other parties registered for the same key", async () => {
  const outsider = "dd".repeat(28);
  const ours = record();
  const foreign = utxo("14".repeat(32), 0, script.address, [
    { unit: "lovelace", quantity: "3000000" }, { unit: script.policyId + invoiceKey, quantity: "1" },
  ], encodeDatum({ invoiceKey, commitment: "33".repeat(32), supplier: outsider, buyer: outsider, lender: null, state: "Available", version: 0 }));
  const both = { ...provider(ours), fetchAddressUTxOs: async (address: string) =>
    address === script.address ? [foreign, ours] : funds.filter(f => f.output.address === address) };
  const onlyForeign = { ...provider(), fetchAddressUTxOs: async (address: string) =>
    address === script.address ? [foreign] : funds.filter(f => f.output.address === address) };
  const trusted = { trustedParties: { supplier, buyer } };

  // Without trusted parties the outsider's duplicate makes every lookup fail (the audit's denial of service).
  await assert.rejects(createRegistry(script, both).getEntry(invoiceKey), { code: "submit-failed" });
  const entry = await createRegistry(script, both, trusted).getEntry(invoiceKey);
  assert.equal(entry?.commitment, commitment, "the deployment's own entry, not the outsider's");
  assert.equal(await createRegistry(script, onlyForeign, trusted).getEntry(invoiceKey), null, "a squatted key reads as free");
  // A transition builder uses the same lookup: the pledge spends the deployment's entry.
  const pledge = await createRegistry(script, both, trusted).pledge(invoiceKey, lender);
  assert.ok(body(pledge).inputs.some(input => input.txId === "10".repeat(32)));
  // Two entries with the trusted parties still fail closed.
  const duplicate = { ...ours, input: { txHash: "15".repeat(32), outputIndex: 1 } };
  const twoOfOurs = { ...provider(), fetchAddressUTxOs: async (address: string) =>
    address === script.address ? [ours, duplicate] : funds.filter(f => f.output.address === address) };
  await assert.rejects(createRegistry(script, twoOfOurs, trusted).getEntry(invoiceKey), { code: "submit-failed" });
});

test("awaitConfirmation handles pending, included, rejected and provider-failed transactions", async () => {
  const txId = "ab".repeat(32);
  const confirmed = { txHash: txId, txIndex: 2, blockHeight: 100, blockTime: 1_700_000_000,
    blockHash: "cd".repeat(32), slot: 200, validContract: true };
  const included = { ...provider(), fetchTransaction: async () => confirmed };
  assert.deepEqual(await createRegistry(script, included).awaitConfirmation(txId, 0), { confirmed: true, slot: 200 });

  const pending = { ...provider(), fetchTransaction: async () => null };
  assert.deepEqual(await createRegistry(script, pending).awaitConfirmation(txId, 0), { confirmed: false, slot: null });

  let calls = 0;
  const polling = { ...provider(), fetchTransaction: async () => ++calls === 1 ? null : confirmed,
    wait: async () => undefined };
  assert.deepEqual(await createRegistry(script, polling).awaitConfirmation(txId, 100), { confirmed: true, slot: 200 });
  assert.equal(calls, 2);

  const rejected = { ...provider(), fetchTransaction: async () => ({ ...confirmed, validContract: false }) };
  await assert.rejects(createRegistry(script, rejected).awaitConfirmation(txId, 0), { code: "script-rejected" });
  const failed = { ...provider(), fetchTransaction: async (): Promise<never> => { throw new Error("timeout"); } };
  await assert.rejects(createRegistry(script, failed).awaitConfirmation(txId, 0), { code: "provider-unavailable" });
});
