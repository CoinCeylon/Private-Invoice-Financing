import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { RegistryError, thresholdFor } from "@invoice-veil/shared";
import { createFakeChain } from "./chain.js";
import { recoverInterruptedWork, restoreFakeChain } from "./startup.js";
import { skipWithoutDatabase } from "./testing/database.js";
import { startHarness } from "./testing/harness.js";
import type { Harness } from "./testing/harness.js";

const lkr = (minorUnits: number) => ({ minorUnits, currency: "LKR" as const });
const terms = { advanceBps: 7500, feeBps: 250, recourseBps: 5000 };

describe("API startup", { skip: skipWithoutDatabase }, () => {
  let h: Harness;

  async function pledged(lender: "lender-a" | "lender-b"): Promise<string> {
    const id = await h.sample();
    await h.must("supplier", id, { type: "submit-for-review", fields: { invoiceNumber: `GP-R-${id}`, amount: lkr(15_000_000), termDays: 45 } });
    await h.must("buyer", id, { type: "approve", amount: lkr(12_000_000), acceptedTerms: true });
    await h.must("supplier", id, { type: "generate-proof" });
    await h.must("supplier", id, { type: "list" });
    await h.must(lender, id, { type: "quote", terms });
    await h.must("supplier", id, { type: "select-offer", lender });
    await h.must(lender, id, { type: "sign-pledge" });
    return id;
  }

  before(async () => {
    h = await startHarness();
  });

  after(async () => {
    await h?.close();
  });

  it("rebuilds the fake chains from the database, so a restart keeps every entry and proof", async () => {
    const id = await pledged("lender-b");
    const { prisma } = h.services;
    // A transaction submitted just before the restart, never seen by the indexer.
    await prisma.chainEvent.create({ data: { network: "CARDANO", kind: "amended", txId: "f".repeat(64), invoiceKey: "e".repeat(64) } });

    const restarted = createFakeChain();
    const lastSlot = await restoreFakeChain(prisma, restarted);
    const stored = await prisma.invoice.findUniqueOrThrow({ where: { reference: id } });
    const key = stored.invoiceKey as string;
    const commitment = stored.commitment as string;

    const entry = await restarted.registry.getEntry(key);
    assert.equal(entry?.state, "Pledged");
    assert.equal(entry?.lender, restarted.keyHashes["lender-b"]);
    assert.equal(entry?.commitment, commitment);
    assert.equal((await restarted.prover.verify(commitment, thresholdFor("LKR").id)).verified, true);
    assert.equal(lastSlot, (await restarted.registry.listEvents()).at(-1)?.slot, "the indexer skips the replayed events");
    assert.equal(await prisma.chainEvent.count({ where: { blockTime: null } }), 0, "pending transactions are confirmed");

    // Still one pledge per invoice after the restart.
    await assert.rejects(() => restarted.registry.pledge(key, restarted.keyHashes["lender-a"]),
      (error: unknown) => error instanceof RegistryError && error.code === "script-rejected");
  });

  it("clears proof and slip work that a restart interrupted, so people can try again", async () => {
    const id = await h.sample();
    const { prisma } = h.services;
    const invoice = await prisma.invoice.update({ where: { reference: id }, data: { proofStage: "local", proofThresholdId: "MIN100K_LKR_V1" } });
    await prisma.payment.create({
      data: {
        invoiceId: invoice.id, kind: "BUYER_PAYMENT", fromId: invoice.buyerId, toId: invoice.supplierId,
        amountMinor: 1n, currency: "LKR", slipResult: "pending",
      },
    });

    await recoverInterruptedWork(prisma);
    const after = await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id }, include: { payments: true } });
    assert.equal(after.proofStage, null);
    assert.equal(after.proofThresholdId, null);
    assert.equal(after.payments[0].slipResult, "mismatch");
    assert.match(after.payments[0].slipReasons[0], /interrupted/);
  });
});
