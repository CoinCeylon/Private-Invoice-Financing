// What each role may see, as the web app's InvoiceVeilApi shapes. Pure functions over InvoiceState, so the
// visibility rules are testable without a database. Mirrors canView, canReadAmount and project in
// apps/web/src/lib/mock-api.ts, the behaviour reference (docs/interfaces.md § 6):
// - the buyer never sees offers or fees, and sees an open listing as "Listed";
// - a lender sees only its own offer;
// - amounts, supplier name, documents and payment details go only to the selected lender.
import { chainEntryTitles, listingStatusCodes, statusLabels, thresholdFor } from "@invoice-veil/shared";
import type { Currency, Money, StatusCode } from "@invoice-veil/shared";
import type {
  BuyerInvoice, BuyerTrackRecord, ChainEntry, DocumentPreview, InvoiceDetail, InvoiceDocuments, InvoiceFields,
  InvoiceStatus, InvoiceSummary, LedgerSnapshot, LenderInvoice, Offer, PaymentInstruction, PaymentReceipt,
  PaymentSlip, Role, Settlement, SupplierInvoice, TimelineEntry,
} from "./contract.js";
import { isLenderRole } from "./contract.js";
import type { ChainEventState, InvoiceState } from "./invoice-store.js";

/** Per-request facts the pure views cannot work out themselves (chain reads, track record). */
export interface ViewContext {
  /** Lender views: each buyer's payment history, by buyer organization id. */
  trackRecords: ReadonlyMap<string, BuyerTrackRecord>;
  /** Lender views: invoice ids whose proof Midnight and Cardano both confirm (see chain-checks.ts). */
  verifiedProofs: ReadonlySet<string>;
  /** The selected lender's view: invoice ids whose disclosed documents open the commitment on Cardano. */
  openedCommitments: ReadonlySet<string>;
}

export const emptyTrackRecord: BuyerTrackRecord = { invoicesPaid: 0, onTimeBps: 0, averageDaysLate: 0, defaults: 0 };

const privateTimelineStatuses: readonly StatusCode[] = ["OFFER_SELECTED", "PLEDGED", "DEFAULTED", "CLOSED"];

const chainDescriptions: Record<string, string> = {
  registered: "Buyer approval recorded in the invoice registry",
  amended: "Approved invoice details updated in the invoice registry",
  proven: "Zero-knowledge proof of the invoice threshold",
  pledged: "The invoice is pledged to the selected lender",
  defaulted: "The unpaid pledge was recorded in default",
  closed: "Final settlement recorded in the invoice registry",
  cancelled: "The invoice was withdrawn from the invoice registry",
};

export function money(minor: bigint, currency: Currency): Money {
  if (minor > BigInt(Number.MAX_SAFE_INTEGER) || minor < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new RangeError("Amount does not fit in a safe integer.");
  }
  return { minorUnits: Number(minor), currency };
}

export function thresholdMoney(currency: Currency): Money {
  return money(thresholdFor(currency).minimumMinor, currency);
}

export function isListed(status: StatusCode): boolean {
  return listingStatusCodes.includes(status);
}

export function isSelectedLender(role: Role, invoice: InvoiceState, organizationId?: string): boolean {
  return isLenderRole(role) && invoice.selectedLender === (organizationId ?? role);
}

export function canView(role: Role, invoice: InvoiceState, organizationId?: string): boolean {
  if (invoice.status === "CANCELLED") return false;
  if (role === "supplier") return !organizationId || invoice.supplierId === organizationId;
  if (role === "buyer") return invoice.status !== "DRAFT" && (!organizationId || invoice.buyerId === organizationId);
  return isListed(invoice.status) || invoice.offers.some(({ lender }) => lender === (organizationId ?? role));
}

