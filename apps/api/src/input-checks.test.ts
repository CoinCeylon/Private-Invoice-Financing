// Low-severity audit fixes: lookalike invoice numbers, copied organization names, and the ledger snapshot's
// proven minimum.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { demoOrganizations } from "./demo-organizations.js";
import { skipWithoutDatabase } from "./testing/database.js";
import { startHarness } from "./testing/harness.js";
import type { Harness } from "./testing/harness.js";

const lkr = (minorUnits: number) => ({ minorUnits, currency: "LKR" as const });

describe("input checks", { skip: skipWithoutDatabase }, () => {
  let h: Harness;

  before(async () => {
    h = await startHarness();
  });

  after(async () => {
    await h?.close();
  });

  it("refuses invoice numbers with invisible or lookalike characters", async () => {
    const id = await h.sample();
    for (const invoiceNumber of ["INV-2026-0042​", "INV-2026-\u00042", "INV‑2026", "ІNV-2026-0042"]) {
      const response = await h.act("supplier", id, {
        type: "submit-for-review", fields: { invoiceNumber, amount: lkr(15_000_000), termDays: 45 },
      });
      assert.equal(response.status, 400, JSON.stringify(invoiceNumber));
      assert.equal((await response.json()).code, "invalid-input");
    }
    await h.must("supplier", id, {
      type: "submit-for-review", fields: { invoiceNumber: "INV/2026 0042#A_1.b", amount: lkr(15_000_000), termDays: 45 },
    });
  });

  it("refuses a new organization that copies an existing name in the same role", async () => {
    const register = (organization: string, role: string, email: string) => fetch(`${h.url}/auth/register`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Test person", email, organization, password: "fictional-password-123", role }),
    });
    const copy = await register(`  ${demoOrganizations.buyer.name.toUpperCase()} `, "BUYER", "copy@example.test");
    assert.equal(copy.status, 400);
    assert.match((await copy.json()).error, /already registered/);
    // The same name in another role, and a new buyer name, are fine.
    assert.equal((await register(demoOrganizations.buyer.name, "SUPPLIER", "supplier-same-name@example.test")).status, 202);
    assert.equal((await register("A different buyer fixture", "BUYER", "new-buyer@example.test")).status, 202, "every new account waits for approval");
    const duplicateEmail = await register("Another buyer fixture", "BUYER", "new-buyer@example.test");
    assert.equal(duplicateEmail.status, 400);
    assert.match((await duplicateEmail.json()).error, /email already exists/);
  });

  it("shows a ledger snapshot only for an invoice whose minimum is proven", async () => {
    const id = await h.sample();
    await h.must("supplier", id, { type: "submit-for-review", fields: { invoiceNumber: "INV-2026-0099", amount: lkr(15_000_000), termDays: 45 } });
    await h.must("buyer", id, { type: "approve", amount: lkr(12_000_000), acceptedTerms: true });
    // Registered on Cardano, but no Midnight proof yet: no proven minimum to state.
    assert.equal((await h.get("supplier", "/ledger-snapshot")).status, 404);
    await h.must("supplier", id, { type: "generate-proof" });
    const snapshot = await (await h.get("supplier", "/ledger-snapshot")).json();
    assert.equal(snapshot.reference, id);
    assert.deepEqual(snapshot.provenMinimum, lkr(10_000_000));
  });
});
