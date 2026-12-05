import assert from "node:assert/strict";
import { test } from "node:test";
import { RegistryError } from "@invoice-veil/shared";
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

test("Blockfrost read requests retry transient failures without leaking credentials", async () => {
  let calls = 0;
  const delays: number[] = [];
  const restore = withFetch(async (url, options) => {
    calls++;
    assert.match(String(url), /^https:\/\/cardano-preprod\.blockfrost\.io\/api\/v0\/blocks\/latest$/);
    assert.equal((options?.headers as Record<string, string>).project_id, "secretFixture");
    if (calls === 1) return Response.json({ message: "limited" }, { status: 429, headers: { "retry-after": "0" } });
    if (calls === 2) return Response.json({ message: "down" }, { status: 503 });
    return Response.json({ hash: "ab".repeat(32), height: 123, slot: 456 });
  });
  try {
    const block = await blockfrostProvider("secretFixture", { sleep: async ms => { delays.push(ms); } }).fetchLatestBlock!();
    assert.deepEqual(block, { hash: "ab".repeat(32), height: 123, slot: 456 });
    assert.deepEqual(delays, [0, 200]);
    assert.equal(calls, 3);
  } finally { restore(); }

  const failedRestore = withFetch(async () => Response.json({}, { status: 401 }));
  try {
    await assert.rejects(blockfrostProvider("secretFixture").fetchLatestBlock!(), error => {
      assert.ok(error instanceof Error);
      assert.doesNotMatch(error.message, /secretFixture/);
      return true;
    });
  } finally { failedRestore(); }
});

test("Blockfrost address history is anchored, paginated and deduplicated", async () => {
  const row = (index: number) => ({ tx_hash: index.toString(16).padStart(64, "0"), tx_index: index,
    block_height: 100 + index, block_time: 1_700_000_000 + index });
  const urls: string[] = [];
  const restore = withFetch(async url => {
    urls.push(String(url));
    const page = Number(new URL(String(url)).searchParams.get("page"));
    if (page === 1) return Response.json(Array.from({ length: 100 }, (_, index) => row(index)));
    return Response.json([row(99), row(100)]);
  });
  try {
    const history = await blockfrostProvider("fixture").fetchAddressTransactions!("addr_test1fixture", 999);
    assert.equal(history.length, 101);
    assert.equal(history[0].txIndex, 0);
    assert.equal(history[100].txIndex, 100);
    assert.ok(urls.every(url => new URL(url).searchParams.get("to") === "999"));
    assert.equal(urls.length, 2);
  } finally { restore(); }
});

test("Blockfrost completes an exact page boundary and retries its final page", async () => {
  let calls = 0;
  const restore = withFetch(async url => {
    calls++;
    const page = Number(new URL(String(url)).searchParams.get("page"));
    if (page === 1) return Response.json(Array.from({ length: 100 }, (_, index) => ({
      tx_hash: index.toString(16).padStart(64, "0"), tx_index: index,
      block_height: 100 + index, block_time: 1_700_000_000 + index,
    })));
    if (calls === 2) return Response.json({}, { status: 503 });
    return Response.json([]);
  });
  try {
    const history = await blockfrostProvider("fixture", { sleep: async () => undefined })
      .fetchAddressTransactions!("addr_test1fixture", 999);
    assert.equal(history.length, 100);
    assert.equal(calls, 3);
  } finally { restore(); }
});

test("Blockfrost detects changing history and malformed JSON", async () => {
  const first = { tx_hash: "01".repeat(32), tx_index: 5, block_height: 500, block_time: 1_700_000_000 };
  let calls = 0;
  const restore = withFetch(async () => {
    calls++;
    if (calls === 1) return Response.json(Array.from({ length: 100 }, (_, index) => ({
      ...first, tx_hash: index.toString(16).padStart(64, "0"), tx_index: index,
    })));
    return Response.json([{ ...first, tx_hash: "ff".repeat(32), block_height: 499 }]);
  });
  try {
    await assert.rejects(blockfrostProvider("fixture").fetchAddressTransactions!("addr_test1fixture", 999),
      { code: "provider-unavailable" });
  } finally { restore(); }

  calls = 0;
  const malformedRestore = withFetch(async () => { calls++; return new Response("not-json", { status: 200 }); });
  try {
    await assert.rejects(blockfrostProvider("fixture", { sleep: async () => undefined }).fetchLatestBlock!(),
      { code: "provider-unavailable" });
    assert.equal(calls, 1);
  } finally { malformedRestore(); }
});

