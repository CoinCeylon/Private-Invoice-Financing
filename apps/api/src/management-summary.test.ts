import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PrismaClient } from "./generated/prisma/client.js";
import { approvePendingAccounts, managementSummary, setAccountStatus } from "./auth.js";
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

describe("approvals", () => {
  const approvalPrisma = (target: { role: string; status: string }) => {
    const calls: unknown[] = [];
    const client = {
      userAccount: {
        findUnique: async () => ({ id: "t", ...target }),
        update: async (args: unknown) => { calls.push(args); return { id: "t", email: "a@b.c", displayName: "A", role: target.role, status: "ACTIVE", organization: null }; },
        updateMany: async (args: unknown) => { calls.push(args); return { count: 3 }; },
      },
      authSession: { deleteMany: async () => ({ count: 0 }) },
    } as unknown as PrismaClient;
    return { client, calls };
  };

  it("lets a manager approve a pending buyer or lender, not only suppliers", async () => {
    for (const role of ["BUYER", "LENDER", "SUPPLIER"]) {
      const { client, calls } = approvalPrisma({ role, status: "PENDING" });
      await setAccountStatus(client, actor("MANAGER"), "t", "ACTIVE");
      assert.equal(calls.length, 1);
    }
  });

  it("refuses to move a pending account to any other state", async () => {
    const { client } = approvalPrisma({ role: "LENDER", status: "PENDING" });
    await assert.rejects(setAccountStatus(client, actor("MANAGER"), "t", "PENDING"), { status: 400 });
  });

  it("approves every waiting organization account at once, for managers and admins only", async () => {
    for (const role of ["MANAGER", "ADMIN"]) {
      const { client, calls } = approvalPrisma({ role: "SUPPLIER", status: "PENDING" });
      assert.deepEqual(await approvePendingAccounts(client, actor(role)), { approved: 3 });
      assert.deepEqual((calls[0] as { where: unknown }).where, { status: "PENDING", role: { in: ["SUPPLIER", "BUYER", "LENDER"] } });
    }
    const { client } = approvalPrisma({ role: "SUPPLIER", status: "PENDING" });
    await assert.rejects(approvePendingAccounts(client, actor("LENDER")), { status: 403 });
  });
});
