// The per-role views without a database (the route-level checks are in visibility.test.ts).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { BuyerInvoice, LenderInvoice, SupplierInvoice } from "./contract.js";
import { toInvoiceState } from "./invoice-store.js";
import type { InvoiceState } from "./invoice-store.js";
import { canView, documentIdFor, emptyTrackRecord, project, summarize } from "./views.js";
import type { ViewContext } from "./views.js";

const at = (iso: string) => new Date(iso);

function invoice(overrides: Partial<InvoiceState> = {}): InvoiceState {
  return {
    id: "invoice-1",
    reference: "INV-2026-0042",
    invoiceNumber: "GP-0042",
    status: "AWAITING_BUYER_REVIEW",
    currency: "LKR",
    amountMinor: 12_000_000n,
    termDays: 45,
    dueDate: null,
    supplierId: "00000000-0000-4000-8000-000000000001",
    buyerId: "00000000-0000-4000-8000-000000000002",
    supplierName: "Gampaha Packaging",
    buyerName: "Market Buyer",
    createdAt: at("2026-11-24T09:30:00Z"),
    updatedAt: at("2026-11-24T09:30:00Z"),
    invoiceDocument: { id: "doc-1", fileName: "invoice.pdf", contentType: "application/pdf", extraction: null, lowConfidence: ["amount"] },
    purchaseOrder: {
      reference: "PO-7781", amountMinor: 12_000_000n, currency: "LKR", lineItems: [], documentId: null,
      deliveryReceipt: { reference: "GRN-3309", amountMinor: 12_000_000n, currency: "LKR", lines: [], documentId: null },
    },
    listingId: null,
    offers: [],
    selectedLender: null,
    invoiceKey: null,
    documentHash: null,
    salt: null,
    commitment: null,
    registryState: null,
    proofThresholdId: null,
    proofStage: null,
    advance: null,
    buyerPayment: null,
    balance: null,
    history: [
      { id: "1", status: "DRAFT", at: at("2026-11-24T09:30:00Z") },
      { id: "2", status: "AWAITING_BUYER_REVIEW", at: at("2026-11-24T09:31:00Z") },
    ],
    chain: [],
    ...overrides,
  };
}

const context: ViewContext = { trackRecords: new Map(), verifiedProofs: new Set(), openedCommitments: new Set() };

const offers: InvoiceState["offers"] = [
  { id: "offer-a", lender: "lender-a", lenderName: "Lender A", advanceBps: 7500, feeBps: 250, recourseBps: 5000 },
  { id: "offer-b", lender: "lender-b", lenderName: "Lender B", advanceBps: 7000, feeBps: 300, recourseBps: 5000 },
];

const selected = invoice({
  status: "OFFER_SELECTED",
  listingId: "listing-1",
  offers,
  selectedLender: "lender-a",
  proofStage: "complete",
  dueDate: "2027-01-08",
  history: [
    { id: "1", status: "AVAILABLE", at: at("2026-11-24T10:00:00Z") },
    { id: "2", status: "LISTED", at: at("2026-11-24T10:01:00Z") },
    { id: "3", status: "OFFERS_RECEIVED", at: at("2026-11-24T10:02:00Z") },
    { id: "4", status: "OFFER_SELECTED", at: at("2026-11-24T10:03:00Z") },
  ],
});

describe("summaries", () => {
  it("gives the supplier and buyer the amount in minor units and the term in days", () => {
    for (const role of ["supplier", "buyer"] as const) {
      assert.deepEqual(summarize(role, invoice(), context), {
        id: "INV-2026-0042",
        buyer: "Market Buyer",
        supplier: "Gampaha Packaging",
        amount: { visibility: "visible", money: { minorUnits: 12_000_000, currency: "LKR" } },
        currency: "LKR",
        termDays: 45,
        status: "Awaiting buyer review",
        provenMinimum: null,
        needsUpdate: false,
      });
    }
  });

  it("hides the amount and the supplier from a lender that has not been selected", () => {
    const summary = summarize("lender-a", invoice({ status: "LISTED" }), context);
    assert.deepEqual(summary.amount, { visibility: "hidden" });
    assert.equal(summary.supplier, null);
    assert.equal(summary.lenderAssigned, false);
    assert.deepEqual(summary.trackRecord, emptyTrackRecord);
    assert.doesNotMatch(JSON.stringify(summary), /12000000|Gampaha/);
  });

  it("never tells the buyer that offers exist", () => {
    assert.equal(summarize("buyer", invoice({ status: "OFFERS_RECEIVED" }), context).status, "Listed");
    assert.equal(summarize("buyer", invoice({ status: "OFFER_SELECTED" }), context).status, "Listed");
    assert.equal(summarize("supplier", invoice({ status: "OFFERS_RECEIVED" }), context).status, "Offers received");
  });

  it("shows lenders the proven minimum only when the chains verified it", () => {
    const listed = invoice({ status: "LISTED", proofStage: "complete" });
    assert.equal(summarize("lender-a", listed, context).provenMinimum, null);
    const verified = { ...context, verifiedProofs: new Set([listed.id]) };
    assert.deepEqual(summarize("lender-a", listed, verified).provenMinimum, { minorUnits: 10_000_000, currency: "LKR" });
    assert.deepEqual(summarize("supplier", listed, context).provenMinimum, { minorUnits: 10_000_000, currency: "LKR" });
  });

  it("asks the web app to poll while chain work, a proof or a slip check is still running", () => {
    assert.equal(summarize("supplier", invoice({ proofStage: "local" }), context).needsUpdate, true);
    assert.equal(summarize("supplier", invoice({
      chain: [{ network: "CARDANO", kind: "registered", txId: "a".repeat(64), confirmed: false, at: at("2026-11-24T10:00:00Z") }],
    }), context).needsUpdate, true);
    assert.equal(summarize("supplier", invoice({ proofStage: "complete" }), context).needsUpdate, false);
  });
});

