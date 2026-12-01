import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { offerFigures, validQuote } from "./offers.js";

describe("offers", () => {
  it("works out the README example: LKR 120,000 at 75% advance and 2.5% fee", () => {
    assert.deepEqual(offerFigures(12_000_000n, { advanceBps: 7500, feeBps: 250, recourseBps: 5000 }), {
      advance: 9_000_000n, fee: 300_000n, balance: 2_700_000n,
    });
  });

  it("rounds half up like the web app and never advances more than the amount after the fee", () => {
    assert.deepEqual(offerFigures(3n, { advanceBps: 5000, feeBps: 5000, recourseBps: 0 }), { advance: 1n, fee: 2n, balance: 0n });
  });

  it("accepts whole basis points with advance and fee together at most 100%", () => {
    assert.equal(validQuote({ advanceBps: 7500, feeBps: 250, recourseBps: 5000 }), true);
    assert.equal(validQuote({ advanceBps: 0, feeBps: 250, recourseBps: 5000 }), false);
    assert.equal(validQuote({ advanceBps: 9000, feeBps: 1001, recourseBps: 5000 }), false);
    assert.equal(validQuote({ advanceBps: 7500.5, feeBps: 250, recourseBps: 5000 }), false);
  });
});