export function canDeleteBeforePledge(invoice: InvoiceState): boolean {
  return invoice.status !== "CANCELLED" &&
    !["PLEDGED", "ADVANCE_PAID", "PAYMENT_INSTRUCTED", "SLIP_UPLOADED", "PAID_BY_BUYER_AWAITING_LENDER",
      "PAYMENT_CONFIRMED", "LATE", "DISPUTED", "BALANCE_SENT", "DEFAULTED", "CLOSED"].includes(invoice.status) &&
    !["Pledged", "Defaulted", "Closed"].includes(invoice.registryState ?? "") &&
    !invoice.chain.some(({ confirmed }) => !confirmed) &&
    !invoice.chain.some(({ network, kind }) => network === "CARDANO" && kind === "pledged") &&
    (!invoice.proofStage || invoice.proofStage === "complete") &&
    !invoice.advance && !invoice.buyerPayment && !invoice.balance;
}

/** Amount, supplier, due date, documents. Everyone but the lenders that were not selected. */
export function canReadAmount(role: Role, invoice: InvoiceState, organizationId?: string): boolean {
  return !isLenderRole(role) || invoice.selectedLender === (organizationId ?? role);
}

/** The buyer never learns that offers exist. */
export function displayStatus(role: Role, status: StatusCode): InvoiceStatus {
  if (role === "buyer" && (status === "OFFERS_RECEIVED" || status === "OFFER_SELECTED")) return statusLabels.LISTED;
  return statusLabels[status];
}

export function pledgeConfirmed(invoice: InvoiceState): boolean {
  return invoice.chain.some(({ network, kind, confirmed }) => network === "CARDANO" && kind === "pledged" && confirmed);
}

function proofComplete(invoice: InvoiceState): boolean {
  return invoice.proofStage === "complete";
}

function provenMinimum(role: Role, invoice: InvoiceState, context: ViewContext): Money | null {
  if (isLenderRole(role)) return context.verifiedProofs.has(invoice.id) ? thresholdMoney(invoice.currency) : null;
  return proofComplete(invoice) ? thresholdMoney(invoice.currency) : null;
}

function needsUpdate(invoice: InvoiceState): boolean {
  return invoice.chain.some(({ confirmed }) => !confirmed) ||
    (invoice.proofStage !== null && invoice.proofStage !== "complete") ||
    invoice.buyerPayment?.slip.result === "pending";
}

function trackRecordFor(invoice: InvoiceState, context: ViewContext): BuyerTrackRecord {
  return context.trackRecords.get(invoice.buyerId) ?? emptyTrackRecord;
}

export function summarize(role: Role, invoice: InvoiceState, context: ViewContext, organizationId?: string): InvoiceSummary {
  const visible = canReadAmount(role, invoice, organizationId);
  return {
    id: invoice.reference,
    ...(isLenderRole(role) ? {
      trackRecord: trackRecordFor(invoice, context), lenderAssigned: invoice.selectedLender === (organizationId ?? role),
    } : {}),
    buyer: invoice.buyerName,
    supplier: visible ? invoice.supplierName : null,
    amount: visible ? { visibility: "visible", money: money(invoice.amountMinor, invoice.currency) } : { visibility: "hidden" },
    currency: invoice.currency,
    termDays: invoice.termDays,
    status: displayStatus(role, invoice.status),
    provenMinimum: provenMinimum(role, invoice, context),
    needsUpdate: needsUpdate(invoice),
  };
}

function chainEntry(event: ChainEventState): ChainEntry {
  const title = (chainEntryTitles as Record<string, string>)[event.kind] ?? event.kind;
  return {
    title,
    description: chainDescriptions[event.kind] ?? title,
    network: event.network === "MIDNIGHT" ? "Midnight" : "Cardano preprod",
    status: event.confirmed ? "Confirmed" : "Pending",
    transactionId: event.txId,
  };
}

function timeline(role: Role, invoice: InvoiceState): TimelineEntry[] {
  const allowPrivate = canReadAmount(role, invoice);
  const entries: TimelineEntry[] = invoice.history.flatMap(({ id, status, at }): TimelineEntry[] => {
    if (role === "buyer" && (status === "DRAFT" || displayStatus(role, status) !== statusLabels[status])) return [];
    if (!allowPrivate && !isListed(status) && !privateTimelineStatuses.includes(status)) return [];
    return [{ kind: "workflow", id: `workflow-${id}`, title: statusLabels[status], at: at.toISOString() }];
  });
  for (const event of invoice.chain) {
    entries.push({ kind: "chain", id: event.txId, at: event.at.toISOString(), chain: chainEntry(event) });
  }
  return entries.sort((left, right) => left.at.localeCompare(right.at));
}

