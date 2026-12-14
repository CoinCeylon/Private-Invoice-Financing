// Loads invoices with everything the views and actions need, as a plain `InvoiceState` (no Prisma types past
// this file), and changes status safely. Document bytes are never loaded here: only metadata.
import { isCurrency, listingStatusCodes, statusLabels } from "@invoice-veil/shared";
import type { Currency, InvoiceExtraction, StatusCode } from "@invoice-veil/shared";
import type { LenderRole, ProofStage, ReviewField, Role } from "./contract.js";
import { isoDay } from "./dates.js";
import { demoOrganizations } from "./demo-organizations.js";
import type { Prisma, PrismaClient } from "./generated/prisma/client.js";

export type Db = PrismaClient | Prisma.TransactionClient;

export const invoiceInclude = {
  supplier: { select: { name: true } },
  buyer: { select: { name: true } },
  purchaseOrder: { include: { deliveryReceipts: { orderBy: { createdAt: "asc" }, take: 1 } } },
  documents: {
    where: { kind: "INVOICE" },
    orderBy: { createdAt: "desc" },
    take: 1,
    select: { id: true, fileName: true, contentType: true, extraction: true, lowConfidence: true },
  },
  listing: { include: { offers: { include: { lender: { select: { name: true } } }, orderBy: { createdAt: "asc" } } } },
  payments: { include: { to: { select: { name: true } }, slipDocument: { select: { fileName: true } } } },
  statusChanges: { orderBy: { createdAt: "asc" } },
  chainEvents: { orderBy: { createdAt: "asc" } },
} satisfies Prisma.InvoiceInclude;

type InvoiceRow = Prisma.InvoiceGetPayload<{ include: typeof invoiceInclude }>;

export interface OfferState {
  id: string;
  lender: LenderRole;
  lenderName?: string;
  advanceBps: number;
  feeBps: number;
  recourseBps: number;
}

export interface PaymentState {
  id: string;
  amountMinor: bigint;
  currency: Currency;
  sentAt: Date | null;
}

export interface BuyerPaymentState extends PaymentState {
  lender: LenderRole | null;
  lenderName: string;
  bank: string | null;
  branch: string | null;
  account: string | null;
  reference: string | null;
  dueDate: string | null;
  slip: {
    documentId: string | null;
    fileName: string | null;
    amountMinor: bigint | null;
    reference: string | null;
    result: "pending" | "match" | "mismatch" | null;
    reasons: string[];
    corrected: boolean;
  };
  arrivedOn: string | null;
}

export interface ChainEventState {
  network: "CARDANO" | "MIDNIGHT";
  kind: string;
  txId: string;
  /** False while submitted but not yet seen on chain. */
  confirmed: boolean;
  at: Date;
}

export interface InvoiceState {
  id: string;
  reference: string;
  invoiceNumber: string | null;
  status: StatusCode;
  currency: Currency;
  amountMinor: bigint;
  termDays: number;
  dueDate: string | null;
  supplierId: string;
  buyerId: string;
  supplierName: string;
  buyerName: string;
  createdAt: Date;
  updatedAt: Date;
  invoiceDocument: {
    id: string;
    fileName: string;
    contentType: string;
    extraction: InvoiceExtraction | null;
    lowConfidence: ReviewField[];
  } | null;
  purchaseOrder: {
    reference: string;
    amountMinor: bigint;
    currency: Currency;
    lineItems: unknown;
    documentId: string | null;
    deliveryReceipt: {
      reference: string;
      amountMinor: bigint;
      currency: Currency;
      lines: unknown;
      documentId: string | null;
    } | null;
  } | null;
  listingId: string | null;
  offers: OfferState[];
  selectedLender: LenderRole | null;
  selectedLenderName?: string | null;
  invoiceKey: string | null;
  documentHash: string | null;
  salt: string | null;
  commitment: string | null;
  registryState: string | null;
  proofThresholdId: string | null;
  proofStage: ProofStage | null;
  advance: PaymentState | null;
  buyerPayment: BuyerPaymentState | null;
  balance: PaymentState | null;
  history: Array<{ id: string; status: StatusCode; at: Date }>;
  /** Chain transactions this invoice submitted (or the indexer linked to it), oldest first. */
  chain: ChainEventState[];
}