test("Blockfrost parses transaction, UTxO, redeemer and CBOR evidence", async () => {
  const txId = "ab".repeat(32);
  const datumHash = "cd".repeat(32);
  const restore = withFetch(async url => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith(`/txs/${txId}`)) return Response.json({ hash: txId, block: "ef".repeat(32),
      block_height: 10, block_time: 1_700_000_000, slot: 20, index: 1, valid_contract: true });
    if (path.endsWith(`/txs/${txId}/utxos`)) return Response.json({ hash: txId, inputs: [{
      tx_hash: "01".repeat(32), output_index: 0, address: "addr_test1input",
      amount: [{ unit: "lovelace", quantity: "1" }], inline_datum: null, data_hash: null,
      reference_script_hash: null, collateral: false, reference: false,
    }], outputs: [{ output_index: 1, address: "addr_test1output",
      amount: [{ unit: "lovelace", quantity: "2" }], inline_datum: null, data_hash: null,
      reference_script_hash: null, collateral: false }] });
    if (path.endsWith(`/txs/${txId}/redeemers`)) return Response.json([{ tx_index: 0, purpose: "spend",
      script_hash: "11".repeat(28), redeemer_data_hash: datumHash }]);
    if (path.endsWith(`/scripts/datum/${datumHash}/cbor`)) return Response.json({ cbor: "d87980" });
    if (path.endsWith(`/txs/${txId}/cbor`)) return Response.json({ cbor: "00" });
    return Response.json({}, { status: 404 });
  });
  try {
    const adapter = blockfrostProvider("fixture");
    assert.equal((await adapter.fetchTransaction!(txId))?.slot, 20);
    const io = await adapter.fetchTransactionIO!(txId);
    assert.equal(io?.inputs[0].reference, false);
    assert.equal(io?.outputs[0].input.outputIndex, 1);
    assert.equal((await adapter.fetchTransactionRedeemers!(txId))[0].data, "d87980");
    assert.equal(await adapter.fetchTransactionCbor!(txId), "00");
  } finally { restore(); }
});

test("Blockfrost submits raw signed CBOR once to the Preprod endpoint", async () => {
  const txId = "ab".repeat(32);
  let calls = 0;
  const restore = withFetch(async (url, options) => {
    calls++;
    assert.equal(String(url), "https://cardano-preprod.blockfrost.io/api/v0/tx/submit");
    assert.equal(options?.method, "POST");
    assert.equal((options?.headers as Record<string, string>)["Content-Type"], "application/cbor");
    assert.equal(Buffer.from(options?.body as Buffer).toString("hex"), "820001");
    return Response.json(txId);
  });
  try {
    assert.equal(await blockfrostProvider("preprodSecretFixture").submitTx!("820001", txId), txId);
    assert.equal(calls, 1);
  } finally { restore(); }
});

test("Blockfrost maps definite submission failures without retrying or leaking credentials", async () => {
  const txId = "ab".repeat(32);
  const cases = [
    [403, "invalid project", "provider-unavailable"],
    [429, "rate limited", "provider-unavailable"],
    [400, "ValidationTagMismatch script", "script-rejected"],
    [400, "BadInputsUTxO", "not-found"],
    [400, "FeeTooSmallUTxO", "insufficient-funds"],
    [400, "Mempool rejected", "submit-failed"],
  ] as const;
  for (const [status, body, code] of cases) {
    let calls = 0;
    const restore = withFetch(async () => { calls++; return new Response(body, { status }); });
    try {
      await assert.rejects(blockfrostProvider("preprodSecretFixture").submitTx!("00", txId), error => {
        assert.ok(error instanceof Error && "code" in error && error.code === code);
        assert.doesNotMatch(error.message, /preprodSecretFixture/);
        return true;
      });
      assert.equal(calls, 1);
    } finally { restore(); }
  }
});

test("Blockfrost reports network and server submission outcomes as ambiguous", async () => {
  const txId = "ab".repeat(32);
  for (const handler of [async () => { throw new TypeError("timeout"); },
    async () => new Response("server error", { status: 503 })]) {
    let calls = 0;
    const restore = withFetch(async () => { calls++; return handler(); });
    try {
      await assert.rejects(blockfrostProvider("fixture").submitTx!("00", txId), error => {
        assert.ok(error instanceof RegistryError);
        assert.equal(error.code, "submit-failed");
        assert.equal(error.detail, txId);
        assert.match(error.message, /uncertain/);
        return true;
      });
      assert.equal(calls, 1, "submission is never automatically retried");
    } finally { restore(); }
  }
});

test("Blockfrost rejects malformed successful submission responses", async () => {
  const restore = withFetch(async () => Response.json({ tx: "not-a-hash" }));
  try {
    await assert.rejects(blockfrostProvider("fixture").submitTx!("00", "ab".repeat(32)),
      { code: "provider-unavailable" });
  } finally { restore(); }
});
