// Fictional demo data only. Safe to run more than once: organizations and the buyer's records are upserted, and
// each seeded invoice is rebuilt from scratch. Invoices uploaded through the app are left alone; for a clean
// database use `pnpm --filter api exec prisma migrate reset` (drops everything, then runs this seed).
// Restart the API after seeding: with CHAIN_MODE=fake it rebuilds its in-memory chains from the database.
import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { addDays, dayToDate, isoDay } from "../src/dates.js";
import { demoDeliveryReceipt, demoPurchaseOrder, sampleInvoice } from "../src/demo-documents.js";
import { demoOrganizations } from "../src/demo-organizations.js";
import { PrismaClient } from "../src/generated/prisma/client.js";
import type { Prisma } from "../src/generated/prisma/client.js";
import { sha256Hex } from "../src/uploads.js";

const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL });
const prisma = new PrismaClient({ adapter });

const supplierId = demoOrganizations.supplier.id;
const buyerId = demoOrganizations.buyer.id;
const minute = 60_000;

/**
 * Invoices Market Buyer already paid, for the buyer track record lenders see. Paid straight to the supplier
 * (not financed here). `paidAfterDue` < 0 is early, 0 on the due date, > 0 late.
 */
const paidHistory = [
  { reference: "INV-2026-0011", amountMinor: 8_500_000n, termDays: 30, issuedDaysAgo: 200, paidAfterDue: -2 },
  { reference: "INV-2026-0014", amountMinor: 12_000_000n, termDays: 45, issuedDaysAgo: 170, paidAfterDue: 0 },
  { reference: "INV-2026-0019", amountMinor: 9_600_000n, termDays: 30, issuedDaysAgo: 140, paidAfterDue: 4 },
  { reference: "INV-2026-0023", amountMinor: 15_400_000n, termDays: 45, issuedDaysAgo: 120, paidAfterDue: -1 },
  { reference: "INV-2026-0027", amountMinor: 11_250_000n, termDays: 45, issuedDaysAgo: 95, paidAfterDue: 0 },
  { reference: "INV-2026-0031", amountMinor: 7_800_000n, termDays: 30, issuedDaysAgo: 70, paidAfterDue: 2 },
];

/** Deletes an invoice and everything that hangs off it, so the seed can create it again. */
async function removeInvoice(tx: Prisma.TransactionClient, reference: string) {
  const invoice = await tx.invoice.findUnique({ where: { reference }, select: { id: true, listing: { select: { id: true } } } });
  if (!invoice) return;
  const invoiceId = invoice.id;
  await tx.payment.deleteMany({ where: { invoiceId } });
  await tx.chainEvent.deleteMany({ where: { invoiceId } });
  if (invoice.listing) {
    await tx.listing.update({ where: { id: invoice.listing.id }, data: { selectedOfferId: null } });
    await tx.offer.deleteMany({ where: { listingId: invoice.listing.id } });
    await tx.listing.delete({ where: { id: invoice.listing.id } });
  }
  await tx.document.deleteMany({ where: { invoiceId } });
  await tx.invoiceVersion.deleteMany({ where: { invoiceId } });
  await tx.invoiceStatusChange.deleteMany({ where: { invoiceId } });
  await tx.invoice.delete({ where: { id: invoiceId } });
}

async function seedOrganizations() {
  for (const organization of Object.values(demoOrganizations)) {
    await prisma.organization.upsert({
      where: { id: organization.id },
      update: { name: organization.name, role: organization.role },
      create: organization,
    });
  }
}

/** The buyer's own records for the demo invoice: ordered and received 4,000 boxes, LKR 120,000. */
async function seedBuyerRecords(today: string) {
  const order = {
    amountMinor: demoPurchaseOrder.amountMinor,
    currency: demoPurchaseOrder.currency,
    issuedOn: dayToDate(addDays(today, -20)),
    lineItems: demoPurchaseOrder.lineItems,
  };
  const purchaseOrder = await prisma.purchaseOrder.upsert({
    where: { buyerId_reference: { buyerId, reference: demoPurchaseOrder.reference } },
    update: order,
    create: { buyerId, reference: demoPurchaseOrder.reference, ...order },
  });
  const receipt = {
    amountMinor: demoDeliveryReceipt.amountMinor,
    currency: demoDeliveryReceipt.currency,
    receivedOn: dayToDate(addDays(today, -2)),
    lines: demoDeliveryReceipt.lines,
  };
  await prisma.deliveryReceipt.upsert({
    where: { purchaseOrderId_reference: { purchaseOrderId: purchaseOrder.id, reference: demoDeliveryReceipt.reference } },
    update: receipt,
    create: { purchaseOrderId: purchaseOrder.id, reference: demoDeliveryReceipt.reference, ...receipt },
  });
  return purchaseOrder.id;
}