const reviewFields: readonly ReviewField[] = ["invoiceNumber", "amount", "termDays"];
const proofStages: readonly ProofStage[] = ["syncing", "commitment", "local", "chain", "complete"];

export function isStatusCode(value: string): value is StatusCode {
  return Object.hasOwn(statusLabels, value);
}

function statusCode(value: string): StatusCode {
  if (isStatusCode(value)) return value;
  throw new Error(`Unknown invoice status: ${value}`);
}

function currency(value: string): Currency {
  if (isCurrency(value)) return value;
  throw new Error(`Unsupported currency: ${value}`);
}

/**
 * A lender is identified by its organization id everywhere (views, payment instructions, offer selection).
 * The fixture organizations used to be mapped to "lender-a"/"lender-b" here, which made the views compare
 * a role name with an organization id and hide the invoice from the selected lender.
 */
function lenderRole(organizationId: string): LenderRole {
  return organizationId as LenderRole;
}

function slipResult(value: string | null): BuyerPaymentState["slip"]["result"] {
  return value === "pending" || value === "match" || value === "mismatch" ? value : null;
}

/** Stored extraction results come from the service or the sample; anything else is treated as absent. */
function extraction(value: Prisma.JsonValue | null): InvoiceExtraction | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const fields = (value as Record<string, unknown>).fields;
  return fields && typeof fields === "object" ? (value as unknown as InvoiceExtraction) : null;
}

export function toInvoiceState(row: InvoiceRow): InvoiceState {
  const document = row.documents[0] ?? null;
  const po = row.purchaseOrder;
  const receipt = po?.deliveryReceipts[0] ?? null;
  const offers = (row.listing?.offers ?? []).flatMap((offer): OfferState[] => {
    const lender = lenderRole(offer.lenderId);
    return lender ? [{ id: offer.id, lender, lenderName: offer.lender.name, advanceBps: offer.advanceBps, feeBps: offer.feeBps, recourseBps: offer.recourseBps }] : [];
  });
  const selected = row.listing?.selectedOfferId
    ? offers.find(({ id }) => id === row.listing?.selectedOfferId) ?? null
    : null;
  const payment = (kind: "ADVANCE" | "BUYER_PAYMENT" | "BALANCE") => row.payments.find((candidate) => candidate.kind === kind);
  const simplePayment = (kind: "ADVANCE" | "BALANCE"): PaymentState | null => {
    const found = payment(kind);
    return found ? { id: found.id, amountMinor: found.amountMinor, currency: currency(found.currency), sentAt: found.sentAt } : null;
  };
  const buyer = payment("BUYER_PAYMENT");

  return {
    id: row.id,
    reference: row.reference,
    invoiceNumber: row.invoiceNumber,
    status: statusCode(row.status),
    currency: currency(row.currency),
    amountMinor: row.amountMinor,
    termDays: row.termDays,
    dueDate: row.dueDate ? isoDay(row.dueDate) : null,
    supplierId: row.supplierId,
    buyerId: row.buyerId,
    supplierName: row.supplier.name,
    buyerName: row.buyer.name,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    invoiceDocument: document && {
      id: document.id,
      fileName: document.fileName,
      contentType: document.contentType,
      extraction: extraction(document.extraction),
      lowConfidence: document.lowConfidence.filter((name): name is ReviewField => reviewFields.includes(name as ReviewField)),
    },
    purchaseOrder: po && {
      reference: po.reference,
      amountMinor: po.amountMinor,
      currency: currency(po.currency),
      lineItems: po.lineItems,
      documentId: po.documentId,
      deliveryReceipt: receipt && {
        reference: receipt.reference,
        amountMinor: receipt.amountMinor,
        currency: currency(receipt.currency),
        lines: receipt.lines,
        documentId: receipt.documentId,
      },
    },
    listingId: row.listing?.id ?? null,
    offers,
    selectedLender: selected?.lender ?? null,
    selectedLenderName: selected?.lenderName ?? null,
    invoiceKey: row.invoiceKey,
    documentHash: row.documentHash,
    salt: row.salt,
    commitment: row.commitment,
    registryState: row.registryState,
    proofThresholdId: row.proofThresholdId,
    proofStage: proofStages.find((stage) => stage === row.proofStage) ?? null,
    advance: simplePayment("ADVANCE"),
    balance: simplePayment("BALANCE"),
    buyerPayment: buyer ? {
      id: buyer.id,
      amountMinor: buyer.amountMinor,
      currency: currency(buyer.currency),
      sentAt: buyer.sentAt,
      lender: lenderRole(buyer.toId),
      lenderName: buyer.to.name,
      bank: buyer.bank,
      branch: buyer.branch,
      account: buyer.account,
      reference: buyer.reference,
      dueDate: buyer.dueDate ? isoDay(buyer.dueDate) : null,
      slip: {
        documentId: buyer.slipDocumentId,
        fileName: buyer.slipDocument?.fileName ?? null,
        amountMinor: buyer.slipAmountMinor,
        reference: buyer.slipReference,
        result: slipResult(buyer.slipResult),
        reasons: buyer.slipReasons,
        corrected: buyer.slipReasons.some((reason) => reason.startsWith("Buyer corrected")),
      },
      arrivedOn: buyer.arrivedOn ? isoDay(buyer.arrivedOn) : null,
    } : null,
    history: row.statusChanges.map(({ id, status, createdAt }) => ({ id, status: statusCode(status), at: createdAt })),
    chain: row.chainEvents.map((event) => ({
      network: event.network,
      kind: event.kind,
      txId: event.txId,
      confirmed: event.blockTime !== null,
      at: event.blockTime ?? event.createdAt,
    })),
  };
}

