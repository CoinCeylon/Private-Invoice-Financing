import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PrismaClient } from "./generated/prisma/client.js";
import { managementSummary } from "./auth.js";
import type { AccountWithOrganization } from "./auth.js";

const actor = (role: string) => ({ role }) as AccountWithOrganization;

const prisma = {
  userAccount: { groupBy: async () => [
    { role: "ADMIN", status: "ACTIVE", _count: { _all: 1 } },
    { role: "SUPPLIER", status: "PENDING", _count: { _all: 2 } },
  ] },
  organization: { groupBy: async () => [{ role: "SUPPLIER", _count: { _all: 2 } }] },
  invoice: {
    groupBy: async () => [{ status: "LISTED", currency: "LKR", _count: { _all: 1 }, _sum: { amountMinor: 120000n } }],
    findMany: async () => [{
      id: "invoice-1", reference: "INV-1", status: "LISTED", currency: "LKR", amountMinor: 120000n,
      createdAt: new Date("2026-12-11T00:00:00Z"), supplier: { name: "Supplier" }, buyer: { name: "Buyer" },
    }],
  },
  payment: { groupBy: async () => [] },
  offer: { count: async () => 3 },
  document: { count: async () => 1 },
} as unknown as PrismaClient;

describe("management summary", () => {
  it("returns application totals to both managers and super admins", async () => {
    for (const role of ["MANAGER", "ADMIN"]) {
      const summary = await managementSummary(prisma, actor(role));
      assert.equal(summary.accounts.total, 3);
      assert.equal(summary.accounts.pending, 2);
      assert.equal(summary.organizations.total, 2);
      assert.equal(summary.invoices.total, 1);
      assert.equal(summary.invoices.groups[0]?.amountMinor, "120000");
      assert.equal(summary.offers, 3);
      assert.equal(summary.recentInvoices[0]?.amountMinor, "120000");
    }
  });

  it("refuses organization roles before querying the database", async () => {
    for (const role of ["SUPPLIER", "BUYER", "LENDER"]) {
      await assert.rejects(managementSummary(prisma, actor(role)), { status: 403 });
    }
  });
});
