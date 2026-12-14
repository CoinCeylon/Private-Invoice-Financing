// The response and request shapes of the web app's InvoiceVeilApi (apps/web/src/lib/api.ts), which is frozen
// (docs/interfaces.md D8). Mirrored here because the API cannot import the web app's source. Keep in step with
// that file: the web app's http-api tests and this API's route tests both check these shapes.
import type { Currency, Money, StatusLabel } from "@invoice-veil/shared";
import type { DemoRole } from "./demo-organizations.js";

export type Role = DemoRole;
export type LenderRole = Extract<Role, "lender-a" | "lender-b">;
export type InvoiceStatus = StatusLabel;
export type Network = "Midnight" | "Cardano preprod";

export interface ChainEntry {
  title: string;
  description: string;
  network: Network;
  status: "Pending" | "Confirmed";
  transactionId: string;
}

export type VisibleAmount = { visibility: "hidden" } | { visibility: "visible"; money: Money };

export interface LedgerSnapshot {
  reference: string;
  supplier: string | null;
  buyer: string;
  status: InvoiceStatus;
  amount: VisibleAmount;
  provenMinimum: Money;
  termDays: number;
  chain: ChainEntry[];
}

export interface QuoteTerms {
  advanceBps: number;
  feeBps: number;
  recourseBps: number;
}

export interface Offer extends QuoteTerms {
  lender: LenderRole;
  lenderName?: string;
}

export interface InvoiceFields {
  invoiceNumber: string;
  amount: Money;
  termDays: number;
}

/** The web type also has `file?: File`; http-api.ts attaches it from the document route. */
export interface DocumentPreview {
  name: string;
  fields: InvoiceFields;
}

export type ReviewField = "invoiceNumber" | "amount" | "termDays";

export interface InvoiceDocuments {
  invoice: DocumentPreview;
  purchaseOrder: DocumentPreview;
  deliveryReceipt: DocumentPreview;
  lowConfidence: ReviewField[];
}

export interface BuyerTrackRecord {
  invoicesPaid: number;
  onTimeBps: number;
  averageDaysLate: number;
  defaults: number;
}

export type TimelineEntry =
  | { kind: "workflow"; id: string; title: InvoiceStatus; at: string }
  | { kind: "chain"; id: string; at: string; chain: ChainEntry };

export type ProofStage = "syncing" | "commitment" | "local" | "chain" | "complete";

export interface LatePayment {
  days: number;
  penalty: Money;
}

export interface PaymentInstruction {
  lender: string;
  bank: string;
  branch: string;
  account: string;
  reference: string;
  amount: Money;
  dueDate: string;
}

export interface PaymentSlip {
  fileName: string;
  amount: Money | null;
  reference: string | null;
  result: "pending" | "match" | "mismatch";
  reasons: string[];
  corrected: boolean;
}

export interface PaymentReceipt {
  amount: Money;
  arrivalDate: string;
}

export interface Settlement {
  advancePaid: boolean;
  buyerSubmitted: boolean;
  lenderConfirmed: boolean;
  balanceSent: boolean;
  closed: boolean;
}

export interface InvoiceSummary {
  id: string;
  buyer: string;
  supplier: string | null;
  amount: VisibleAmount;
  currency: Currency;
  termDays: number;
  status: InvoiceStatus;
  provenMinimum: Money | null;
  needsUpdate: boolean;
  trackRecord?: BuyerTrackRecord;
  lenderAssigned?: boolean;
}

interface InvoiceDetailBase extends InvoiceSummary {
  timeline: TimelineEntry[];
  dueDate: string | null;
  late: LatePayment | null;
}

export interface SupplierInvoice extends InvoiceDetailBase {
  viewer: "supplier";
  canDelete: boolean;
  documents: InvoiceDocuments;
  fields: InvoiceFields;
  proof: ProofStage | null;
  proofMinimum: Money;
  offers: Offer[];
  selectedLender: LenderRole | null;
  selectedLenderName?: string | null;
  settlement: Settlement;
  supplierPenalty: Money | null;
}

export interface BuyerInvoice extends InvoiceDetailBase {
  viewer: "buyer";
  documents: InvoiceDocuments;
  fields: InvoiceFields;
  instruction: PaymentInstruction | null;
  slip: PaymentSlip | null;
  confirmedPayment: PaymentReceipt | null;
}

export interface LenderFinancing {
  documents: InvoiceDocuments;
  fields: InvoiceFields;
  commitmentVerified: boolean;
  pledgeConfirmed: boolean;
  settlement: Settlement;
  payment: PaymentInstruction | null;
  slip: PaymentSlip | null;
  receipt: PaymentReceipt | null;
  lenderPenalty: Money | null;
}

export interface LenderInvoice extends InvoiceDetailBase {
  viewer: LenderRole;
  trackRecord: BuyerTrackRecord;
  ownOffer: Offer | null;
  canQuote: boolean;
  financing: LenderFinancing | null;
}

export type InvoiceDetail = SupplierInvoice | BuyerInvoice | LenderInvoice;

/** On the wire a slip upload carries no File: the bytes come as the multipart `file` field. */
export type SlipSource = { kind: "upload" } | { kind: "demo"; matches: boolean };

export interface CardanoAuthorization {
  intentId: string;
  witnessSets: string[];
}

export type InvoiceAction =
  | { type: "submit-for-review"; fields: InvoiceFields }
  | { type: "approve"; amount: Money; acceptedTerms: boolean; cardano?: CardanoAuthorization }
  | { type: "generate-proof" }
  | { type: "list" }
  | { type: "quote"; terms: QuoteTerms }
  | { type: "select-offer"; lender: string }
  | { type: "sign-pledge"; cardano?: CardanoAuthorization }
  | { type: "send-advance" }
  | { type: "instruct-payment" }
  | { type: "upload-slip"; source: SlipSource }
  | { type: "correct-slip"; amount: Money; reference: string }
  | { type: "confirm-payment"; receipt: PaymentReceipt }
  | { type: "report-not-received" }
  | { type: "send-balance"; cardano?: CardanoAuthorization };

export function isLenderRole(role: Role): role is LenderRole {
  return role === "lender-a" || role === "lender-b";
}
