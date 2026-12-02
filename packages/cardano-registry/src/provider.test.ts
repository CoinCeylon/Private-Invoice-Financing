import assert from "node:assert/strict";
import { test } from "node:test";
import { blockfrostProvider } from "./provider.js";

function withFetch(handler: typeof fetch) {
  const original = globalThis.fetch;
  globalThis.fetch = handler;
  return () => { globalThis.fetch = original; };
}

test("Blockfrost adapter reads current protocol parameters and cost models", async () => {
  const restore = withFetch(async (_url, options) => {
    assert.equal((options?.headers as Record<string, string>).project_id, "preprodFixture");
    return Response.json({ min_fee_a: 44, min_fee_b: 155381, price_mem: 0.0577, price_step: 0.0000721,
      coins_per_utxo_size: 4310, max_tx_size: 16384, max_val_size: 5000, collateral_percent: 150,
      max_collateral_inputs: 3, max_tx_ex_mem: "16000000", max_tx_ex_steps: "10000000000",
      cost_models_raw: { PlutusV1: [1], PlutusV2: [2], PlutusV3: [3] } });
  });
  try {
    const params = await blockfrostProvider("preprodFixture").parameters();
    assert.equal(params.protocol.coinsPerUtxoSize, 4310);
    assert.deepEqual(params.costModels, [[1], [2], [3]]);
  } finally { restore(); }
});

test("Blockfrost adapter distinguishes script failure, missing input and provider failure", async () => {
  const cases = [
    [{ result: { EvaluationFailure: { ScriptFailures: {} } } }, "script-rejected"],
    [{ result: { EvaluationFailure: { UnknownInputs: [] } } }, "not-found"],
    [{ unexpected: true }, "provider-unavailable"],
  ] as const;
  for (const [body, code] of cases) {
    const restore = withFetch(async () => Response.json(body));
    try {
      await assert.rejects(blockfrostProvider("preprodFixture").evaluate("00", []), { code });
    } finally { restore(); }
  }
  const restore = withFetch(async () => Response.json({ message: "Unauthorized" }, { status: 401 }));
  try {
    await assert.rejects(blockfrostProvider("preprodFixture").fetchAddressUTxOs("addr_test1"), { code: "provider-unavailable" });
  } finally { restore(); }
});
