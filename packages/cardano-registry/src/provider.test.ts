import assert from "node:assert/strict";
import { test } from "node:test";
import { RegistryError } from "@invoice-veil/shared";
import {
  DEMETER_PREPROD_URL, MAX_ADDRESS_UTXO_PAGES, blockfrostProvider, demeterProvider, providerFromEnvironment,
} from "./provider.js";

function withFetch(handler: typeof fetch) {
  const original = globalThis.fetch;
  globalThis.fetch = handler;
  return () => { globalThis.fetch = original; };
}

test("Blockfrost adapter reads current protocol parameters and cost models", async () => {
  const restore = withFetch(async (_url, options) => {
    assert.equal((options?.headers as Record<string, string>).project_id, "preprodFixture");
    return Response.json({ protocol_major: 11, min_fee_a: 44, min_fee_b: 155381, price_mem: 0.0577, price_step: 0.0000721,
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

test("Blockfrost keeps its JSON evaluator endpoint and ignores unsupported additional UTxOs", async () => {
  const restore = withFetch(async (url, options) => {
    assert.equal(String(url), "https://cardano-preprod.blockfrost.io/api/v0/utils/txs/evaluate/utxos");
    assert.equal(options?.method, "POST");
    assert.equal((options?.headers as Record<string, string>)["Content-Type"], "application/json");
    assert.deepEqual(JSON.parse(String(options?.body)), { cbor: "820001", additionalUtxoSet: [] });
    return Response.json({ EvaluationResult: { "spend:0": { memory: 1, steps: 2 } } });
  });
  try {
    assert.deepEqual(await blockfrostProvider("preprodFixture").evaluate("820001", [{
      input: { txHash: "ab".repeat(32), outputIndex: 0 },
      output: { address: "addr_test1fixture", amount: [{ unit: "lovelace", quantity: "1" }] },
    }]), [{ tag: "SPEND", index: 0, budget: { mem: 1, steps: 2 } }]);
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

test("Blockfrost stops reading a flooded wallet address after a bounded number of UTxO pages", async () => {
  const output = (index: number) => ({ tx_hash: index.toString(16).padStart(64, "0"), output_index: 0,
    address: "addr_test1fixture", amount: [{ unit: "lovelace", quantity: "1000000" }],
    inline_datum: null, data_hash: null, reference_script_hash: null });
  let pages = 0;
  const restore = withFetch(async () => {
    pages += 1;
    return Response.json(Array.from({ length: 100 }, (_, index) => output(pages * 100 + index)));
  });
  try {
    await assert.rejects(blockfrostProvider("fixture").fetchAddressUTxOs("addr_test1fixture"),
      (error: unknown) => error instanceof RegistryError && error.code === "provider-unavailable" && /Consolidate the wallet/.test(error.message));
    assert.equal(pages, MAX_ADDRESS_UTXO_PAGES);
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
  const datumHash = "923918e403bf43c34b4ef6b48eb2ee04babed17320d8d1b9ff9ad086e86f44ec";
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
    [400, "ValidationTagMismatch script", "provider-unavailable"],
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

test("Blockfrost submission classification requires structured phase-2 evidence", async () => {
  const txId = "cd".repeat(32);
  const cases = [
    [400, "script service unavailable", "submit-failed"],
    [400, "MissingRequiredScripts", "provider-unavailable"],
    [400, "MissingRequiredSignatures", "missing-signature"],
    [400, "ScriptExecutionFailure", "script-rejected"],
    [500, "ScriptExecutionFailure from upstream", "submit-failed"],
  ] as const;
  for (const [status, body, code] of cases) {
    let calls = 0;
    const restore = withFetch(async () => { calls++; return new Response(body, { status }); });
    try {
      await assert.rejects(blockfrostProvider("opaque-submit-key").submitTx!("00", txId), error => {
        assert.ok(error instanceof RegistryError);
        assert.equal(error.code, code);
        assert.doesNotMatch(error.message, /opaque-submit-key/);
        if (status >= 500) {
          assert.equal(error.detail, txId);
          assert.match(error.message, /ambiguous|uncertain/);
        }
        return true;
      });
      assert.equal(calls, 1);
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

test("provider selection is explicit and fails closed without matching credentials", () => {
  assert.doesNotThrow(() => providerFromEnvironment({
    CARDANO_NETWORK: "preprod", CARDANO_PROVIDER: "blockfrost", BLOCKFROST_PROJECT_ID: "preprodFixture",
  }));
  assert.doesNotThrow(() => providerFromEnvironment({
    CARDANO_NETWORK: "preprod", CARDANO_PROVIDER: "demeter", DEMETER_API_KEY: "opaque-demeter-key",
  }));
  for (const environment of [
    { CARDANO_NETWORK: "mainnet", CARDANO_PROVIDER: "demeter", DEMETER_API_KEY: "opaque-key" },
    { CARDANO_NETWORK: "preprod", CARDANO_PROVIDER: "demeter" },
    { CARDANO_NETWORK: "preprod", CARDANO_PROVIDER: "blockfrost" },
    { CARDANO_NETWORK: "preprod", DEMETER_API_KEY: "opaque-key", BLOCKFROST_PROJECT_ID: "preprodFixture" },
  ]) {
    assert.throws(() => providerFromEnvironment(environment), { code: "provider-unavailable" });
  }
});

test("Ogmios evaluator selection is explicit and independent from the query provider", () => {
  assert.equal(providerFromEnvironment({
    CARDANO_NETWORK: "preprod", CARDANO_PROVIDER: "demeter", DEMETER_API_KEY: "demeter-key",
  }).evaluatorName, "demeter");
  const provider = providerFromEnvironment({
    CARDANO_NETWORK: "preprod", CARDANO_PROVIDER: "demeter", DEMETER_API_KEY: "demeter-key",
    CARDANO_EVALUATOR: "ogmios", OGMIOS_URL: "https://cardano-preprod-v7.ogmios-m1.dmtr.host",
    OGMIOS_API_KEY: "ogmios-key",
  });
  assert.equal(provider.evaluatorName, "ogmios");
  for (const environment of [
    { CARDANO_NETWORK: "preprod", CARDANO_PROVIDER: "demeter", DEMETER_API_KEY: "demeter-key", CARDANO_EVALUATOR: "unknown" },
    { CARDANO_NETWORK: "preprod", CARDANO_PROVIDER: "demeter", DEMETER_API_KEY: "demeter-key", CARDANO_EVALUATOR: "ogmios" },
    { CARDANO_NETWORK: "preprod", CARDANO_PROVIDER: "demeter", DEMETER_API_KEY: "demeter-key", CARDANO_EVALUATOR: "ogmios", OGMIOS_URL: "http://cardano-preprod-v7.ogmios-m1.dmtr.host", OGMIOS_API_KEY: "ogmios-key" },
    { CARDANO_NETWORK: "preprod", CARDANO_PROVIDER: "demeter", DEMETER_API_KEY: "demeter-key", CARDANO_EVALUATOR: "ogmios", OGMIOS_URL: "https://user:pass@cardano-preprod-v7.ogmios-m1.dmtr.host", OGMIOS_API_KEY: "ogmios-key" },
    { CARDANO_NETWORK: "preprod", CARDANO_PROVIDER: "demeter", DEMETER_API_KEY: "demeter-key", CARDANO_EVALUATOR: "ogmios", OGMIOS_URL: "https://evil.example", OGMIOS_API_KEY: "ogmios-key" },
  ]) {
    assert.throws(() => providerFromEnvironment(environment), { code: "provider-unavailable" });
  }
});

test("Ogmios sends correlated JSON-RPC requests, verifies Preprod, and maps V7 budgets", async () => {
  const requests: Array<{ method: string; id: unknown; params?: unknown }> = [];
  const restore = withFetch(async (url, options) => {
    if (String(url).endsWith("/api/v0/genesis")) return Response.json({ network_magic: 1 });
    const request = JSON.parse(String(options?.body));
    requests.push(request);
    assert.equal(options?.method, "POST");
    assert.equal((options?.headers as Record<string, string>)["dmtr-api-key"], "ogmios-secret");
    assert.equal((options?.headers as Record<string, string>)["Content-Type"], "application/json");
    assert.equal(request.jsonrpc, "2.0");
    if (request.method === "queryNetwork/tip") {
      return Response.json({ jsonrpc: "2.0", method: request.method, id: request.id,
        result: { tip: { id: "ab".repeat(32), slot: 140807654 } } });
    }
    if (request.method === "queryNetwork/genesisConfiguration") {
      assert.deepEqual(request.params, { era: "shelley" });
      return Response.json({ jsonrpc: "2.0", method: request.method, id: request.id,
        result: { networkMagic: 1 } });
    }
    assert.equal(request.method, "evaluateTransaction");
    assert.deepEqual(request.params, { transaction: { cbor: "820001" } });
    return Response.json({ jsonrpc: "2.0", method: request.method, id: request.id,
      result: [
        { validator: "mint:0", budget: { memory: 123, cpu: 456 } },
        { validator: "spend:1", budget: { memory: 7, cpu: 8 } },
      ] });
  });
  try {
    const provider = providerFromEnvironment({
      CARDANO_NETWORK: "preprod", CARDANO_PROVIDER: "demeter", DEMETER_API_KEY: "demeter-secret",
      CARDANO_EVALUATOR: "ogmios", OGMIOS_URL: "https://cardano-preprod-v7.ogmios-m1.dmtr.host",
      OGMIOS_API_KEY: "ogmios-secret",
    }, { sleep: async () => undefined });
    assert.deepEqual(await provider.evaluate("820001", []), [
      { tag: "MINT", index: 0, budget: { mem: 123, steps: 456 } },
      { tag: "SPEND", index: 1, budget: { mem: 7, steps: 8 } },
    ]);
    const verification = await provider.verifyNetwork!();
    assert.equal(verification?.networkMagic, 1);
    assert.equal(verification?.tip.slot, 140807654);
    assert.equal(verification?.synchronized, true);
    assert.deepEqual(requests.map(request => request.method), [
      "evaluateTransaction", "queryNetwork/tip", "queryNetwork/genesisConfiguration",
    ]);
    assert.equal(new Set(requests.map(request => String(request.id))).size, requests.length);
  } finally { restore(); }
});

test("Ogmios rejects correlation, malformed and duplicate redeemer responses without fallback", async () => {
  const responses = [
    { jsonrpc: "2.0", method: "evaluateTransaction", id: "wrong", result: [] },
    { jsonrpc: "2.0", method: "evaluateTransaction", id: "ignored", result: [{ validator: "certificate:0", budget: { memory: 1, cpu: 2 } }] },
    { jsonrpc: "2.0", method: "evaluateTransaction", id: "ignored", result: [{ validator: "mint:0", budget: { memory: 1, cpu: 2 } }, { validator: "mint:0", budget: { memory: 3, cpu: 4 } }] },
  ];
  for (const body of responses) {
    const restore = withFetch(async (url, options) => {
      if (String(url).endsWith("/api/v0/genesis")) return Response.json({ network_magic: 1 });
      const request = JSON.parse(String(options?.body));
      assert.equal(String(url), "https://cardano-preprod-v7.ogmios-m1.dmtr.host/");
      return Response.json({ ...body, id: body.id === "ignored" ? request.id : body.id });
    });
    try {
      const provider = providerFromEnvironment({
        CARDANO_NETWORK: "preprod", CARDANO_PROVIDER: "demeter", DEMETER_API_KEY: "demeter-secret",
        CARDANO_EVALUATOR: "ogmios", OGMIOS_URL: "https://cardano-preprod-v7.ogmios-m1.dmtr.host", OGMIOS_API_KEY: "ogmios-secret",
      }, { sleep: async () => undefined });
      await assert.rejects(provider.evaluate("820001", []), { code: "provider-unavailable" });
    } finally { restore(); }
  }
});

test("Ogmios preserves structured error classes and bounded transient retries", async () => {
  const cases = [
    [{ code: "ScriptExecutionFailure", message: "validator failed" }, "script-rejected"],
    [{ code: "UnknownOutputReference", message: "input already spent" }, "not-found"],
    [{ code: "UnsupportedEra", message: "unsupported era" }, "provider-unavailable"],
  ] as const;
  for (const [errorBody, code] of cases) {
    const restore = withFetch(async (url, options) => {
      if (String(url).endsWith("/api/v0/genesis")) return Response.json({ network_magic: 1 });
      const request = JSON.parse(String(options?.body));
      return Response.json({ jsonrpc: "2.0", method: request.method, id: request.id, error: errorBody });
    });
    try {
      const provider = providerFromEnvironment({
        CARDANO_NETWORK: "preprod", CARDANO_PROVIDER: "demeter", DEMETER_API_KEY: "demeter-secret",
        CARDANO_EVALUATOR: "ogmios", OGMIOS_URL: "https://cardano-preprod-v7.ogmios-m1.dmtr.host", OGMIOS_API_KEY: "ogmios-secret",
      }, { sleep: async () => undefined });
      await assert.rejects(provider.evaluate("820001", []), { code });
    } finally { restore(); }
  }
  for (const status of [401, 429, 500]) {
    let calls = 0;
    const restore = withFetch(async (url, options) => {
      calls++;
      if (String(url).endsWith("/api/v0/genesis")) return Response.json({ network_magic: 1 });
      const request = JSON.parse(String(options?.body));
      return new Response(JSON.stringify({ error: "ogmios-secret 820001" }), { status, headers: { "retry-after": "0" } });
    });
    try {
      const provider = providerFromEnvironment({
        CARDANO_NETWORK: "preprod", CARDANO_PROVIDER: "demeter", DEMETER_API_KEY: "demeter-secret",
        CARDANO_EVALUATOR: "ogmios", OGMIOS_URL: "https://cardano-preprod-v7.ogmios-m1.dmtr.host", OGMIOS_API_KEY: "ogmios-secret",
      }, { sleep: async () => undefined });
      await assert.rejects(provider.evaluate("820001", []), error => {
        assert.ok(error instanceof RegistryError);
        assert.equal(error.code, "provider-unavailable");
        assert.doesNotMatch(error.message, /ogmios-secret|820001/);
        assert.doesNotMatch(error.detail ?? "", /ogmios-secret|820001/);
        return true;
      });
      assert.equal(calls, status === 401 ? 2 : 4);
    } finally { restore(); }
  }

  let calls = 0;
  const timeoutRestore = withFetch(async url => {
    calls++;
    if (String(url).endsWith("/api/v0/genesis")) return Response.json({ network_magic: 1 });
    throw new TypeError("timeout");
  });
  try {
    const provider = providerFromEnvironment({
      CARDANO_NETWORK: "preprod", CARDANO_PROVIDER: "demeter", DEMETER_API_KEY: "demeter-secret",
      CARDANO_EVALUATOR: "ogmios", OGMIOS_URL: "https://cardano-preprod-v7.ogmios-m1.dmtr.host", OGMIOS_API_KEY: "ogmios-secret",
    }, { sleep: async () => undefined });
    await assert.rejects(provider.evaluate("820001", []), error => {
      assert.ok(error instanceof RegistryError);
      assert.equal(error.code, "provider-unavailable");
      assert.match(error.message, /category=network/);
      return true;
    });
    assert.equal(calls, 4);
  } finally { timeoutRestore(); }
});

test("Ogmios does not promote generic outer script text to phase-2 rejection", async () => {
  const restore = withFetch(async (url, options) => {
    if (String(url).endsWith("/api/v0/genesis")) return Response.json({ network_magic: 1 });
    const request = JSON.parse(String(options?.body));
    return Response.json({ jsonrpc: "2.0", method: request.method, id: request.id,
      error: { code: "EvaluationFailure", message: "script backend unavailable" } });
  });
  try {
    const provider = providerFromEnvironment({
      CARDANO_NETWORK: "preprod", CARDANO_PROVIDER: "demeter", DEMETER_API_KEY: "demeter-secret",
      CARDANO_EVALUATOR: "ogmios", OGMIOS_URL: "https://cardano-preprod-v7.ogmios-m1.dmtr.host", OGMIOS_API_KEY: "ogmios-secret",
    }, { sleep: async () => undefined });
    await assert.rejects(provider.evaluate("820001", []), { code: "provider-unavailable" });
  } finally { restore(); }
});

test("Ogmios rejects a non-Preprod Shelley genesis response", async () => {
  const restore = withFetch(async (url, options) => {
    if (String(url).endsWith("/api/v0/genesis")) return Response.json({ network_magic: 1 });
    const request = JSON.parse(String(options?.body));
    if (request.method === "queryNetwork/tip") {
      return Response.json({ jsonrpc: "2.0", method: request.method, id: request.id,
        result: { tip: { id: "ab".repeat(32), slot: 1 } } });
    }
    return Response.json({ jsonrpc: "2.0", method: request.method, id: request.id,
      result: { networkMagic: 2 } });
  });
  try {
    const provider = providerFromEnvironment({
      CARDANO_NETWORK: "preprod", CARDANO_PROVIDER: "demeter", DEMETER_API_KEY: "demeter-secret",
      CARDANO_EVALUATOR: "ogmios", OGMIOS_URL: "https://cardano-preprod-v7.ogmios-m1.dmtr.host", OGMIOS_API_KEY: "ogmios-secret",
    }, { sleep: async () => undefined });
    await assert.rejects(provider.verifyNetwork!(), { code: "provider-unavailable" });
  } finally { restore(); }
});

test("Ogmios evaluator requests are serialized on the free-tier connection", async () => {
  let active = 0;
  let maximum = 0;
  const restore = withFetch(async (url, options) => {
    if (String(url).endsWith("/api/v0/genesis")) return Response.json({ network_magic: 1 });
    const request = JSON.parse(String(options?.body));
    active++;
    maximum = Math.max(maximum, active);
    await new Promise(resolve => setTimeout(resolve, 5));
    active--;
    return Response.json({ jsonrpc: "2.0", method: request.method, id: request.id,
      result: [{ validator: "mint:0", budget: { memory: 1, cpu: 2 } }] });
  });
  try {
    const provider = providerFromEnvironment({
      CARDANO_NETWORK: "preprod", CARDANO_PROVIDER: "demeter", DEMETER_API_KEY: "demeter-secret",
      CARDANO_EVALUATOR: "ogmios", OGMIOS_URL: "https://cardano-preprod-v7.ogmios-m1.dmtr.host", OGMIOS_API_KEY: "ogmios-secret",
    }, { sleep: async () => undefined });
    await Promise.all([provider.evaluate("820001", []), provider.evaluate("820001", [])]);
    assert.equal(maximum, 1);
  } finally { restore(); }
});

test("Demeter uses the documented Preprod URL and header without putting its key in the URL", async () => {
  const secret = "dmtr-secret-without-network-prefix";
  const urls: string[] = [];
  const restore = withFetch(async (url, options) => {
    urls.push(String(url));
    assert.equal((options?.headers as Record<string, string>).project_id, secret);
    assert.equal((options?.headers as Record<string, string>)["dmtr-api-key"], undefined);
    if (String(url).endsWith("/genesis")) return Response.json({ network_magic: 1 });
    return Response.json({ hash: "ab".repeat(32), height: 123, slot: 456 });
  });
  try {
    const block = await demeterProvider(secret, { sleep: async () => undefined }).fetchLatestBlock!();
    assert.deepEqual(block, { hash: "ab".repeat(32), height: 123, slot: 456 });
    assert.deepEqual(urls, [`${DEMETER_PREPROD_URL}genesis`, `${DEMETER_PREPROD_URL}blocks/latest`]);
    assert.ok(urls.every(url => !url.includes(secret)));
  } finally { restore(); }
});

test("Demeter normalizes an explicit base URL and rejects unsafe endpoints or credentials", async () => {
  const urls: string[] = [];
  const restore = withFetch(async url => {
    urls.push(String(url));
    if (String(url).endsWith("/genesis")) return Response.json({ network_magic: 1 });
    return Response.json({ hash: "ab".repeat(32), height: 1, slot: 2 });
  });
  try {
    const provider = providerFromEnvironment({
      CARDANO_NETWORK: "preprod", CARDANO_PROVIDER: "demeter", DEMETER_API_KEY: "safe_key-1",
      DEMETER_BASE_URL: "https://cardano-preprod.blockfrost-m1.demeter.run/api/v0/api/v0///",
    });
    await provider.fetchLatestBlock!();
    assert.deepEqual(urls, [
      "https://cardano-preprod.blockfrost-m1.demeter.run/api/v0/genesis",
      "https://cardano-preprod.blockfrost-m1.demeter.run/api/v0/blocks/latest",
    ]);
  } finally { restore(); }
  for (const environment of [
    { CARDANO_NETWORK: "preprod", CARDANO_PROVIDER: "demeter", DEMETER_API_KEY: "safe", DEMETER_BASE_URL: "http://cardano-preprod.blockfrost-m1.demeter.run/api/v0" },
    { CARDANO_NETWORK: "preprod", CARDANO_PROVIDER: "demeter", DEMETER_API_KEY: "safe key", DEMETER_BASE_URL: "https://cardano-preprod.blockfrost-m1.demeter.run/api/v0" },
    { CARDANO_NETWORK: "preprod", CARDANO_PROVIDER: "demeter", DEMETER_API_KEY: "safe", DEMETER_BASE_URL: "https://evil.example/api/v0" },
  ]) {
    assert.throws(() => providerFromEnvironment(environment), { code: "provider-unavailable" });
  }
});

test("Demeter verifies the key-selected network from genesis evidence", async () => {
  let calls = 0;
  const restore = withFetch(async () => { calls++; return Response.json({ network_magic: 2 }); });
  try {
    await assert.rejects(demeterProvider("preview-key", { sleep: async () => undefined }).fetchLatestBlock!(), error => {
      assert.ok(error instanceof Error);
      assert.doesNotMatch(error.message, /preview-key/);
      return "code" in error && error.code === "provider-unavailable";
    });
    assert.equal(calls, 1);
  } finally { restore(); }
});

test("Demeter handles empty authentication and rate-limit responses without leaking keys", async () => {
  for (const status of [401, 429]) {
    const secret = `demeter-secret-${status}`;
    let calls = 0;
    const restore = withFetch(async () => { calls++; return new Response(null, { status }); });
    try {
      await assert.rejects(demeterProvider(secret, { sleep: async () => undefined }).fetchLatestBlock!(), error => {
        assert.ok(error instanceof Error);
        assert.doesNotMatch(error.message, new RegExp(secret));
        return "code" in error && error.code === "provider-unavailable";
      });
      assert.equal(calls, status === 401 ? 1 : 3);
    } finally { restore(); }
  }
});

test("Demeter evaluates raw CBOR at the documented endpoint and paces its weighted evaluator", async () => {
  const delays: number[] = [];
  const paths: string[] = [];
  const restore = withFetch(async (url, options) => {
    const path = new URL(String(url)).pathname;
    paths.push(path);
    if (path.endsWith("/genesis")) return Response.json({ network_magic: 1 });
    if (path.endsWith("/utils/txs/evaluate")) {
      assert.equal(options?.method, "POST");
      assert.equal((options?.headers as Record<string, string>)["Content-Type"], "application/cbor");
      assert.equal((options?.headers as Record<string, string>).project_id, "opaque-key");
      assert.equal(String(options?.body), "820001");
      return Response.json({ EvaluationResult: {
        "spend:0": { memory: 123, steps: 456 }, "mint:1": { memory: 7, steps: 8 },
      } });
    }
    return Response.json({ hash: "ab".repeat(32), height: 1, slot: 2 });
  });
  try {
    const provider = demeterProvider("opaque-key", { sleep: async delay => { delays.push(delay); } });
    assert.deepEqual(await provider.evaluate("820001", []), [
      { tag: "SPEND", index: 0, budget: { mem: 123, steps: 456 } },
      { tag: "MINT", index: 1, budget: { mem: 7, steps: 8 } },
    ]);
    await provider.fetchLatestBlock!();
    assert.deepEqual(paths, ["/api/v0/genesis", "/api/v0/utils/txs/evaluate", "/api/v0/blocks/latest"]);
    assert.ok(delays.some(delay => delay >= 2_000), `expected weighted pacing, received ${delays.join(",")}`);
  } finally { restore(); }
});

test("Demeter evaluation classifies failures, malformed responses and HTTP diagnostics safely", async () => {
  const cases = [
    { body: { EvaluationFailure: { ScriptFailures: {} } }, status: 200, code: "script-rejected" },
    { body: { EvaluationFailure: { UnknownInputs: [] } }, status: 200, code: "not-found" },
    { body: { message: "ValidationTagMismatch script failure" }, status: 400, code: "provider-unavailable" },
    { body: { message: "BadInputsUTxO" }, status: 400, code: "not-found" },
    { body: { message: "unauthorized secret-eval-key 820001" }, status: 401, code: "provider-unavailable" },
    { body: { message: "missing" }, status: 404, code: "provider-unavailable" },
    { body: { message: "limited" }, status: 429, code: "provider-unavailable" },
    { body: { message: "down" }, status: 500, code: "provider-unavailable" },
  ] as const;
  for (const item of cases) {
    const restore = withFetch(async (url, options) => {
      if (String(url).endsWith("/genesis")) return Response.json({ network_magic: 1 });
      assert.equal(String(options?.body), "820001");
      return Response.json(item.body, { status: item.status, headers: { "retry-after": "3" } });
    });
    try {
      await assert.rejects(demeterProvider("secret-eval-key", { sleep: async () => undefined }).evaluate("820001", []), error => {
        assert.ok(error instanceof RegistryError);
        assert.equal(error.code, item.code);
        assert.doesNotMatch(error.message, /secret-eval-key|820001/);
        assert.doesNotMatch(error.detail ?? "", /secret-eval-key|820001/);
        if (item.code === "provider-unavailable") {
          assert.match(error.message, /Demeter POST \/utils\/txs\/evaluate failed/);
          assert.match(error.message, /category=|attempts=1/);
        }
        return true;
      });
    } finally { restore(); }
  }

  const malformedRestore = withFetch(async (url) => {
    if (String(url).endsWith("/genesis")) return Response.json({ network_magic: 1 });
    return new Response("not-json", { status: 200 });
  });
  try {
    await assert.rejects(demeterProvider("opaque-key", { sleep: async () => undefined }).evaluate("820001", []), { code: "provider-unavailable" });
  } finally { malformedRestore(); }

  const invalidRestore = withFetch(async () => Response.json({ EvaluationResult: {} }));
  try {
    await assert.rejects(demeterProvider("opaque-key", { sleep: async () => undefined }).evaluate("not-cbor", []), { code: "provider-unavailable" });
  } finally { invalidRestore(); }
});

test("Demeter submits raw CBOR once and maps an empty access rejection", async () => {
  const txId = "ab".repeat(32);
  for (const rejection of [false, true]) {
    let submissions = 0;
    const restore = withFetch(async (url, options) => {
      if (String(url).endsWith("/genesis")) return Response.json({ network_magic: 1 });
      submissions++;
      assert.equal(String(url), `${DEMETER_PREPROD_URL}tx/submit`);
      assert.equal((options?.headers as Record<string, string>).project_id, "opaque-key");
      assert.equal(Buffer.from(options?.body as Buffer).toString("hex"), "820001");
      return rejection ? new Response(null, { status: 401 }) : Response.json(txId);
    });
    try {
      const submission = demeterProvider("opaque-key", { sleep: async () => undefined }).submitTx!("820001", txId);
      if (rejection) await assert.rejects(submission, { code: "provider-unavailable" });
      else assert.equal(await submission, txId);
      assert.equal(submissions, 1);
    } finally { restore(); }
  }
});

test("Demeter deduplicates validated datum evidence but keeps mutable queries fresh", async () => {
  let time = 0, datums = 0, metadata = 0;
  const hash = "923918e403bf43c34b4ef6b48eb2ee04babed17320d8d1b9ff9ad086e86f44ec";
  const restore = withFetch(async url => {
    const path = String(url);
    if (path.endsWith("genesis")) return Response.json({ network_magic: 1 });
    if (path.endsWith("/redeemers")) { metadata++; return Response.json([{ tx_index: 0, purpose: "spend", script_hash: "11".repeat(28), redeemer_data_hash: hash }]); }
    datums++; return Response.json({ cbor: "d87980" });
  });
  try {
    const provider = demeterProvider("opaque-key", { now: () => time, sleep: async ms => { time += ms; } });
    await Promise.all([1, 2, 3].map(() => provider.fetchTransactionRedeemers!("ab".repeat(32))));
    assert.equal(metadata, 3); assert.equal(datums, 1);
    await provider.fetchTransactionRedeemers!("ab".repeat(32));
    assert.equal(metadata, 4); assert.equal(datums, 1);
  } finally { restore(); }
});

test("Demeter empty 429 imposes a shared minute cooldown and bounded exhaustion", async () => {
  let time = 0, calls = 0;
  const times: number[] = [];
  const restore = withFetch(async url => {
    if (String(url).endsWith("genesis")) return Response.json({ network_magic: 1 });
    calls++; times.push(time); return new Response("", { status: 429 });
  });
  try {
    const provider = demeterProvider("opaque-key", { now: () => time, random: () => 0,
      sleep: async ms => { time += ms; }, readTimeoutMs: 300000 });
    await assert.rejects(provider.fetchLatestBlock!(), /rate.limit|quota/i);
    assert.equal(calls, 3);
    assert.ok(times[1] - times[0] >= 60000);
    assert.ok(times[2] - times[1] >= 120000);
  } finally { restore(); }
});

test("datum hash mismatch is rejected and never cached", async () => {
  let time = 0, calls = 0;
  const restore = withFetch(async url => {
    if (String(url).endsWith("genesis")) return Response.json({ network_magic: 1 });
    if (String(url).endsWith("redeemers")) return Response.json([{ tx_index: 0, purpose: "spend", script_hash: "11".repeat(28), redeemer_data_hash: "ab".repeat(32) }]);
    calls++; return Response.json({ cbor: "d87980" });
  });
  try {
    const provider = demeterProvider("opaque-key", { now: () => time, sleep: async ms => { time += ms; } });
    await assert.rejects(provider.fetchTransactionRedeemers!("cd".repeat(32)), /hash mismatch/);
    await assert.rejects(provider.fetchTransactionRedeemers!("cd".repeat(32)), /hash mismatch/);
    assert.equal(calls, 2);
  } finally { restore(); }
});
