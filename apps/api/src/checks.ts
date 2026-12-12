// Checks that read the chains or the payment history, done before a view is built (views.ts stays pure).
import { thresholdFor } from "@invoice-veil/shared";
import type { ChainServices } from "./chain.js";
import type { BuyerTrackRecord, LenderRole, Role } from "./contract.js";
import { isLenderRole } from "./contract.js";
import { daysBetween, isoDay } from "./dates.js";
import type { Db, InvoiceState } from "./invoice-store.js";
import { sha256Hex } from "./uploads.js";
import type { ViewContext } from "./views.js";
import { canReadAmount, isSelectedLender } from "./views.js";

/**
 * A lender sees the proven minimum only if Midnight records the proof for this commitment **and** the Cardano
 * entry holds the same commitment and is still open to it: Available, or pledged to this lender
 * (docs/interfaces.md § 1, step 6). Any chain error counts as "not verified".
 */
export async function proofVerifiedFor(chain: ChainServices, invoice: InvoiceState, lender: LenderRole): Promise<boolean> {
  const { commitment, invoiceKey } = invoice;
  if (!commitment || !invoiceKey || !invoice.proofThresholdId) return false;
  try {
    const [proof, entry] = await Promise.all([
      chain.prover.verify(commitment, thresholdFor(invoice.currency).id),
      chain.registry.getEntry(invoiceKey),
    ]);
    if (!proof.verified || !entry || entry.commitment !== commitment) return false;
    return entry.state === "Available" || (entry.lender === chain.keyHashes[lender] && entry.state !== "Cancelled");
  } catch {
    return false;
  }
}

/**
 * The selected lender's opening check: recompute the commitment from the disclosed fields, the salt and the
 * SHA-256 of the stored invoice file, and compare it with the commitment on Cardano.
 */
export async function commitmentOpens(chain: ChainServices, db: Db, invoice: InvoiceState): Promise<boolean> {
  const { invoiceKey, salt, dueDate, invoiceDocument } = invoice;
  if (!invoiceKey || !salt || !dueDate || !invoiceDocument) return false;
  const stored = await db.document.findUnique({ where: { id: invoiceDocument.id }, select: { content: true } });
  if (!stored) return false;
  try {
    const [recomputed, entry] = await Promise.all([
      chain.prover.computeCommitment({
        invoiceKey,
        amountMinor: invoice.amountMinor,
        currency: invoice.currency,
        dueDate,
        documentHash: sha256Hex(stored.content),
      }, salt),
      chain.registry.getEntry(invoiceKey),
    ]);
    return entry !== null && recomputed === entry.commitment;
  } catch {
    return false;
  }
}

/** Payment history of a buyer: confirmed payments against their due dates, and defaulted invoices. */
export async function buyerTrackRecord(db: Db, buyerId: string): Promise<BuyerTrackRecord> {
  const [payments, defaults] = await Promise.all([
    db.payment.findMany({
      where: { kind: "BUYER_PAYMENT", fromId: buyerId, arrivedOn: { not: null } },
      select: { arrivedOn: true, dueDate: true, invoice: { select: { dueDate: true } } },
    }),
    db.invoice.count({ where: { buyerId, status: "DEFAULTED" } }),
  ]);
  const daysLate = payments.map(({ arrivedOn, dueDate, invoice }) => {
    const due = dueDate ?? invoice.dueDate;
    return arrivedOn && due ? Math.max(0, daysBetween(isoDay(due), isoDay(arrivedOn))) : 0;
  });
  const paid = daysLate.length;
  const onTime = daysLate.filter((days) => days === 0).length;
  const totalLate = daysLate.reduce((sum, days) => sum + days, 0);
  return {
    invoicesPaid: paid,
    onTimeBps: paid ? Math.round((onTime * 10_000) / paid) : 0,
    averageDaysLate: paid ? Math.round((totalLate * 10) / paid) / 10 : 0,
    defaults,
  };
}

/**
 * Gathers the chain checks and track records a set of views needs. `openings`: run the opening check too, for
 * the selected lender identified by `organizationId` (the signed-in account's organization).
 */
export async function viewContext(
  services: { prisma: Db; chain: ChainServices },
  role: Role,
  invoices: InvoiceState[],
  { openings = false, organizationId }: { openings?: boolean; organizationId?: string } = {},
): Promise<ViewContext> {
  const context = { trackRecords: new Map<string, BuyerTrackRecord>(), verifiedProofs: new Set<string>(), openedCommitments: new Set<string>() };
  if (!isLenderRole(role)) return context;

  const buyers = [...new Set(invoices.map(({ buyerId }) => buyerId))];
  await Promise.all([
    ...buyers.map(async (buyerId) => context.trackRecords.set(buyerId, await buyerTrackRecord(services.prisma, buyerId))),
    ...invoices.map(async (invoice) => {
      if (await proofVerifiedFor(services.chain, invoice, role)) context.verifiedProofs.add(invoice.id);
    }),
    ...invoices.filter((invoice) => openings && isSelectedLender(role, invoice, organizationId) && canReadAmount(role, invoice, organizationId))
      .map(async (invoice) => {
        if (await commitmentOpens(services.chain, services.prisma, invoice)) context.openedCommitments.add(invoice.id);
      }),
  ]);
  return context;
}