export function fields(invoice: InvoiceState): InvoiceFields {
  return {
    invoiceNumber: invoice.invoiceNumber ?? "",
    amount: money(invoice.amountMinor, invoice.currency),
    termDays: invoice.termDays,
  };
}

function safeInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

/** What the invoice document itself says, as read by the extraction service. */
function extractedFields(invoice: InvoiceState): InvoiceFields {
  const read = invoice.invoiceDocument?.extraction?.fields;
  const currency = read?.currency?.value === "LKR" || read?.currency?.value === "USD" ? read.currency.value : invoice.currency;
  const total = safeInteger(read?.total_minor?.value);
  return {
    invoiceNumber: typeof read?.invoice_number?.value === "string" ? read.invoice_number.value : invoice.invoiceNumber ?? "",
    amount: total === null ? money(invoice.amountMinor, invoice.currency) : { minorUnits: total, currency },
    termDays: safeInteger(read?.terms_days?.value) ?? invoice.termDays,
  };
}

function buyerRecord(reference: string | undefined, amountMinor: bigint | undefined, currency: Currency | undefined,
  invoice: InvoiceState, missing: string): DocumentPreview {
  if (reference === undefined || amountMinor === undefined || currency === undefined) {
    return { name: missing, fields: { invoiceNumber: "", amount: money(0n, invoice.currency), termDays: invoice.termDays } };
  }
  return {
    name: `${reference}.pdf`,
    fields: { invoiceNumber: reference, amount: money(amountMinor, currency), termDays: invoice.termDays },
  };
}

export function documents(invoice: InvoiceState): InvoiceDocuments {
  const po = invoice.purchaseOrder;
  const receipt = po?.deliveryReceipt;
  return {
    invoice: { name: invoice.invoiceDocument?.fileName ?? `${invoice.reference}.pdf`, fields: extractedFields(invoice) },
    purchaseOrder: buyerRecord(po?.reference, po?.amountMinor, po?.currency, invoice, "No purchase order on file"),
    deliveryReceipt: buyerRecord(receipt?.reference, receipt?.amountMinor, receipt?.currency, invoice,
      "No delivery receipt on file"),
    lowConfidence: invoice.invoiceDocument?.lowConfidence ?? [],
  };
}

export function settlement(invoice: InvoiceState): Settlement {
  const payment = invoice.buyerPayment;
  return {
    advancePaid: invoice.advance !== null,
    buyerSubmitted: payment?.slip.result === "match" || payment?.arrivedOn != null,
    lenderConfirmed: payment?.arrivedOn != null,
    balanceSent: invoice.balance !== null,
    closed: invoice.status === "CLOSED",
  };
}

export function paymentInstruction(invoice: InvoiceState): PaymentInstruction | null {
  const payment = invoice.buyerPayment;
  const dueDate = payment?.dueDate ?? invoice.dueDate;
  if (!payment || !payment.bank || !payment.branch || !payment.account || !payment.reference || !dueDate) return null;
  return {
    lender: payment.lenderName,
    bank: payment.bank,
    branch: payment.branch,
    account: payment.account,
    reference: payment.reference,
    amount: money(payment.amountMinor, payment.currency),
    dueDate,
  };
}

function paymentSlip(invoice: InvoiceState): PaymentSlip | null {
  const payment = invoice.buyerPayment;
  if (!payment?.slip.result) return null;
  const { slip } = payment;
  return {
    fileName: slip.fileName ?? "transfer-slip",
    amount: slip.amountMinor === null ? null : money(slip.amountMinor, payment.currency),
    reference: slip.reference,
    result: slip.result ?? "pending",
    reasons: slip.reasons,
    corrected: slip.corrected,
  };
}

