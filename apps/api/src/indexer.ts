// Chain event indexer: copies Cardano registry events (CardanoRegistry.listEvents) into chain_events and keeps
// each invoice's registry state current. Events are upserted on (tx_id, kind), so replaying any range of events
// adds no duplicates. A transaction the API submitted is stored at once as pending (no block time); the indexer
// confirms it when the event appears. A confirmed close finishes `send-balance` (Balance sent -> Closed).
import type { CardanoRegistry, KeyHash, RegistryEvent } from "@invoice-veil/shared";
import type { Prisma, PrismaClient } from "./generated/prisma/client.js";
import { transition } from "./invoice-store.js";

/** The supplier and buyer keys of the platform's own registry entries. */
export interface PlatformParties {
  supplier: KeyHash;
  buyer: KeyHash;
}

export class ChainIndexer {
  private readonly prisma: PrismaClient;
  private readonly registry: CardanoRegistry;
  private readonly parties: PlatformParties | undefined;
  private readonly rollbackSlots: number;
  private cursor: number;
  private queue: Promise<void> = Promise.resolve();

  /**
   * `afterSlot`: the last slot already indexed (-1 for everything). `parties`: when set, events of entries
   * naming other supplier or buyer keys are skipped. Anyone can mint an entry for a platform invoice's key, and
   * its events must not change that invoice's registry state, chain history or status.
   * `rollbackSlots`: how far back each run reads again. A stored event in that window that the chain no longer
   * returns was rolled back: it becomes pending again (Preprod's rollback depth is 2160 blocks, about 43200 slots).
   */
  constructor(
    prisma: PrismaClient, registry: CardanoRegistry, afterSlot = -1, parties?: PlatformParties, rollbackSlots = 43_200,
  ) {
    this.prisma = prisma;
    this.registry = registry;
    this.cursor = afterSlot;
    this.parties = parties;
    this.rollbackSlots = rollbackSlots;
  }

  private isPlatformEvent(event: RegistryEvent): boolean {
    return !this.parties || (event.entry.supplier === this.parties.supplier && event.entry.buyer === this.parties.buyer);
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
    const from = this.cursor < 0 ? -1 : Math.max(-1, this.cursor - this.rollbackSlots);
    const events = await this.registry.listEvents(from);
    const seen = new Set<string>();
    for (const event of events) {
      if (this.isPlatformEvent(event)) {
        await this.store(event);
        seen.add(`${event.txId}:${event.kind}`);
      }
      this.cursor = Math.max(this.cursor, event.slot);
    }
    if (from >= 0) await this.revertRolledBack(from, seen);
  }

  /**
   * Confirmed events after `from` that the chain no longer returns were rolled back: they become pending again
   * (so `pledgeConfirmed` is false and the advance stays blocked), and each affected invoice shows the state of
   * its latest event that is still confirmed.
   */
  private async revertRolledBack(from: number, seen: Set<string>): Promise<void> {
    const stored = await this.prisma.chainEvent.findMany({
      where: { network: "CARDANO", slot: { gt: BigInt(from) }, blockTime: { not: null } },
      select: { id: true, txId: true, kind: true, invoiceKey: true },
    });
    const gone = stored.filter(({ txId, kind }) => !seen.has(`${txId}:${kind}`));
    if (!gone.length) return;
    await this.prisma.$transaction(async (tx) => {
      await tx.chainEvent.updateMany({ where: { id: { in: gone.map(({ id }) => id) } }, data: { blockTime: null, slot: null } });
      for (const invoiceKey of new Set(gone.map(({ invoiceKey }) => invoiceKey).filter((key): key is string => !!key))) {
        const latest = await tx.chainEvent.findFirst({
          where: { network: "CARDANO", invoiceKey, blockTime: { not: null } }, orderBy: { slot: "desc" }, select: { entry: true },
        });
        const entry = latest?.entry as { state?: string; utxoRef?: string } | null | undefined;
        await tx.invoice.updateMany({
          where: { invoiceKey },
          data: { registryState: entry?.state ?? null, cardanoUtxoRef: entry?.utxoRef ?? null },
        });
      }
    });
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
