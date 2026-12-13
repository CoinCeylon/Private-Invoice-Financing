// Work done once when the API starts, before it answers requests.
import { isCurrency, signAndSubmit, thresholdFor } from "@invoice-veil/shared";
import type { RegistryEntry, RegistryState, UnsignedTx } from "@invoice-veil/shared";
import { roleForKeyHash } from "./chain.js";
import type { ChainServices } from "./chain.js";
import type { LenderRole, Role } from "./contract.js";
import { isLenderRole } from "./contract.js";
import { isoDay } from "./dates.js";
import { roleForOrganization } from "./demo-organizations.js";
import type { PrismaClient } from "./generated/prisma/client.js";
import { isStatusCode, transition } from "./invoice-store.js";

/** Background jobs die with the process. Clear their "in progress" marks so people can try again. */
export async function recoverInterruptedWork(prisma: PrismaClient): Promise<void> {
  await prisma.invoice.updateMany({
    where: { proofStage: { in: ["syncing", "commitment", "local", "chain"] } },
    data: { proofStage: null, proofThresholdId: null },
  });
  await prisma.payment.updateMany({
    where: { slipResult: "pending" },
    data: { slipResult: "mismatch", slipReasons: ["The slip check was interrupted. Upload the slip again."] },
  });
}

function isRegistryEntry(value: unknown): value is RegistryEntry {
  return typeof value === "object" && value !== null && "lender" in value && "state" in value;
}

/**
 * CHAIN_MODE=fake keeps the chains in memory, so a restart (or `tsx watch` reload) would forget every
 * registration, pledge and proof. This replays what the database recorded into the fresh fakes, marks
 * transactions that were still pending as confirmed (the fake chain confirms at once), and returns the fake
 * registry's last slot so the indexer does not store the replayed events again.
 */
export async function restoreFakeChain(prisma: PrismaClient, chain: ChainServices): Promise<number> {
  const invoices = await prisma.invoice.findMany({
    where: { invoiceKey: { not: null }, commitment: { not: null } },
    orderBy: { createdAt: "asc" },
    include: {
      chainEvents: { where: { network: "CARDANO" }, orderBy: { createdAt: "asc" } },
      listing: { include: { selectedOffer: { select: { lenderId: true } } } },
    },
  });
  const byKey = new Map<string, typeof invoices>();
  for (const invoice of invoices) {
    const key = invoice.invoiceKey as string;
    byKey.set(key, [...(byKey.get(key) ?? []), invoice]);
  }

  const run = async (build: () => Promise<UnsignedTx>, roles: Role[]) =>
    signAndSubmit(chain.registry, await build(), roles.map((role) => chain.signer(role)));

  for (const [key, records] of byKey) {
    const events = records.flatMap((record) => record.chainEvents);
    const has = (kind: string) => events.some((event) => event.kind === kind);
    if (!has("registered") && records.every((record) => record.registryState === null)) continue;

    const registrant = records.find((record) => record.chainEvents.some(({ kind }) => kind === "registered")) ?? records[0];
    const pledgeEvent = events.find((event) => event.kind === "pledged");
    const pledgedRecord = records.find((record) => record.chainEvents.some(({ kind }) => kind === "pledged"));
    const lenderFromEvent = isRegistryEntry(pledgeEvent?.entry) ? roleForKeyHash(chain, pledgeEvent.entry.lender) : null;
    const lenderFromOffer = pledgedRecord?.listing?.selectedOffer ? roleForOrganization(pledgedRecord.listing.selectedOffer.lenderId) : null;
    const lender = [lenderFromEvent, lenderFromOffer].find((role): role is LenderRole => role !== null && isLenderRole(role)) ?? null;
    const state: RegistryState = has("closed") ? "Closed"
      : has("cancelled") ? "Cancelled"
        : has("defaulted") ? "Defaulted"
          : has("pledged") ? "Pledged"
            : (registrant.registryState as RegistryState | null) ?? "Available";

    try {
      await run(() => chain.registry.register({
        invoiceKey: key, commitment: registrant.commitment as string,
        supplier: chain.keyHashes.supplier, buyer: chain.keyHashes.buyer,
      }), ["buyer"]);
      if (state === "Cancelled") await run(() => chain.registry.cancel(key), ["buyer", "supplier"]);
      if (lender && (state === "Pledged" || state === "Defaulted" || state === "Closed")) {
        await run(() => chain.registry.pledge(key, chain.keyHashes[lender]), ["supplier", lender]);
        if (has("defaulted")) await run(() => chain.registry.markDefaulted(key), [lender]);
        if (state === "Closed") await run(() => chain.registry.close(key), [lender]);
      }
      await prisma.invoice.updateMany({ where: { invoiceKey: key }, data: { registryState: state } });
    } catch (error) {
      console.warn(`Could not restore invoice key ${key} into the fake registry:`, error);
    }
  }

  for (const invoice of invoices) {
    const { currency } = invoice;
    if (invoice.proofStage !== "complete" || !invoice.salt || !invoice.dueDate || !invoice.documentHash) continue;
    if (!isCurrency(currency)) continue;
    const fields = {
      invoiceKey: invoice.invoiceKey as string, amountMinor: invoice.amountMinor, currency,
      dueDate: isoDay(invoice.dueDate), documentHash: invoice.documentHash,
    };
    try {
      await chain.prover.prove(invoice.commitment as string, fields, invoice.salt, thresholdFor(currency).id);
    } catch (error) {
      console.warn(`Could not restore the proof of ${invoice.reference} into the fake prover:`, error);
    }
  }

  // The fake chain confirms at once, so a transaction still pending here was submitted just before a restart.
  const pending = await prisma.chainEvent.findMany({ where: { network: "CARDANO", blockTime: null } });
  for (const event of pending) {
    await prisma.$transaction(async (tx) => {
      await tx.chainEvent.update({ where: { id: event.id }, data: { blockTime: event.createdAt } });
      if (event.kind !== "closed" || !event.invoiceId) return;
      const invoice = await tx.invoice.findUnique({ where: { id: event.invoiceId }, select: { status: true } });
      if (invoice && isStatusCode(invoice.status) && invoice.status === "BALANCE_SENT") {
        await transition(tx, event.invoiceId, "BALANCE_SENT", "CLOSED");
      }
    });
  }

  const events = await chain.registry.listEvents();
  return events.at(-1)?.slot ?? -1;
}
