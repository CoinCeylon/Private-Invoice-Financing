import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { MinimumValue } from "./minimum-value.js";
import { MinimumValueSimulator, type InvoiceFields } from "./minimum-value-simulator.js";

const LKR = 1n;
const USD = 2n;
const MIN100K_LKR_V1 = 1n;
const MIN1K_USD_V1 = 2n;

const sha256 = (text: string) => new Uint8Array(createHash("sha256").update(text).digest());
const days = (date: string) => BigInt(Date.parse(`${date}T00:00:00Z`) / 86_400_000);

// Fictional demo invoice: Gampaha Packaging -> Market Buyer, LKR 120,000.
function invoice(overrides: Partial<InvoiceFields> = {}): InvoiceFields {
  return {
    version: 1n,
    invoiceKey: sha256("market-buyer|INV-2026-0042"),
    amountMinor: 12_000_000n,
    currency: LKR,
    dueDateDays: days("2027-01-15"),
    documentHash: sha256("invoice file bytes"),
    salt: sha256("demo salt"),
    ...overrides,
  };
}

const commit = (fields: InvoiceFields) => MinimumValue.pureCircuits.commitmentOf(fields);
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

describe("minimum-value contract", () => {
  let sim: MinimumValueSimulator;

  beforeEach(async () => {
    sim = await MinimumValueSimulator.deploy();
  });

  it("starts with nothing proven", () => {
    expect(sim.ledger().proven.isEmpty()).toBe(true);
  });

  it("commitmentOf is 32 bytes and deterministic", () => {
    expect(commit(invoice())).toHaveLength(32);
    expect(hex(commit(invoice()))).toBe(hex(commit(invoice())));
  });

  it("proves LKR 120,000 against MIN100K_LKR_V1 and records it", async () => {
    const fields = invoice();
    const commitment = commit(fields);
    await sim.proveMinimum(commitment, MIN100K_LKR_V1, fields);
    expect(sim.ledger().proven.member(commitment)).toBe(true);
    expect(sim.ledger().proven.lookup(commitment)).toBe(MIN100K_LKR_V1);
  });

  it("accepts exactly LKR 100,000", async () => {
    const fields = invoice({ amountMinor: 10_000_000n });
    await sim.proveMinimum(commit(fields), MIN100K_LKR_V1, fields);
    expect(sim.ledger().proven.member(commit(fields))).toBe(true);
  });

  it("refuses LKR 80,000 with below-threshold", async () => {
    const fields = invoice({ amountMinor: 8_000_000n });
    await expect(sim.proveMinimum(commit(fields), MIN100K_LKR_V1, fields)).rejects.toThrow("below-threshold");
    expect(sim.ledger().proven.isEmpty()).toBe(true);
  });

  it("refuses LKR 99,999.99 with below-threshold", async () => {
    const fields = invoice({ amountMinor: 9_999_999n });
    await expect(sim.proveMinimum(commit(fields), MIN100K_LKR_V1, fields)).rejects.toThrow("below-threshold");
  });

  const alterations: [string, Partial<InvoiceFields>][] = [
    ["amount", { amountMinor: 15_000_000n }],
    ["currency", { currency: USD }],
    ["due date", { dueDateDays: days("2027-01-16") }],
    ["invoice key", { invoiceKey: sha256("market-buyer|INV-2026-0043") }],
    ["document hash", { documentHash: sha256("another file") }],
    ["salt", { salt: sha256("another salt") }],
    ["version", { version: 2n }],
  ];

  it.each(alterations)("refuses an altered %s with commitment-mismatch", async (_name, change) => {
    const commitment = commit(invoice());
    await expect(sim.proveMinimum(commitment, MIN100K_LKR_V1, invoice(change))).rejects.toThrow(
      "commitment-mismatch",
    );
    expect(sim.ledger().proven.isEmpty()).toBe(true);
  });

  it("refuses version 2 even when the commitment matches it", async () => {
    const fields = invoice({ version: 2n });
    await expect(sim.proveMinimum(commit(fields), MIN100K_LKR_V1, fields)).rejects.toThrow("commitment-mismatch");
  });

  it("refuses an LKR invoice against the USD threshold with wrong-currency", async () => {
    const fields = invoice();
    await expect(sim.proveMinimum(commit(fields), MIN1K_USD_V1, fields)).rejects.toThrow("wrong-currency");
  });

  it("proves USD 2,500 against MIN1K_USD_V1", async () => {
    const fields = invoice({ amountMinor: 250_000n, currency: USD });
    await sim.proveMinimum(commit(fields), MIN1K_USD_V1, fields);
    expect(sim.ledger().proven.lookup(commit(fields))).toBe(MIN1K_USD_V1);
  });

  it("refuses USD 500 with below-threshold", async () => {
    const fields = invoice({ amountMinor: 50_000n, currency: USD });
    await expect(sim.proveMinimum(commit(fields), MIN1K_USD_V1, fields)).rejects.toThrow("below-threshold");
  });

  it("refuses an unknown threshold code", async () => {
    const fields = invoice();
    await expect(sim.proveMinimum(commit(fields), 3n, fields)).rejects.toThrow("unknown-threshold");
  });

  it("keeps several proven invoices apart", async () => {
    const a = invoice();
    const b = invoice({ invoiceKey: sha256("market-buyer|INV-2026-0050"), amountMinor: 20_000_000n });
    await sim.proveMinimum(commit(a), MIN100K_LKR_V1, a);
    await sim.proveMinimum(commit(b), MIN100K_LKR_V1, b);
    expect(sim.ledger().proven.size()).toBe(2n);
  });
});
