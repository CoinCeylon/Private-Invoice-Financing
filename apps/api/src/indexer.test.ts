// The chain event indexer against FakeRegistry.listEvents: replaying never adds duplicates.
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { randomHex32, signAndSubmit } from "@invoice-veil/shared";
import type { UnsignedTx } from "@invoice-veil/shared";
import { createFakeChain } from "./chain.js";
import type { ChainServices } from "./chain.js";
import type { Role } from "./contract.js";
import { demoOrganizations } from "./demo-organizations.js";
import type { PrismaClient } from "./generated/prisma/client.js";
import { ChainIndexer } from "./indexer.js";
import { createTestDatabase, seedBasics, skipWithoutDatabase } from "./testing/database.js";
import type { TestDatabase } from "./testing/database.js";

describe("chain event indexer", { skip: skipWithoutDatabase }, () => {
  let database: TestDatabase;
  let prisma: PrismaClient;
  let chain: ChainServices;
  let count = 0;

  async function invoice(status = "AVAILABLE", key = randomHex32(), commitment = randomHex32()) {
    count += 1;
    return prisma.invoice.create({
      data: {
        reference: `INV-2026-${String(count).padStart(4, "0")}`, invoiceNumber: `GP-${count}`, currency: "LKR",
        amountMinor: 12_000_000n, termDays: 45, status, supplierId: demoOrganizations.supplier.id,
        buyerId: demoOrganizations.buyer.id, invoiceKey: key, commitment,
      },
    });
  }

  const run = async (build: () => Promise<UnsignedTx>, roles: Role[]) =>
    signAndSubmit(chain.registry, await build(), roles.map((role) => chain.signer(role)));

  async function registerPledgeClose(key: string, commitment: string) {
    const registered = await run(() => chain.registry.register({
      invoiceKey: key, commitment, supplier: chain.keyHashes.supplier, buyer: chain.keyHashes.buyer,
    }), ["buyer"]);
    const pledged = await run(() => chain.registry.pledge(key, chain.keyHashes["lender-a"]), ["supplier", "lender-a"]);
    const closed = await run(() => chain.registry.close(key), ["lender-a"]);
    return { registered, pledged, closed };
  }

  before(async () => {
    database = await createTestDatabase();
    prisma = database.prisma;
    await seedBasics(prisma);
  });

  beforeEach(() => {
    chain = createFakeChain();
  });

  after(async () => {
    await database?.drop();
  });

  it("stores every registry event once, however often the events are replayed", async () => {
    const stored = await invoice();
    await registerPledgeClose(stored.invoiceKey as string, stored.commitment as string);
    const indexer = new ChainIndexer(prisma, chain.registry);

    await indexer.sync();
    const rows = await prisma.chainEvent.findMany({ where: { invoiceKey: stored.invoiceKey }, orderBy: { slot: "asc" } });
    assert.deepEqual(rows.map(({ kind }) => kind), ["registered", "pledged", "closed"]);
    assert.ok(rows.every((row) => row.invoiceId === stored.id && row.blockTime !== null && row.slot !== null));
    assert.equal(indexer.lastSlot, Number(rows.at(-1)?.slot));

    await indexer.sync();
    await indexer.replayFrom(-1);
    await new ChainIndexer(prisma, chain.registry).sync();
    await Promise.all([indexer.replayFrom(-1), indexer.sync(), indexer.sync()]);
    assert.equal(await prisma.chainEvent.count({ where: { invoiceKey: stored.invoiceKey } }), 3);

    const after = await prisma.invoice.findUniqueOrThrow({ where: { id: stored.id } });
    assert.equal(after.registryState, "Closed");
    assert.ok(after.cardanoUtxoRef?.startsWith(rows[2].txId));
  });

  it("confirms a transaction the API recorded as pending, keeping its invoice link", async () => {
    const stored = await invoice();
    const key = stored.invoiceKey as string;
    const receipt = await run(() => chain.registry.register({
      invoiceKey: key, commitment: stored.commitment as string, supplier: chain.keyHashes.supplier, buyer: chain.keyHashes.buyer,
    }), ["buyer"]);
    await prisma.chainEvent.create({ data: { invoiceId: stored.id, network: "CARDANO", kind: "registered", txId: receipt.txId, invoiceKey: key } });

    await new ChainIndexer(prisma, chain.registry).sync();
    const row = await prisma.chainEvent.findUniqueOrThrow({ where: { txId_kind: { txId: receipt.txId, kind: "registered" } } });
    assert.equal(row.invoiceId, stored.id);
    assert.notEqual(row.blockTime, null);
    assert.deepEqual((row.entry as { state: string }).state, "Available");
  });

  it("finishes send-balance: a confirmed close moves Balance sent to Closed", async () => {
    const stored = await invoice("BALANCE_SENT");
    await registerPledgeClose(stored.invoiceKey as string, stored.commitment as string);
    await new ChainIndexer(prisma, chain.registry).sync();

    assert.equal((await prisma.invoice.findUniqueOrThrow({ where: { id: stored.id } })).status, "CLOSED");
    const history = await prisma.invoiceStatusChange.findMany({ where: { invoiceId: stored.id } });
    assert.deepEqual(history.map(({ status }) => status), ["CLOSED"]);

    await new ChainIndexer(prisma, chain.registry).sync();
    assert.equal(await prisma.invoiceStatusChange.count({ where: { invoiceId: stored.id } }), 1, "replay adds no history");
  });

  it("links an event it did not submit to the record holding the entry's commitment", async () => {
    const key = randomHex32();
    const commitment = randomHex32();
    const reupload = await invoice("AVAILABLE", key, randomHex32());
    const origin = await invoice("AVAILABLE", key, commitment);
    await run(() => chain.registry.register({
      invoiceKey: key, commitment, supplier: chain.keyHashes.supplier, buyer: chain.keyHashes.buyer,
    }), ["buyer"]);
    await new ChainIndexer(prisma, chain.registry).sync();

    const row = await prisma.chainEvent.findFirstOrThrow({ where: { invoiceKey: key } });
    assert.equal(row.invoiceId, origin.id);
    assert.notEqual(row.invoiceId, reupload.id);
    const states = await prisma.invoice.findMany({ where: { invoiceKey: key }, select: { registryState: true } });
    assert.deepEqual(states.map(({ registryState }) => registryState), ["Available", "Available"], "both records show the entry");
  });

  it("continues after a restart from the last stored slot", async () => {
    const stored = await invoice();
    await registerPledgeClose(stored.invoiceKey as string, stored.commitment as string);
    await new ChainIndexer(prisma, chain.registry).sync();
    const last = await ChainIndexer.lastIndexedSlot(prisma);
    assert.equal(last, (await chain.registry.listEvents()).at(-1)?.slot);
    const events = await chain.registry.listEvents(last);
    assert.deepEqual(events, [], "nothing left to read after the last stored slot");
  });
});
