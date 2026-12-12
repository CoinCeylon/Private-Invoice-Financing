import assert from "node:assert/strict";
import { before, test } from "node:test";
import { DEFAULT_PROTOCOL_PARAMETERS, DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST,
  DEFAULT_V3_COST_MODEL_LIST, cst, pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import type { IFetcher, UTxO } from "@meshsdk/core";
import { loadBlueprint } from "./blueprint.js";
import { decodeDatum, encodeDatum, encodeRegister, encodeSpend } from "./encoding.js";
import type { RegistryDatum } from "./encoding.js";
import { createRegistry } from "./registry.js";
import type { HistoricalUTxO, RegistryProvider, TransactionRedeemer } from "./provider.js";

const script = loadBlueprint();
const buyer = "bb".repeat(28);
const supplier = "aa".repeat(28);
const lender = "cc".repeat(28);
const invoiceKey = "11".repeat(32);
const otherKey = "44".repeat(32);
const commitment = "22".repeat(32);
const buyerAddress = serializeAddressObj(pubKeyAddress(buyer), 0);
const supplierAddress = serializeAddressObj(pubKeyAddress(supplier), 0);
const lenderAddress = serializeAddressObj(pubKeyAddress(lender), 0);
const offlineFetcher = { fetchUTxOs: async () => [] } as unknown as IFetcher;

function utxo(txHash: string, outputIndex: number, address: string, amount: UTxO["output"]["amount"], plutusData?: string): UTxO {
  return { input: { txHash, outputIndex }, output: { address, amount, plutusData } };
}

function funding(offset = 0): UTxO[] {
  return [buyerAddress, supplierAddress, lenderAddress].flatMap((address, role) => [
    utxo((offset + role * 2 + 1).toString(16).padStart(64, "0"), 0, address, [{ unit: "lovelace", quantity: "30000000" }]),
    utxo((offset + role * 2 + 2).toString(16).padStart(64, "0"), 0, address, [{ unit: "lovelace", quantity: "5000000" }]),
  ]);
}

function buildProvider(source?: UTxO, funds = funding()): RegistryProvider {
  return {
    async fetchAddressUTxOs(address) {
      return address === script.address ? source ? [source] : [] : funds.filter(item => item.output.address === address);
    },
    async fetchUTxOs() { return source ? [source] : []; },
    async parameters() { return { protocol: DEFAULT_PROTOCOL_PARAMETERS,
      costModels: [DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST] }; },
    async evaluate(cbor, inputs) {
      return new cst.OfflineEvaluatorScalus(offlineFetcher, "preprod").evaluateTx(cbor, inputs);
    },
  };
}

type Built = { cbor: string; txId: string; output: UTxO; datum: RegistryDatum; redeemer: string; purpose: "mint" | "spend" };

function registryOutput(cbor: string, txId: string): { output: UTxO; datum: RegistryDatum } {
  const outputs = cst.deserializeTx(cbor).body().toCore().outputs;
  const outputIndex = outputs.findIndex(output => output.address === script.address);
  const output = outputs[outputIndex];
  assert.ok(output && output.datum && typeof output.datum === "object" && "cbor" in output.datum);
  const amount = [{ unit: "lovelace", quantity: output.value.coins.toString() },
    ...[...(output.value.assets ?? new Map())].map(([unit, quantity]) => ({ unit: String(unit), quantity: quantity.toString() }))];
  const datum = decodeDatum(output.datum.cbor);
  return { output: utxo(txId, outputIndex, script.address, amount, output.datum.cbor), datum };
}

async function register(key: string, funds = funding()): Promise<Built> {
  const tx = await createRegistry(script, buildProvider(undefined, funds)).register({
    invoiceKey: key, commitment, supplier, buyer,
  });
  const result = registryOutput(tx.cbor, tx.txId);
  return { ...tx, ...result, purpose: "mint", redeemer: encodeRegister(result.datum) };
}

async function spend(source: Built, action: "amend" | "pledge" | "default" | "close" | "cancel"): Promise<Built> {
  const registry = createRegistry(script, buildProvider(source.output));
  const tx = action === "amend" ? await registry.amend(source.datum.invoiceKey, source.datum.commitment) :
    action === "pledge" ? await registry.pledge(source.datum.invoiceKey, lender) :
    action === "default" ? await registry.markDefaulted(source.datum.invoiceKey) :
    action === "close" ? await registry.close(source.datum.invoiceKey) :
    await registry.cancel(source.datum.invoiceKey);
  const result = registryOutput(tx.cbor, tx.txId);
  const redeemer = action === "amend" ? encodeSpend("amend", result.datum.commitment) :
    action === "pledge" ? encodeSpend("pledge", lender) :
    action === "default" ? encodeSpend("markDefaulted") :
    action === "close" ? encodeSpend("close") : encodeSpend("cancel");
  return { ...tx, ...result, purpose: "spend", redeemer };
}

type Evidence = Built & { source?: Built; valid?: boolean; outputs?: UTxO[]; redeemers?: TransactionRedeemer[] };

function historical(value: UTxO): HistoricalUTxO {
  return { ...value, collateral: false, reference: false };
}

function readProvider(evidence: Evidence[]): RegistryProvider {
  const base = buildProvider();
  const rows = evidence.map((item, index) => ({ txHash: item.txId, txIndex: index % 2,
    blockHeight: 100 + Math.floor(index / 2), blockTime: 1_700_000_000 + index }));
  const byHash = new Map(evidence.map((item, index) => [item.txId, { item, row: rows[index] }]));
  return {
    ...base,
    async fetchLatestBlock() { return { hash: "ff".repeat(32), height: 999, slot: 999 }; },
    async fetchAddressTransactions(_address, toBlock) { assert.equal(toBlock, 999); return rows; },
    async fetchTransaction(txHash) {
      const value = byHash.get(txHash);
      if (!value) return null;
      return { ...value.row, blockHash: "ee".repeat(32), slot: 1_000 + evidence.indexOf(value.item),
        validContract: value.item.valid !== false };
    },
    async fetchTransactionIO(txHash) {
      const value = byHash.get(txHash)?.item;
      if (!value) return null;
      return { hash: txHash, inputs: value.source ? [historical(value.source.output)] : [],
        outputs: (value.outputs ?? [value.output]).map(historical) };
    },
    async fetchTransactionRedeemers(txHash) {
      const value = byHash.get(txHash)?.item;
      if (!value) return [];
      return value.redeemers ?? [{ index: 0, purpose: value.purpose, scriptHash: script.policyId, data: value.redeemer }];
    },
    async fetchTransactionCbor(txHash) { return byHash.get(txHash)?.item.cbor ?? null; },
  };
}

let registered: Built;
let amended: Built;
let pledged: Built;
let defaulted: Built;
let closedFromDefault: Built;
let closedFromPledge: Built;
let cancelled: Built;
let otherRegistered: Built;

before(async () => {
  registered = await register(invoiceKey);
  amended = await spend(registered, "amend");
  pledged = await spend(amended, "pledge");
  defaulted = await spend(pledged, "default");
  closedFromDefault = await spend(defaulted, "close");
  closedFromPledge = await spend(pledged, "close");
  cancelled = await spend(registered, "cancel");
  otherRegistered = await register(otherKey, funding(20));
});

test("listEvents reconstructs a complete lifecycle in ledger order with an exclusive slot cursor", async () => {
  const evidence: Evidence[] = [
    { ...registered }, { ...amended, source: registered }, { ...pledged, source: amended },
    { ...defaulted, source: pledged }, { ...closedFromDefault, source: defaulted },
  ];
  const registry = createRegistry(script, readProvider(evidence));
  const events = await registry.listEvents();
  assert.deepEqual(events.map(event => event.kind), ["registered", "amended", "pledged", "defaulted", "closed"]);
  assert.equal(events[1].entry.commitment, events[0].entry.commitment, "same-commitment amendment is valid");
  assert.equal(events[1].entry.version, 1);
  assert.ok(events.every(event => event.blockTime.endsWith("Z")));
  assert.deepEqual((await registry.listEvents(events[2].slot)).map(event => event.kind), ["defaulted", "closed"]);
});

test("listEvents recognizes closure from Pledged and cancellation", async () => {
  const closeEvents = await createRegistry(script, readProvider([
    { ...registered }, { ...amended, source: registered }, { ...pledged, source: amended },
    { ...closedFromPledge, source: pledged },
  ])).listEvents();
  assert.equal(closeEvents.at(-1)?.kind, "closed");
  const cancelEvents = await createRegistry(script, readProvider([
    { ...registered }, { ...cancelled, source: registered },
  ])).listEvents();
  assert.deepEqual(cancelEvents.map(event => event.kind), ["registered", "cancelled"]);
});

test("listEvents ignores unrelated and phase-2-invalid address transactions", async () => {
  const unrelated: Evidence = { ...amended, source: undefined,
    output: utxo(amended.txId, 0, script.address, [{ unit: "lovelace", quantity: "2000000" }]),
    outputs: [utxo(amended.txId, 0, script.address, [{ unit: "lovelace", quantity: "2000000" }])], redeemers: [] };
  assert.deepEqual(await createRegistry(script, readProvider([unrelated])).listEvents(), []);
  const invalid: Evidence = { ...registered, valid: false,
    output: { ...registered.output, output: { ...registered.output.output, plutusData: "00" } } };
  assert.deepEqual(await createRegistry(script, readProvider([invalid])).listEvents(), []);
});

test("listEvents rejects malformed evidence and broken predecessor continuity", async () => {
  const malformed: Evidence = { ...registered,
    output: { ...registered.output, output: { ...registered.output.output, plutusData: "00" } } };
  await assert.rejects(createRegistry(script, readProvider([malformed])).listEvents(), { code: "submit-failed" });
  await assert.rejects(createRegistry(script, readProvider([{ ...pledged, source: amended }])).listEvents(),
    { code: "submit-failed" });
  const missing = readProvider([{ ...registered }]);
  missing.fetchTransactionIO = async () => null;
  await assert.rejects(createRegistry(script, missing).listEvents(), { code: "submit-failed" });
});

test("external batches preserve distinct kinds and leave out frozen replay-identity collisions", async () => {
  const otherDatum = otherRegistered.datum;
  const amendedOutput = { ...amended.output, input: { txHash: amended.txId, outputIndex: 0 } };
  const pledgedOtherDatum: RegistryDatum = { ...otherDatum, lender, state: "Pledged" };
  const pledgedOther = utxo(amended.txId, 1, script.address, otherRegistered.output.output.amount,
    encodeDatum(pledgedOtherDatum));
  const distinctBatch: Evidence = { ...amended, source: undefined, outputs: [amendedOutput, pledgedOther],
    redeemers: [
      { index: 0, purpose: "spend", scriptHash: script.policyId, data: encodeSpend("amend", amended.datum.commitment) },
      { index: 1, purpose: "spend", scriptHash: script.policyId, data: encodeSpend("pledge", lender) },
    ] };
  const distinctProvider = readProvider([{ ...registered }, { ...otherRegistered }, distinctBatch]);
  distinctProvider.fetchTransactionIO = async txHash => txHash === amended.txId ? {
    hash: txHash, inputs: [historical(registered.output), historical(otherRegistered.output)],
    outputs: [historical(amendedOutput), historical(pledgedOther)],
  } : readProvider([{ ...registered }, { ...otherRegistered }]).fetchTransactionIO!(txHash);
  const distinct = await createRegistry(script, distinctProvider).listEvents();
  assert.deepEqual(distinct.slice(-2).map(event => event.kind), ["amended", "pledged"]);

  const pledgedFirstDatum: RegistryDatum = { ...registered.datum, lender, state: "Pledged" };
  const pledgedFirst = utxo(amended.txId, 0, script.address, registered.output.output.amount, encodeDatum(pledgedFirstDatum));
  const collision = { ...distinctBatch, outputs: [pledgedFirst, pledgedOther], redeemers: [
    { index: 0, purpose: "spend" as const, scriptHash: script.policyId, data: encodeSpend("pledge", lender) },
    { index: 1, purpose: "spend" as const, scriptHash: script.policyId, data: encodeSpend("pledge", lender) },
  ] };
  const collisionProvider = readProvider([{ ...registered }, { ...otherRegistered }, collision]);
  collisionProvider.fetchTransactionIO = async txHash => txHash === amended.txId ? {
    hash: txHash, inputs: [historical(registered.output), historical(otherRegistered.output)],
    outputs: [historical(pledgedFirst), historical(pledgedOther)],
  } : readProvider([{ ...registered }, { ...otherRegistered }]).fetchTransactionIO!(txHash);
  // The colliding batch is left out instead of failing the scan for every invoice (it was a permanent halt of the
  // indexer); the registrations before it are still returned, and no two events share a (txId, kind).
  const collided = await createRegistry(script, collisionProvider).listEvents();
  assert.deepEqual(collided.map(event => event.kind), ["registered", "registered"]);
  assert.ok(collided.every(event => event.txId !== amended.txId));
});

test("events descending from a left-out batch are left out too, others keep flowing", async () => {
  const pledgedFirstDatum: RegistryDatum = { ...registered.datum, lender, state: "Pledged" };
  const pledgedOtherDatum: RegistryDatum = { ...otherRegistered.datum, lender, state: "Pledged" };
  const pledgedFirst = utxo(amended.txId, 0, script.address, registered.output.output.amount, encodeDatum(pledgedFirstDatum));
  const pledgedOther = utxo(amended.txId, 1, script.address, otherRegistered.output.output.amount, encodeDatum(pledgedOtherDatum));
  const collision: Evidence = { ...amended, source: undefined, outputs: [pledgedFirst, pledgedOther], redeemers: [
    { index: 0, purpose: "spend", scriptHash: script.policyId, data: encodeSpend("pledge", lender) },
    { index: 1, purpose: "spend", scriptHash: script.policyId, data: encodeSpend("pledge", lender) },
  ] };
  // A later close of one of the batch's outputs, and an unrelated registration after it.
  const closedDatum: RegistryDatum = { ...pledgedFirstDatum, state: "Closed" };
  const closeOutput = utxo(closedFromPledge.txId, 0, script.address, registered.output.output.amount, encodeDatum(closedDatum));
  const close: Evidence = { ...closedFromPledge, source: undefined, outputs: [closeOutput] };
  const third = await register("33".repeat(32), funding(50));
  const provider = readProvider([{ ...registered }, { ...otherRegistered }, collision, close, { ...third }]);
  const base = readProvider([{ ...registered }, { ...otherRegistered }, { ...third }]);
  provider.fetchTransactionIO = async txHash => txHash === amended.txId
    ? { hash: txHash, inputs: [historical(registered.output), historical(otherRegistered.output)],
      outputs: [historical(pledgedFirst), historical(pledgedOther)] }
    : txHash === closedFromPledge.txId
      ? { hash: txHash, inputs: [historical(pledgedFirst)], outputs: [historical(closeOutput)] }
      : base.fetchTransactionIO!(txHash);
  const events = await createRegistry(script, provider).listEvents();
  assert.deepEqual(events.map(event => [event.kind, event.invoiceKey]),
    [["registered", registered.datum.invoiceKey], ["registered", otherRegistered.datum.invoiceKey], ["registered", "33".repeat(32)]]);
});

test("listEvents reuses reconstructed transactions across scans", async () => {
  const provider = readProvider([{ ...registered }, { ...amended, source: registered }]);
  const fetchTransaction = provider.fetchTransaction!.bind(provider);
  let detailCalls = 0;
  provider.fetchTransaction = async txHash => { detailCalls += 1; return fetchTransaction(txHash); };
  const registry = createRegistry(script, provider);
  assert.equal((await registry.listEvents()).length, 2);
  assert.equal(detailCalls, 2);
  assert.equal((await registry.listEvents(1_000)).length, 1, "afterSlot still filters");
  assert.equal(detailCalls, 2, "the second scan fetched no transaction details");
});

test("duplicate invoice registrations remain independent historical lineages", async () => {
  const duplicate = await register(invoiceKey, funding(40));
  const firstPledge = await spend(registered, "pledge");
  const secondPledge = await spend(duplicate, "pledge");
  const events = await createRegistry(script, readProvider([
    { ...registered }, { ...duplicate }, { ...firstPledge, source: registered }, { ...secondPledge, source: duplicate },
  ])).listEvents();
  assert.deepEqual(events.map(event => event.kind), ["registered", "registered", "pledged", "pledged"]);
  assert.equal(new Set(events.map(event => event.entry.utxoRef)).size, 4);
});
