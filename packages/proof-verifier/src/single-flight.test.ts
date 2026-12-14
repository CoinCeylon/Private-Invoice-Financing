import { describe, expect, it } from "vitest";
import { getOrStart } from "./single-flight.js";

describe("wallet initialization", () => {
  it("shares a single pending initialization across concurrent callers", async () => {
    const sessions = new Map<string, Promise<object>>();
    let starts = 0;
    const start = () => getOrStart(sessions, "wallet", async () => {
      starts++;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return { wallet: "one" };
    });
    const results = await Promise.all(Array.from({ length: 20 }, start));
    expect(starts).toBe(1);
    expect(results.every((result) => result === results[0])).toBe(true);
  });
});
