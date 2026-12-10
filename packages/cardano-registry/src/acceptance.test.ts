import assert from "node:assert/strict";
import { test } from "node:test";
import { acceptanceCheck, type AcceptanceScenario } from "./acceptance.js";
import type { LifecycleContext } from "./lifecycle.js";
function fixture() {
  const counts = [5, 3, 2, 2, 2];
  const scenarios: AcceptanceScenario[] = counts.map((n, i) => ({ name: `scenario-${i}`, excludedTransactions: [],
    events: Array.from({ length: n }, (_, j) => ({ kind: ([
      ["registered", "amended", "pledged", "defaulted", "closed"],
      ["registered", "pledged", "closed"], ["registered", "cancelled"],
      ["registered", "pledged"], ["registered", "pledged"],
    ] as const)[i][j], slot: i * 10 + j,
      txId: (i * 10 + j + 1).toString(16).padStart(64, "0"), entry: { invoiceKey: String(i + 1).repeat(64),
        commitment: "ab".repeat(32), buyer: "aa".repeat(28), supplier: "bb".repeat(28), lender: null,
        state: "Available", version: 0, utxoRef: `${i}-${j}#0` } })) }));
  const events = scenarios.flatMap(s => s.events.map(e => ({ ...e, invoiceKey: e.entry.invoiceKey, blockTime: "" })));
  let scans = 0;
  const context = { script: { policyId: "reviewed" }, checksum: "reviewed", registry: {
    listEvents: async () => { scans++; return events; },
    getEntry: async (key: string) => scenarios.find(s => s.events[0].entry.invoiceKey === key)!.events.at(-1)!.entry,
  }, provider: { fetchTransaction: async (id: string) => {
    const e = events.find(e => e.txId === id)!; return { txHash: id, slot: e.slot, validContract: true };
  } } } as unknown as LifecycleContext;
  return { context, scenarios, scans: () => scans };
}
test("consolidated acceptance uses one history scan for fourteen confirmations", async () => {
  const f = fixture(); const result = await acceptanceCheck(f.context, f.scenarios);
  assert.equal(result.status, "passed"); assert.equal(result.confirmedTransactionCount, 14);
  assert.equal(f.scans(), 1); assert.equal(result.signedTransactionCount + result.submittedTransactionCount, 0);
});
test("unexpected current state fails without changing expected evidence", async () => {
  const f = fixture(), original = JSON.stringify(f.scenarios);
  f.context.registry.getEntry = async () => null;
  assert.equal((await acceptanceCheck(f.context, f.scenarios)).status, "failed");
  assert.equal(JSON.stringify(f.scenarios), original);
});
test("unavailable history is incomplete rather than acceptance success", async () => {
  const f = fixture(); f.context.registry.listEvents = async () => { throw new Error("429"); };
  const result = await acceptanceCheck(f.context, f.scenarios);
  assert.equal(result.status, "incomplete"); assert.equal(result.confirmedTransactionCount, 0);
});