describe("details", () => {
  it("gives the buyer no offers, fees or offer statuses, in the data or the timeline", () => {
    const buyer = project("buyer", selected, context) as BuyerInvoice;
    assert.equal(buyer.status, "Listed");
    assert.deepEqual(buyer.timeline.map((entry) => entry.kind === "workflow" && entry.title), ["Available", "Listed"]);
    assert.doesNotMatch(JSON.stringify(buyer), /feeBps|advanceBps|recourseBps|offers received|offer selected/i);
  });

  it("gives each lender its own offer only, and financing only to the selected lender", () => {
    const a = project("lender-a", selected, { ...context, openedCommitments: new Set([selected.id]) }) as LenderInvoice;
    const b = project("lender-b", selected, context) as LenderInvoice;
    assert.deepEqual(a.ownOffer, { lender: "lender-a", lenderName: "Lender A", advanceBps: 7500, feeBps: 250, recourseBps: 5000 });
    assert.equal(a.financing?.commitmentVerified, true);
    assert.equal(a.dueDate, "2027-01-08");
    assert.deepEqual(b.ownOffer, { lender: "lender-b", lenderName: "Lender B", advanceBps: 7000, feeBps: 300, recourseBps: 5000 });
    assert.equal(b.financing, null);
    assert.equal(b.dueDate, null);
    assert.equal(b.canQuote, false);
    assert.doesNotMatch(JSON.stringify(b), /"advanceBps":7500|12000000|Gampaha|GP-0042/);
  });

  it("gives the supplier every offer, the proof stage and the threshold", () => {
    const supplier = project("supplier", selected, context) as SupplierInvoice;
    assert.equal(supplier.offers.length, 2);
    assert.equal(supplier.selectedLender, "lender-a");
    assert.equal(supplier.proof, "complete");
    assert.deepEqual(supplier.proofMinimum, { minorUnits: 10_000_000, currency: "LKR" });
    assert.deepEqual(supplier.documents.purchaseOrder, {
      name: "PO-7781.pdf", fields: { invoiceNumber: "PO-7781", amount: { minorUnits: 12_000_000, currency: "LKR" }, termDays: 45 },
    });
  });

  it("lets only allowed roles download each kind of document", () => {
    const withSlip = invoice({
      ...selected,
      buyerPayment: {
        id: "payment-1", amountMinor: 12_000_000n, currency: "LKR", sentAt: null, lender: "lender-a", lenderName: "Lender A",
        bank: "Demo Commercial Bank", branch: "Colombo", account: "0042 0000 6901", reference: "INV-0042-01", dueDate: "2027-01-08",
        slip: { documentId: "slip-1", fileName: "slip.pdf", amountMinor: null, reference: null, result: "pending", reasons: [] },
        arrivedOn: null,
      },
    });
    assert.equal(documentIdFor("supplier", withSlip, "invoice"), "doc-1");
    assert.equal(documentIdFor("buyer", withSlip, "invoice"), "doc-1");
    assert.equal(documentIdFor("lender-a", withSlip, "invoice"), "doc-1");
    assert.equal(documentIdFor("lender-b", withSlip, "invoice"), null);
    assert.equal(documentIdFor("lender-a", withSlip, "slip"), "slip-1");
    assert.equal(documentIdFor("buyer", withSlip, "slip"), "slip-1");
    assert.equal(documentIdFor("supplier", withSlip, "slip"), null);
    assert.equal(documentIdFor("lender-b", withSlip, "slip"), null);
  });

  it("lets lenders view only open listings and invoices they quoted on", () => {
    assert.equal(canView("lender-a", invoice({ status: "AVAILABLE" })), false);
    assert.equal(canView("lender-a", invoice({ status: "LISTED" })), true);
    assert.equal(canView("lender-b", { ...selected, offers: offers.slice(0, 1) }), false);
    assert.equal(canView("buyer", invoice({ status: "DRAFT" })), false);
  });
});

describe("toInvoiceState", () => {
  const row = {
    id: "invoice-1", reference: "INV-2026-0042", invoiceNumber: "GP-0042", currency: "LKR", amountMinor: 12_000_000n,
    termDays: 45, dueDate: null, status: "AWAITING_BUYER_REVIEW", supplierId: "s", buyerId: "b", purchaseOrderId: null,
    checkResult: null, createdAt: at("2026-11-24T09:30:00Z"), updatedAt: at("2026-11-24T09:30:00Z"), invoiceKey: null,
    documentHash: null, salt: null, commitment: null, cardanoUtxoRef: null, registryState: null, proofThresholdId: null,
    proofTxId: null, proofStage: null, supplier: { name: "Gampaha Packaging" }, buyer: { name: "Market Buyer" },
    purchaseOrder: null, documents: [], listing: null, payments: [], statusChanges: [], chainEvents: [],
  };

  it("rejects unknown statuses and currencies instead of guessing", () => {
    assert.equal(toInvoiceState(row).status, "AWAITING_BUYER_REVIEW");
    assert.throws(() => toInvoiceState({ ...row, status: "PAID" }), /Unknown invoice status/);
    assert.throws(() => toInvoiceState({ ...row, currency: "EUR" }), /Unsupported currency/);
  });
});
