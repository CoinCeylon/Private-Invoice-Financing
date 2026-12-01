// Fictional demo documents. The buyer's purchase order and delivery receipt are seeded in the database
// (docs/interfaces.md § 5) and matched to an invoice by its PO reference. The sample invoice is what
// "Use sample invoice" uploads: LKR 150,000 against an order and receipt for LKR 120,000, as in the demo story.
import type { Currency, ExtractedField, InvoiceExtraction } from "@invoice-veil/shared";
import { addDays } from "./dates.js";
import type { UploadedFile } from "./extraction.js";
import { renderTextPdf } from "./pdf.js";

const boxes = "Corrugated boxes 40x30x30 cm";

/** Matches `po_reference` on the fictional sample invoices (services/extraction/samples/invoice_0042*). */
export const demoPurchaseOrder = {
  reference: "PO-7781",
  currency: "LKR" as Currency,
  amountMinor: 12_000_000n,
  lineItems: [{ description: boxes, quantity: "4000", unit_price_minor: 3000, amount_minor: 12_000_000 }],
};

export const demoDeliveryReceipt = {
  reference: "GRN-3309",
  currency: "LKR" as Currency,
  amountMinor: 12_000_000n,
  lines: [{ description: boxes, quantity_received: "4000" }],
};

export interface SampleInvoice {
  file: UploadedFile;
  extraction: InvoiceExtraction;
}

function field<T>(value: T | null, confidence: ExtractedField["confidence"], sourceLine: string | null): ExtractedField<T> {
  return { value, confidence, source_line: sourceLine };
}

/** A generated sample invoice and the extraction result it stands for (no call to the extraction service). */
export function sampleInvoice(invoiceNumber: string, issuedOn: string): SampleInvoice {
  const termDays = 45;
  const totalMinor = 15_000_000;
  const dueOn = addDays(issuedOn, termDays);
  const line = {
    number: `Invoice No: ${invoiceNumber}`,
    date: `Invoice Date: ${issuedOn}`,
    po: `PO Reference: ${demoPurchaseOrder.reference}`,
    terms: `Payment Terms: ${termDays} days`,
    due: `Due Date: ${dueOn}`,
    item: `${boxes}   5000 x LKR 30.00   LKR 150,000.00`,
    total: "Total: LKR 150,000.00",
  };
  const bytes = renderTextPdf("INVOICE", [
    "Gampaha Packaging",
    "",
    line.number,
    line.date,
    line.po,
    line.terms,
    line.due,
    "Bill To: Market Buyer",
    "",
    line.item,
    "",
    line.total,
    "",
    "Fictional sample made by invoice-veil for the demo. Not a real invoice.",
  ]);

  return {
    file: { name: `invoice-${invoiceNumber}.pdf`, contentType: "application/pdf", bytes },
    extraction: {
      extractor_version: "sample",
      document: { source: "pdf_text", pages: 1, ocr_confidence: null },
      fields: {
        invoice_number: field(invoiceNumber, "high", line.number),
        invoice_date: field(issuedOn, "high", line.date),
        due_date: field(dueOn, "high", line.due),
        terms_days: field(termDays, "high", line.terms),
        currency: field("LKR", "high", line.total),
        subtotal_minor: field<number>(null, "missing", null),
        tax_minor: field<number>(null, "missing", null),
        total_minor: field(totalMinor, "low", line.total),
        po_reference: field(demoPurchaseOrder.reference, "high", line.po),
        supplier_name: field("Gampaha Packaging", "medium", "Gampaha Packaging"),
        buyer_name: field("Market Buyer", "high", "Bill To: Market Buyer"),
      },
      line_items: [{ description: boxes, quantity: "5000", unit_price_minor: 3000, amount_minor: totalMinor, arithmetic_ok: true }],
      review_reasons: ["The total is higher than the purchase order. Check the amount."],
    },
  };
}

/** A generated bank slip for the web app's "Use matching / mismatched sample" buttons. */
export function demoSlip(matches: boolean, instruction: { amount: string; account: string; reference: string }): UploadedFile {
  const name = matches ? "transfer-matched.pdf" : "transfer-mismatch.pdf";
  const bytes = renderTextPdf("FUNDS TRANSFER", [
    `Transfer Amount: ${instruction.amount}`,
    `Beneficiary Account: ${instruction.account}`,
    `Payment Reference: ${matches ? instruction.reference : "UNRECOGNIZED"}`,
    "",
    "Fictional sample slip made by invoice-veil for the demo.",
  ]);
  return { name, contentType: "application/pdf", bytes };
}