/** The demo invoice, sent for review: it says LKR 150,000; the order and receipt say LKR 120,000. */
async function seedDemoInvoice(today: string, purchaseOrderId: string) {
  const reference = "INV-2026-0042";
  const created = new Date(dayToDate(today).getTime() + 9 * 60 * minute);
  const { file, extraction } = sampleInvoice(reference, today);
  await prisma.$transaction(async (tx) => {
    await removeInvoice(tx, reference);
    const invoice = await tx.invoice.create({
      data: {
        reference,
        invoiceNumber: reference,
        currency: "LKR",
        amountMinor: 15_000_000n,
        termDays: 45,
        status: "AWAITING_BUYER_REVIEW",
        supplierId,
        buyerId,
        purchaseOrderId,
        createdAt: created,
      },
    });
    await tx.document.create({
      data: {
        invoiceId: invoice.id, kind: "INVOICE", fileName: file.name, contentType: file.contentType,
        sizeBytes: file.bytes.length, sha256: sha256Hex(file.bytes), content: file.bytes,
        extraction: extraction as unknown as Prisma.InputJsonValue, lowConfidence: ["amount"], uploadedById: supplierId,
        createdAt: created,
      },
    });
    await tx.invoiceStatusChange.createMany({
      data: [
        { invoiceId: invoice.id, status: "DRAFT", createdAt: created },
        { invoiceId: invoice.id, status: "AWAITING_BUYER_REVIEW", createdAt: new Date(created.getTime() + 4 * minute) },
      ],
    });
  });
}

async function seedPaidHistory(today: string) {
  for (const past of paidHistory) {
    const issuedOn = addDays(today, -past.issuedDaysAgo);
    const dueOn = addDays(issuedOn, past.termDays);
    const paidOn = addDays(dueOn, past.paidAfterDue);
    const issued = dayToDate(issuedOn);
    const paid = new Date(dayToDate(paidOn).getTime() + 15 * 60 * minute);
    await prisma.$transaction(async (tx) => {
      await removeInvoice(tx, past.reference);
      const invoice = await tx.invoice.create({
        data: {
          reference: past.reference,
          invoiceNumber: `GP-${past.reference.slice(4)}`,
          currency: "LKR",
          amountMinor: past.amountMinor,
          termDays: past.termDays,
          dueDate: dayToDate(dueOn),
          status: "CLOSED",
          supplierId,
          buyerId,
          createdAt: issued,
          updatedAt: paid,
        },
      });
      await tx.payment.create({
        data: {
          invoiceId: invoice.id, kind: "BUYER_PAYMENT", fromId: buyerId, toId: supplierId,
          amountMinor: past.amountMinor, currency: "LKR", reference: `INV-${past.reference.slice(-4)}-00`,
          dueDate: dayToDate(dueOn), sentAt: paid, confirmedAt: paid, arrivedOn: dayToDate(paidOn), createdAt: issued,
        },
      });
      await tx.invoiceStatusChange.createMany({
        data: [
          { invoiceId: invoice.id, status: "DRAFT", createdAt: issued },
          { invoiceId: invoice.id, status: "CLOSED", createdAt: paid },
        ],
      });
    });
  }
}

async function main() {
  const today = isoDay(new Date());
  await seedOrganizations();
  const purchaseOrderId = await seedBuyerRecords(today);
  await seedDemoInvoice(today, purchaseOrderId);
  await seedPaidHistory(today);
  console.log(
    `Seeded 4 organizations, purchase order ${demoPurchaseOrder.reference} with receipt ${demoDeliveryReceipt.reference}, ` +
      `invoice INV-2026-0042 awaiting buyer review, and ${paidHistory.length} paid invoices for the buyer track record.`,
  );
}

try {
  await main();
} finally {
  await prisma.$disconnect();
}
