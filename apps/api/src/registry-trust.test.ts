// Anyone can mint a Cardano registry entry for any invoice key (the mint policy does not enforce uniqueness).
// The API must treat only entries that name the platform's own supplier and buyer keys as a platform invoice's.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { RegistryError, invoiceKey, signAndSubmit } from "@invoice-veil/shared";
import type { CardanoRegistry, RegistryEvent } from "@invoice-veil/shared";
import { fakeSigner } from "@invoice-veil/shared/fakes";
import { platformParties } from "./chain.js";
import { demoOrganizations } from "./demo-organizations.js";
import { ChainIndexer } from "./indexer.js";
import { skipWithoutDatabase } from "./testing/database.js";
import { startHarness } from "./testing/harness.js";
import type { Harness } from "./testing/harness.js";

const lkr = (minorUnits: number) => ({ minorUnits, currency: "LKR" as const });
const outsider = "dd".repeat(28);

describe("trust in registry entries", { skip: skipWithoutDatabase }, () => {
  let h: Harness;

  before(async () => {
    h = await startHarness();
  });

  after(async () => {
    await h?.close();
  });

  it("refuses to link an invoice to an entry an outsider registered first for its key", async () => {
    h.extraction.invoiceNumber = "INV-2026-SQUAT";
    try {
      // The outsider computes the key from the buyer's id and a guessed number, and registers it with its own keys.
      const key = await invoiceKey(demoOrganizations.buyer.id, "INV-2026-SQUAT");
      const registry = h.services.chain.registry;
      await signAndSubmit(registry, await registry.register({
        invoiceKey: key, commitment: "33".repeat(32), supplier: outsider, buyer: outsider,
      }), [fakeSigner(outsider)]);

      const id = await h.sample();
      await h.must("supplier", id, {
        type: "submit-for-review", fields: { invoiceNumber: "INV-2026-SQUAT", amount: lkr(15_000_000), termDays: 45 },
      });
      const approval = await h.act("buyer", id, { type: "approve", amount: lkr(12_000_000), acceptedTerms: true });
      assert.equal(approval.status, 409);
      assert.deepEqual(await approval.json(), {
        error: "Another party has registered this invoice number on Cardano. Check the invoice number with the buyer.",
        code: "wrong-status",
      });

      await h.services.indexer.sync();
      const stored = await h.services.prisma.invoice.findUniqueOrThrow({ where: { reference: id } });
      assert.equal(stored.status, "AWAITING_BUYER_REVIEW");
      assert.equal(stored.registryState, null, "the outsider's entry state is not copied");
      assert.equal(stored.cardanoUtxoRef, null);
      assert.equal(await h.services.prisma.chainEvent.count({ where: { invoiceId: stored.id } }), 0);
    } finally {
      h.extraction.invoiceNumber = "INV-2026-0042";
    }
  });

  it("does not let an outsider's events for a platform invoice's key change it", async () => {
    // A platform invoice, approved and registered with the platform's keys.
    const id = await h.sample();
    const fields = { invoiceNumber: "INV-2026-0042", amount: lkr(15_000_000), termDays: 45 };
    await h.must("supplier", id, { type: "submit-for-review", fields });
    await h.must("buyer", id, { type: "approve", amount: lkr(12_000_000), acceptedTerms: true });
    const before = await h.services.prisma.invoice.findUniqueOrThrow({ where: { reference: id } });
    assert.equal(before.registryState, "Available");

    // The outsider's duplicate entry for the same key is pledged and closed with the outsider's keys.
    const foreign = (kind: RegistryEvent["kind"], state: RegistryEvent["entry"]["state"], slot: number): RegistryEvent => ({
      kind, invoiceKey: before.invoiceKey as string, txId: `${kind.slice(0, 2)}`.padEnd(64, "e"), slot,
      blockTime: new Date().toISOString(),
      entry: {
        invoiceKey: before.invoiceKey as string, commitment: "33".repeat(32), supplier: outsider, buyer: outsider,
        lender: outsider, state, version: 0, utxoRef: `${"f".repeat(64)}#0`,
      },
    });
    const events = [foreign("pledged", "Pledged", 9_000_000), foreign("closed", "Closed", 9_000_001)];
    const outsiderRegistry = { listEvents: async () => events } as unknown as CardanoRegistry;

    // Without the platform's parties the indexer would copy these onto the invoice; with them it skips them.
    const indexer = new ChainIndexer(h.services.prisma, outsiderRegistry, -1, platformParties(h.services.chain));
    await indexer.sync();
    const after = await h.services.prisma.invoice.findUniqueOrThrow({ where: { reference: id } });
    assert.equal(after.registryState, "Available");
    assert.equal(after.cardanoUtxoRef, before.cardanoUtxoRef);
    assert.equal(await h.services.prisma.chainEvent.count({ where: { txId: { in: events.map((event) => event.txId) } } }), 0);
    assert.equal(indexer.lastSlot, 9_000_001, "skipped events still move the cursor");
    assert.equal((await h.detail("supplier", id)).status, "Available");
  });

  it("returns a rolled-back pledge to pending and restores the last confirmed registry state", async () => {
    const id = await h.sample();
    await h.must("supplier", id, { type: "submit-for-review", fields: { invoiceNumber: "INV-2026-0042", amount: lkr(15_000_000), termDays: 45 } });
    await h.must("buyer", id, { type: "approve", amount: lkr(12_000_000), acceptedTerms: true });
    const stored = await h.services.prisma.invoice.findUniqueOrThrow({ where: { reference: id } });
    const parties = platformParties(h.services.chain);
    const event = (kind: RegistryEvent["kind"], state: RegistryEvent["entry"]["state"], slot: number, tx: string): RegistryEvent => ({
      kind, invoiceKey: stored.invoiceKey as string, txId: tx.repeat(64), slot, blockTime: new Date().toISOString(),
      entry: {
        invoiceKey: stored.invoiceKey as string, commitment: stored.commitment as string, ...parties,
        lender: state === "Pledged" ? h.services.chain.keyHashes["lender-a"] : null, state, version: 0, utxoRef: `${tx.repeat(64)}#0`,
      },
    });
    const registered = event("registered", "Available", 50_000, "a");
    const pledged = event("pledged", "Pledged", 50_010, "b");
    let scans = 0;
    const chain = { listEvents: async () => (++scans === 1 ? [registered, pledged] : [registered]) } as unknown as CardanoRegistry;
    const indexer = new ChainIndexer(h.services.prisma, chain, -1, parties, 100);

    await indexer.sync();
    const pledgeRow = () => h.services.prisma.chainEvent.findUniqueOrThrow({ where: { txId_kind: { txId: pledged.txId, kind: "pledged" } } });
    assert.notEqual((await pledgeRow()).blockTime, null);
    assert.equal((await h.services.prisma.invoice.findUniqueOrThrow({ where: { reference: id } })).registryState, "Pledged");

    // The next scan re-reads the last 100 slots and no longer finds the pledge: it was rolled back.
    await indexer.sync();
    const rolledBack = await pledgeRow();
    assert.equal(rolledBack.blockTime, null, "pending again, so the advance stays blocked");
    assert.equal(rolledBack.slot, null);
    const after = await h.services.prisma.invoice.findUniqueOrThrow({ where: { reference: id } });
    assert.equal(after.registryState, "Available");
    assert.equal(after.cardanoUtxoRef, registered.entry.utxoRef);
  });

  it("keeps the transaction id of an uncertain submission, and drops it after a definite refusal", async () => {
    const id = await h.sample();
    await h.must("supplier", id, { type: "submit-for-review", fields: { invoiceNumber: "INV-2026-0042", amount: lkr(15_000_000), termDays: 45 } });
    await h.must("buyer", id, { type: "approve", amount: lkr(12_000_000), acceptedTerms: true });
    await h.must("supplier", id, { type: "generate-proof" });
    await h.must("supplier", id, { type: "list" });
    await h.must("lender-a", id, { type: "quote", terms: { advanceBps: 7500, feeBps: 250, recourseBps: 5000 } });
    await h.must("supplier", id, { type: "select-offer", lender: "lender-a" });
    const record = await h.services.prisma.invoice.findUniqueOrThrow({ where: { reference: id } });
    const pendingPledges = () => h.services.prisma.chainEvent.findMany({
      where: { invoiceId: record.id, kind: "pledged", blockTime: null },
    });

    // The provider times out after accepting the transaction: the outcome is uncertain.
    const registry = h.services.chain.registry;
    const submit = registry.submit.bind(registry);
    registry.submit = async () => { throw new RegistryError("submit-failed", "Transaction submission outcome is uncertain."); };
    try {
      assert.equal((await h.act("lender-a", id, { type: "sign-pledge" })).status, 502);
    } finally {
      registry.submit = submit;
    }
    const kept = await pendingPledges();
    assert.equal(kept.length, 1, "the id is kept for the indexer to reconcile");
    assert.match(kept[0].txId, /^[0-9a-f]{64}$/);

    // A definite refusal (missing signature) leaves no pending event behind.
    await h.services.prisma.chainEvent.deleteMany({ where: { id: kept[0].id } });
    registry.submit = async () => { throw new RegistryError("missing-signature", "A required signature is missing."); };
    try {
      assert.equal((await h.act("lender-a", id, { type: "sign-pledge" })).status, 502);
    } finally {
      registry.submit = submit;
    }
    assert.equal((await pendingPledges()).length, 0);
  });
});
