// Chain event indexer: copies Cardano registry events (CardanoRegistry.listEvents) into chain_events and keeps
// each invoice's registry state current. Events are upserted on (tx_id, kind), so replaying any range of events
// adds no duplicates. A transaction the API submitted is stored at once as pending (no block time); the indexer
// confirms it when the event appears. A confirmed close finishes `send-balance` (Balance sent -> Closed).
import type { CardanoRegistry, RegistryEvent } from "@invoice-veil/shared";
import type { Prisma, PrismaClient } from "./generated/prisma/client.js";
import { transition } from "./invoice-store.js";

export class ChainIndexer {
  private readonly prisma: PrismaClient;
  private readonly registry: CardanoRegistry;
  private cursor: number;
  private queue: Promise<void> = Promise.resolve();

  /** `afterSlot`: the last slot already indexed (-1 for everything). */
  constructor(prisma: PrismaClient, registry: CardanoRegistry, afterSlot = -1) {
    this.prisma = prisma;
    this.registry = registry;
    this.cursor = afterSlot;
  }

  /** Highest Cardano slot stored, so a restarted API continues where it stopped. */
  static async lastIndexedSlot(prisma: PrismaClient): Promise<number> {
    const { _max: max } = await prisma.chainEvent.aggregate({ where: { network: "CARDANO" }, _max: { slot: true } });
    return max.slot === null ? -1 : Number(max.slot);
  }

  get lastSlot(): number {
    return this.cursor;
  }

  /** Reads and stores every new event. Calls run one after another, so concurrent callers never race. */
  sync(): Promise<void> {
    const run = this.queue.then(() => this.runOnce());
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Stores events from `afterSlot` again. Used by tests and after a restore; duplicates are ignored. */
  replayFrom(afterSlot: number): Promise<void> {
    this.cursor = afterSlot;
    return this.sync();
  }

  private async runOnce(): Promise<void> {
    const events = await this.registry.listEvents(this.cursor);
    for (const event of events) {
      await this.store(event);
      this.cursor = Math.max(this.cursor, event.slot);
    }
  }

  private async store(event: RegistryEvent): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const where = { txId_kind: { txId: event.txId, kind: event.kind } };
      const known = await tx.chainEvent.findUnique({ where, select: { invoiceId: true } });
      const invoiceId = known?.invoiceId ?? (await this.owner(tx, event));
      const confirmed = {
        invoiceKey: event.invoiceKey,
        slot: BigInt(event.slot),
        blockTime: new Date(event.blockTime),
        entry: event.entry as unknown as Prisma.InputJsonValue,
        invoiceId,
      };
      await tx.chainEvent.upsert({
        where,
        create: { network: "CARDANO", kind: event.kind, txId: event.txId, ...confirmed },
        update: confirmed,
      });

      // Every record of this invoice (a re-upload shares the entry) shows the entry's current state.
      await tx.invoice.updateMany({
        where: { invoiceKey: event.invoiceKey },
        data: { registryState: event.entry.state, cardanoUtxoRef: event.entry.utxoRef },
      });
      if (event.kind === "closed") {
        const closing = await tx.invoice.findMany({
          where: { invoiceKey: event.invoiceKey, status: "BALANCE_SENT" },
          select: { id: true },
        });
        for (const { id } of closing) await transition(tx, id, "BALANCE_SENT", "CLOSED");
      }
    });
  }

  /** For an event the API did not submit itself: the record whose commitment the entry holds, else the oldest. */
  private async owner(tx: Prisma.TransactionClient, event: RegistryEvent): Promise<string | null> {
    const candidates = await tx.invoice.findMany({
      where: { invoiceKey: event.invoiceKey },
      orderBy: { createdAt: "asc" },
      select: { id: true, commitment: true },
    });
    return (candidates.find(({ commitment }) => commitment === event.entry.commitment) ?? candidates[0])?.id ?? null;
  }
}