function paymentReceipt(invoice: InvoiceState): PaymentReceipt | null {
  const payment = invoice.buyerPayment;
  return payment?.arrivedOn ? { amount: money(payment.amountMinor, payment.currency), arrivalDate: payment.arrivedOn } : null;
}

function offer({ lender, lenderName, advanceBps, feeBps, recourseBps }: InvoiceState["offers"][number]): Offer {
  return { lender, lenderName, advanceBps, feeBps, recourseBps };
}

export function project(role: Role, invoice: InvoiceState, context: ViewContext, organizationId?: string): InvoiceDetail {
  const summary = summarize(role, invoice, context, organizationId);
  const hasAccess = canReadAmount(role, invoice, organizationId);
  const base = {
    ...summary,
    dueDate: hasAccess ? invoice.dueDate : null,
    timeline: timeline(role, invoice),
    // Late payments and penalties are a Stage 3 item; no invoice is marked late yet.
    late: null,
  };

  if (role === "supplier") {
    const detail: SupplierInvoice = {
      ...base,
      viewer: role,
      canDelete: canDeleteBeforePledge(invoice),
      documents: documents(invoice),
      fields: fields(invoice),
      proof: invoice.proofStage,
      proofMinimum: thresholdMoney(invoice.currency),
      offers: invoice.offers.map(offer),
      selectedLender: invoice.selectedLender,
      selectedLenderName: invoice.selectedLenderName,
      settlement: settlement(invoice),
      supplierPenalty: null,
    };
    return detail;
  }
  if (role === "buyer") {
    const detail: BuyerInvoice = {
      ...base,
      viewer: role,
      documents: documents(invoice),
      fields: fields(invoice),
      instruction: paymentInstruction(invoice),
      slip: paymentSlip(invoice),
      confirmedPayment: paymentReceipt(invoice),
    };
    return detail;
  }
  const own = invoice.offers.find(({ lender }) => lender === (organizationId ?? role));
  const detail: LenderInvoice = {
    ...base,
    viewer: role,
    trackRecord: trackRecordFor(invoice, context),
    ownOffer: own ? offer(own) : null,
    canQuote: isListed(invoice.status),
    financing: isSelectedLender(role, invoice, organizationId) ? {
      documents: documents(invoice),
      fields: fields(invoice),
      commitmentVerified: context.openedCommitments.has(invoice.id),
      pledgeConfirmed: pledgeConfirmed(invoice),
      settlement: settlement(invoice),
      payment: paymentInstruction(invoice),
      slip: paymentSlip(invoice),
      receipt: paymentReceipt(invoice),
      lenderPenalty: null,
    } : null,
  };
  return detail;
}

export function ledgerSnapshot(role: Role, invoice: InvoiceState, context: ViewContext, organizationId?: string): LedgerSnapshot {
  const summary = summarize(role, invoice, context, organizationId);
  return {
    reference: invoice.reference,
    supplier: summary.supplier,
    buyer: summary.buyer,
    status: summary.status,
    amount: summary.amount,
    // The route only picks an invoice whose minimum this role can rely on (summary.provenMinimum is set).
    provenMinimum: summary.provenMinimum ?? thresholdMoney(invoice.currency),
    termDays: summary.termDays,
    chain: invoice.chain.map(chainEntry),
  };
}

/** Which stored file a role may download from GET /invoices/:id/documents/:kind. */
export function documentIdFor(role: Role, invoice: InvoiceState, kind: string, organizationId?: string): string | null {
  const selected = isSelectedLender(role, invoice, organizationId);
  if (kind === "slip") return role === "buyer" || selected ? invoice.buyerPayment?.slip.documentId ?? null : null;
  if (!canReadAmount(role, invoice, organizationId)) return null;
  if (kind === "invoice") return invoice.invoiceDocument?.id ?? null;
  if (kind === "purchase-order") return invoice.purchaseOrder?.documentId ?? null;
  if (kind === "delivery-receipt") return invoice.purchaseOrder?.deliveryReceipt?.documentId ?? null;
  return null;
}