export async function loadInvoice(db: Db, reference: string): Promise<InvoiceState | null> {
  const row = await db.invoice.findFirst({ where: { reference, status: { not: "CANCELLED" } }, include: invoiceInclude });
  return row ? toInvoiceState(row) : null;
}

/** The invoices a role may see at all. Must agree with `canView` in views.ts (tested). */
export function visibleTo(role: Role, organizationId: string = demoOrganizations[role].id): Prisma.InvoiceWhereInput {
  switch (role) {
    case "supplier":
      return { supplierId: organizationId };
    case "buyer":
      return { buyerId: organizationId, status: { not: "DRAFT" } };
    case "lender-a":
    case "lender-b":
      // The selected lender always has an offer, so "has an offer" covers it.
      return {
        OR: [
          { status: { in: listingStatusCodes } },
          { listing: { offers: { some: { lenderId: organizationId } } } },
        ],
      };
  }
}

export async function listInvoices(
  db: Db, role: Role, where: Prisma.InvoiceWhereInput = {}, organizationId?: string,
): Promise<InvoiceState[]> {
  const rows = await db.invoice.findMany({
    where: { AND: [{ status: { not: "CANCELLED" } }, visibleTo(role, organizationId ?? demoOrganizations[role].id), where] },
    include: invoiceInclude,
    orderBy: { createdAt: "desc" },
  });
  return rows.map(toInvoiceState);
}

/**
 * Compare-and-set on the status, so two requests can never both move an invoice out of the same status.
 * Records the change in the workflow history. Returns false if the invoice was no longer in `from`.
 */
export async function transition(
  tx: Prisma.TransactionClient,
  invoiceId: string,
  from: StatusCode,
  to: StatusCode,
  data: Prisma.InvoiceUpdateManyMutationInput = {},
): Promise<boolean> {
  const { count } = await tx.invoice.updateMany({ where: { id: invoiceId, status: from }, data: { ...data, status: to } });
  if (count === 0) return false;
  if (from !== to) await tx.invoiceStatusChange.create({ data: { invoiceId, status: to } });
  return true;
}
