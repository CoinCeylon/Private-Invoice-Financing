import { describe, expect, it } from "vitest";
import { fundingReadiness } from "./wallet-readiness.js";

describe("wallet funding readiness", () => {
  it("requires sync, NIGHT and DUST independently", () => {
    expect(fundingReadiness(true, 0n, 0n)).toMatchObject({ nightFunded: false, dustFunded: false, walletReady: false });
    expect(fundingReadiness(true, 5_000_000_000n, 0n)).toMatchObject({ nightFunded: true, dustFunded: false, walletReady: false });
    expect(fundingReadiness(false, 5_000_000_000n, 1n).walletReady).toBe(false);
    expect(fundingReadiness(true, 5_000_000_000n, 1n).walletReady).toBe(true);
  });
});
