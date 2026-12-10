import assert from "node:assert/strict";
import { test } from "node:test";
import { ogmiosEvaluator, OgmiosValidationError, parseValidationFailure } from "./evaluator.js";

// Captured response shape; all message text below is synthetic.
const failure = () => ({ code: 3010, data: [{ validator: { purpose: "spend", index: 2 },
  error: { code: 3012, data: { validationError: "synthetic secretFixture failure", traces: [] } } }] });
for (const status of [200, 400]) test(`correlated HTTP ${status} preserves numeric validation evidence`, async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (_url, options) => {
    calls++;
    const request = JSON.parse(String(options?.body));
    return Response.json({ jsonrpc: "2.0", id: request.id, method: request.method, error: failure() }, { status });
  };
  try {
    await assert.rejects(ogmiosEvaluator("https://cardano-preprod-v7.ogmios-m1.dmtr.host", "secretFixture")
      .evaluate("00", []), error => {
      assert.ok(error instanceof OgmiosValidationError);
      assert.equal(error.evidence.rpcCode, 3010);
      assert.equal(error.evidence.failures[0].code, 3012);
      assert.equal(error.evidence.failures[0].index, 2);
      assert.deepEqual(error.evidence.failures[0].traces, []);
      assert.ok(!JSON.stringify(error.evidence).includes("secretFixture"));
      return true;
    });
    assert.equal(calls, 1);
  } finally { globalThis.fetch = original; }
});
test("missing or non-validation nested failures are not validation evidence", () => {
  for (const value of [{ code: 3010 }, { code: 3010, data: [] },
    { code: 3010, data: [{ validator: { purpose: "spend", index: -1 }, error: { code: 3012 } }] },
    { code: 3010, data: [{ validator: { purpose: "spend", index: 0 }, error: { code: 3011 } }] }]) {
    assert.equal(parseValidationFailure(value, 400), null);
  }
});
