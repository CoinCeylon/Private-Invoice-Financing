// The whole workflow through the HTTP routes, with the fake chain, a fake extraction service and a throwaway
// database. Mirrors the scenarios in apps/web/src/lib/mock-api.test.ts.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { BuyerInvoice, InvoiceDetail, LenderInvoice, QuoteTerms, SupplierInvoice } from "./contract.js";
import { isoDay } from "./dates.js";
import { skipWithoutDatabase } from "./testing/database.js";
import { fixtureLender, fixturePaymentReference, pdfBytes, startHarness } from "./testing/harness.js";
import type { Harness } from "./testing/harness.js";

const lkr = (minorUnits: number) => ({ minorUnits, currency: "LKR" as const });
const offerA: QuoteTerms = { advanceBps: 7500, feeBps: 250, recourseBps: 5000 };
const offerB: QuoteTerms = { advanceBps: 7000, feeBps: 300, recourseBps: 5000 };

function as<T extends InvoiceDetail>(detail: InvoiceDetail): T {
  return detail as T;
}

async function errorOf(response: Response) {
  return { status: response.status, ...(await response.json()) as { error: string; code: string } };
}

/** Upload, review, approve, prove and list. Returns the reference. */
async function listedInvoice(h: Harness, upload?: () => Promise<string>): Promise<string> {
  const id = upload ? await upload() : await h.sample();
  const invoiceNumber = (await h.detail("supplier", id) as SupplierInvoice).fields.invoiceNumber;
  await h.must("supplier", id, { type: "submit-for-review", fields: { invoiceNumber, amount: lkr(15_000_000), termDays: 45 } });
  await h.must("buyer", id, { type: "approve", amount: lkr(12_000_000), acceptedTerms: true });
  await h.must("supplier", id, { type: "generate-proof" });
  await h.must("supplier", id, { type: "list" });
  return id;
}

async function selectedInvoice(h: Harness, lender: "lender-a" | "lender-b" = "lender-a"): Promise<string> {
  const id = await listedInvoice(h);
  await h.must("lender-a", id, { type: "quote", terms: offerA });
  await h.must("lender-b", id, { type: "quote", terms: offerB });
  await h.must("supplier", id, { type: "select-offer", lender });
  return id;
}

function uploadFile(h: Harness, name = "invoice-scan.pdf", bytes = pdfBytes()) {
  return async () => {
    const response = await h.upload("supplier", { name, type: "application/pdf", bytes });
    assert.equal(response.status, 201);
    return ((await response.json()) as { id: string }).id;
  };
}

describe("invoice workflow over HTTP", { skip: skipWithoutDatabase }, () => {
  let h: Harness;

  before(async () => {
    h = await startHarness();
  });

  after(async () => {
    await h?.close();
  });

  it("answers 404 for the ledger snapshot until an invoice is registered", async () => {
    const response = await h.get("supplier", "/ledger-snapshot");
    assert.equal(response.status, 404);
    assert.equal((await response.json()).code, "not-found");
  });

  it("stores an uploaded invoice, reads it with the extraction service and saves the review", async () => {
    const bytes = pdfBytes("upload test");
    const id = await uploadFile(h, "scan of invoice.pdf", bytes)();
    assert.match(id, /^INV-\d{4}-\d{4}$/);

    const draft = as<SupplierInvoice>(await h.detail("supplier", id));
    assert.equal(draft.status, "Draft");
    assert.deepEqual(draft.fields, { invoiceNumber: "INV-2026-0042", amount: lkr(15_000_000), termDays: 45 });
    assert.equal(draft.documents.invoice.name, "scan of invoice.pdf");
    assert.deepEqual(draft.documents.lowConfidence, ["amount"]);
    assert.deepEqual(draft.documents.purchaseOrder.fields.amount, lkr(12_000_000), "matched to the buyer's PO by reference");
    assert.equal(draft.documents.deliveryReceipt.fields.invoiceNumber, "GRN-3309");

    const file = await h.get("supplier", `/invoices/${id}/documents/invoice`);
    assert.equal(file.status, 200);
    assert.equal(file.headers.get("content-type"), "application/pdf");
    assert.deepEqual(new Uint8Array(await file.arrayBuffer()), bytes);

    assert.equal((await h.get("buyer", `/invoices/${id}`)).status, 404, "a draft is the supplier's alone");
  });

  it("refuses an upload without a file (no generated sample invoices)", async () => {
    assert.deepEqual(await errorOf(await h.upload("supplier")), {
      status: 400, error: "Upload an invoice document.", code: "invalid-input",
    });
  });

  it("refuses uploads from other roles, files that are not documents, and extraction outages", async () => {
    assert.equal((await h.upload("buyer")).status, 403);
    const text = await h.upload("supplier", { name: "notes.pdf", type: "application/pdf", bytes: new TextEncoder().encode("hello") });
    assert.deepEqual(await errorOf(text), { status: 400, error: "Choose a PDF, PNG or JPEG file.", code: "invalid-input" });

    h.extraction.available = false;
    try {
      const down = await h.upload("supplier", { name: "a.pdf", type: "application/pdf", bytes: pdfBytes() });
      assert.equal(down.status, 502);
      assert.equal((await down.json()).code, "extraction-failed");
    } finally {
      h.extraction.available = true;
    }
  });

  it("runs the whole flow from upload to close", async () => {
    const id = await h.sample();
    await h.must("supplier", id, {
      type: "submit-for-review", fields: { invoiceNumber: ` gp-flow-${id.slice(-4)} `, amount: lkr(15_000_000), termDays: 45 },
    });
    assert.equal((await h.detail("buyer", id)).status, "Awaiting buyer review");

    const checksBefore = h.extraction.checks.length;
    await h.must("buyer", id, { type: "approve", amount: lkr(12_000_000), acceptedTerms: true });
    const check = h.extraction.checks.at(checksBefore);
    assert.equal(check?.invoice.total_minor, 15_000_000, "the AI check sees the invoice as submitted");
    assert.equal(check?.purchase_order?.reference, "PO-7781");
    const stored = await h.services.prisma.invoice.findUniqueOrThrow({ where: { reference: id } });
    assert.equal((stored.checkResult as { ok: boolean }).ok, false);
    assert.equal(stored.registryState, "Available");

    const available = as<SupplierInvoice>(await h.detail("supplier", id));
    assert.equal(available.status, "Available");
    assert.deepEqual(available.fields.amount, lkr(12_000_000));
    assert.equal(available.dueDate, isoDay(new Date(Date.now() + 45 * 86_400_000)));
    assert.deepEqual(available.timeline.filter((entry) => entry.kind === "chain").map((entry) => entry.kind === "chain" && entry.chain),
      [{
        title: "Invoice registered", description: "Buyer approval recorded in the invoice registry",
        network: "Cardano preprod", status: "Confirmed", transactionId: available.timeline.find((entry) => entry.kind === "chain")?.id,
      }]);

    await h.must("supplier", id, { type: "generate-proof" });
    const eligible = as<SupplierInvoice>(await h.detail("supplier", id));
    assert.equal(eligible.status, "Eligible");
    assert.equal(eligible.proof, "complete");
    assert.deepEqual(eligible.provenMinimum, lkr(500_000));
    assert.ok(eligible.timeline.some((entry) => entry.kind === "chain" && entry.chain.network === "Midnight"));

    await h.must("supplier", id, { type: "list" });
    await h.must("lender-a", id, { type: "quote", terms: offerA });
    await h.must("lender-b", id, { type: "quote", terms: offerB });
    const offers = as<SupplierInvoice>(await h.detail("supplier", id));
    assert.equal(offers.status, "Offers received");
    assert.deepEqual(offers.offers, [{ ...fixtureLender("lender-a"), ...offerA }, { ...fixtureLender("lender-b"), ...offerB }]);

    await h.must("supplier", id, { type: "select-offer", lender: "lender-a" });
    const review = as<LenderInvoice>(await h.detail("lender-a", id));
    assert.equal(review.financing?.commitmentVerified, true, "the opening check passes");
    assert.equal(review.financing?.pledgeConfirmed, false);

    await h.must("lender-a", id, { type: "sign-pledge" });
    assert.equal(as<LenderInvoice>(await h.detail("lender-a", id)).financing?.pledgeConfirmed, true);
    await h.must("lender-a", id, { type: "send-advance" });
    await h.must("buyer", id, { type: "instruct-payment" });

    const instructed = as<BuyerInvoice>(await h.detail("buyer", id));
    assert.deepEqual(instructed.instruction, {
      lender: fixtureLender("lender-a").lenderName, bank: "Demo Commercial Bank", branch: "Colombo", account: "0042 0000 6901",
      reference: fixturePaymentReference(id, "lender-a"), amount: lkr(12_000_000), dueDate: available.dueDate,
    });

    assert.equal((await h.uploadSlip(id, "transfer-mismatch.pdf")).status, 204);
    const mismatch = as<BuyerInvoice>(await h.detail("buyer", id));
    assert.equal(mismatch.status, "Slip uploaded");
    assert.equal(mismatch.slip?.result, "mismatch");
    assert.equal(mismatch.slip?.fileName, "transfer-mismatch.pdf");

    // A real slip: multipart with the action as a JSON string field and the file.
    const form = new FormData();
    form.append("action", JSON.stringify({ type: "upload-slip", source: { kind: "upload" } }));
    form.append("file", new Blob([pdfBytes("slip")], { type: "application/pdf" }), "transfer-ok.pdf");
    const slip = await fetch(`${h.url}/invoices/${id}/actions?role=buyer`, {
      method: "POST", body: form, headers: h.headers("buyer"),
    });
    await h.services.jobs.idle();
    assert.equal(slip.status, 204);
    assert.deepEqual(h.extraction.slips.at(-1), {
      amount_minor: 12_000_000, currency: "LKR", destination_account: "0042 0000 6901", reference: fixturePaymentReference(id, "lender-a"),
    });
    const paid = as<BuyerInvoice>(await h.detail("buyer", id));
    assert.equal(paid.status, "Paid by buyer – awaiting lender");
    assert.deepEqual(paid.slip, {
      fileName: "transfer-ok.pdf", amount: lkr(12_000_000), reference: fixturePaymentReference(id, "lender-a"), result: "match", reasons: [],
    });

    await h.must("lender-a", id, {
      type: "confirm-payment", receipt: { amount: lkr(12_000_000), arrivalDate: isoDay(new Date()) },
    });
    await h.must("lender-a", id, { type: "send-balance" });

    const closed = as<SupplierInvoice>(await h.detail("supplier", id));
    assert.equal(closed.status, "Closed");
    assert.deepEqual(closed.settlement, {
      advancePaid: true, buyerSubmitted: true, lenderConfirmed: true, balanceSent: true, closed: true,
    });
    const payments = await h.services.prisma.payment.findMany({ where: { invoice: { reference: id } }, orderBy: { createdAt: "asc" } });
    assert.deepEqual(payments.map(({ kind, amountMinor }) => [kind, amountMinor]), [
      ["ADVANCE", 9_000_000n], ["BUYER_PAYMENT", 12_000_000n], ["BALANCE", 2_700_000n],
    ]);
    assert.deepEqual(as<BuyerInvoice>(await h.detail("buyer", id)).confirmedPayment,
      { amount: lkr(12_000_000), arrivalDate: isoDay(new Date()) });

    const snapshot = await (await h.get("buyer", "/ledger-snapshot")).json();
    assert.equal(snapshot.reference, id);
    assert.deepEqual(snapshot.chain.map((entry: { title: string; status: string }) => `${entry.title}: ${entry.status}`), [
      "Invoice registered: Confirmed", "Minimum value proof: Confirmed", "Pledge recorded: Confirmed", "Invoice closed: Confirmed",
    ]);
  });

  it("refuses actions from the wrong role or in the wrong status, with the mock's messages", async () => {
    const id = await listedInvoice(h);
    assert.deepEqual(await errorOf(await h.act("buyer", id, { type: "generate-proof" })), {
      status: 403, error: "A proof can only be started once for an approved invoice.", code: "forbidden",
    });
    assert.deepEqual(await errorOf(await h.act("supplier", id, { type: "list" })), {
      status: 409, error: "The proof must be confirmed before listing.", code: "wrong-status",
    });
    assert.deepEqual(await errorOf(await h.act("lender-a", id, { type: "quote", terms: { advanceBps: 9000, feeBps: 2000, recourseBps: 0 } })), {
      status: 400, error: "Enter valid quote percentages. Advance and fee together cannot exceed 100%.", code: "invalid-input",
    });
    assert.deepEqual(await errorOf(await h.act("supplier", id, { type: "select-offer", lender: "lender-a" })), {
      status: 409, error: "This offer is no longer available for selection.", code: "wrong-status",
    });

    const bad = await fetch(`${h.url}/invoices/${id}/actions?role=supplier`, {
      method: "POST", headers: { "content-type": "application/json", ...h.headers("supplier") },
      body: JSON.stringify({ type: "dance" }),
    });
    assert.deepEqual(await errorOf(bad), { status: 400, error: "Unknown action.", code: "invalid-input" });
    const noRole = await fetch(`${h.url}/invoices/${id}`, { headers: h.headers("supplier") });
    assert.equal((await errorOf(noRole)).code, "invalid-input");
    assert.equal((await h.act("lender-a", "INV-2026-9999", { type: "list" })).status, 404);

    const draft = await h.sample();
    assert.deepEqual(await errorOf(await h.act("lender-a", draft, { type: "quote", terms: offerA })), {
      status: 404, error: "This invoice is unavailable.", code: "not-found",
    });
    await h.must("supplier", draft, { type: "submit-for-review", fields: { invoiceNumber: `GP-x-${draft}`, amount: lkr(9_000_000), termDays: 30 } });
    assert.deepEqual(await errorOf(await h.act("buyer", draft, { type: "approve", amount: lkr(9_000_000), acceptedTerms: false })), {
      status: 400, error: "Accept the late-payment terms before signing.", code: "invalid-input",
    });
    // An LKR amount below the LKR 5,000 proof minimum is refused at approval, before any proof can start.
    assert.deepEqual(await errorOf(await h.act("buyer", draft, { type: "approve", amount: lkr(400_000), acceptedTerms: true })), {
      status: 400, error: "Enter an invoice amount from LKR 5,000.00 to LKR 100,000,000.00.", code: "invalid-input",
    });
  });

  it("lets only one offer be selected when two selections race", async () => {
    const id = await listedInvoice(h);
    await h.must("lender-a", id, { type: "quote", terms: offerA });
    await h.must("lender-b", id, { type: "quote", terms: offerB });
    const results = await Promise.all([
      h.act("supplier", id, { type: "select-offer", lender: "lender-a" }),
      h.act("supplier", id, { type: "select-offer", lender: "lender-b" }),
    ]);
    assert.deepEqual(results.map(({ status }) => status).sort(), [204, 409]);
    const listing = await h.services.prisma.listing.findFirstOrThrow({ where: { invoice: { reference: id } } });
    assert.ok(listing.selectedOfferId);
  });

  it("approves once when two approvals race, keeping the record in step with Cardano", async () => {
    const id = await h.sample();
    await h.must("supplier", id, {
      type: "submit-for-review", fields: { invoiceNumber: `GP-RACE-${id.slice(-4)}`, amount: lkr(15_000_000), termDays: 45 },
    });
    const approval = { type: "approve" as const, amount: lkr(12_000_000), acceptedTerms: true };
    const results = await Promise.all([h.act("buyer", id, approval), h.act("buyer", id, approval)]);
    assert.deepEqual(results.map(({ status }) => status).sort(), [204, 409]);

    const stored = await h.services.prisma.invoice.findUniqueOrThrow({ where: { reference: id }, include: { versions: true } });
    const entry = await h.services.chain.registry.getEntry(stored.invoiceKey as string);
    assert.equal(stored.status, "AVAILABLE");
    assert.equal(entry?.commitment, stored.commitment);
    assert.deepEqual(stored.versions.map(({ version, commitment, salt }) => [version, commitment, salt]),
      [[0, stored.commitment, stored.salt]]);
  });

  it("waits for the slip check before the lender can confirm, and only the selected lender may confirm", async () => {
    const id = await selectedInvoice(h, "lender-b");
    await h.must("lender-b", id, { type: "sign-pledge" });
    await h.must("lender-b", id, { type: "send-advance" });
    await h.must("buyer", id, { type: "instruct-payment" });
    const instruction = as<BuyerInvoice>(await h.detail("buyer", id)).instruction;
    assert.equal(instruction?.lender, fixtureLender("lender-b").lenderName, "the buyer pays whoever Cardano records");
    assert.equal(instruction?.reference, fixturePaymentReference(id, "lender-b"));

    const receipt = { amount: lkr(12_000_000), arrivalDate: isoDay(new Date()) };
    assert.equal((await h.act("lender-a", id, { type: "confirm-payment", receipt })).status, 403);
    assert.deepEqual(await errorOf(await h.act("lender-b", id, { type: "confirm-payment", receipt: { ...receipt, amount: lkr(11_000_000) } })), {
      status: 400, error: "The amount received must match the payment instruction.", code: "invalid-input",
    });
    assert.equal((await h.act("lender-b", id, { type: "send-balance" })).status, 409);
    await h.must("lender-b", id, { type: "report-not-received" });
    assert.equal((await h.detail("lender-b", id)).status, "Disputed");
    await h.must("lender-b", id, { type: "confirm-payment", receipt });
    assert.equal((await h.detail("supplier", id)).status, "Payment confirmed");
  });

  it("refuses a second pledge of a re-uploaded invoice on Cardano (already financed)", async () => {
    const bytes = pdfBytes("the same paper invoice");
    h.extraction.invoiceNumber = "INV-2026-DOUBLE";
    try {
      const first = await listedInvoice(h, uploadFile(h, "invoice.pdf", bytes));
      await h.must("lender-a", first, { type: "quote", terms: offerA });
      await h.must("supplier", first, { type: "select-offer", lender: "lender-a" });
      await h.must("lender-a", first, { type: "sign-pledge" });

      // Same buyer and invoice number, so the same invoice key: approval links it to the existing entry.
      const second = await listedInvoice(h, uploadFile(h, "invoice-again.pdf", bytes));
      const [one, two] = await Promise.all([first, second].map((reference) =>
        h.services.prisma.invoice.findUniqueOrThrow({ where: { reference } })));
      assert.equal(two.invoiceKey, one.invoiceKey);
      assert.equal(two.commitment, one.commitment);
      assert.equal(two.registryState, "Pledged");

      await h.must("lender-b", second, { type: "quote", terms: offerB });
      assert.equal((await h.detail("lender-b", second)).provenMinimum, null, "Cardano no longer shows it as available");
      await h.must("supplier", second, { type: "select-offer", lender: "lender-b" });
      assert.equal(as<LenderInvoice>(await h.detail("lender-b", second)).financing?.commitmentVerified, true);

      assert.deepEqual(await errorOf(await h.act("lender-b", second, { type: "sign-pledge" })), {
        status: 409, error: "Cardano rejected the pledge because this invoice is already financed.", code: "already-financed",
      });
      assert.equal((await h.detail("supplier", second)).status, "Offer selected");
    } finally {
      h.extraction.invoiceNumber = "INV-2026-0042";
    }
  });

  it("builds the buyer track record lenders see from payment history", async () => {
    const id = await listedInvoice(h);
    const { prisma } = h.services;
    const buyerId = "00000000-0000-4000-8000-000000000002";
    const supplierId = "00000000-0000-4000-8000-000000000001";
    const baseline = (await h.list("lender-a")).find((summary) => summary.id === id)?.trackRecord;
    assert.ok(baseline);

    // One more payment, five days late.
    const past = await prisma.invoice.create({
      data: {
        reference: "INV-2025-0001", invoiceNumber: "GP-OLD-1", currency: "LKR", amountMinor: 5_000_000n, termDays: 30,
        dueDate: new Date("2026-10-01T00:00:00Z"), status: "CLOSED", supplierId, buyerId,
      },
    });
    await prisma.payment.create({
      data: {
        invoiceId: past.id, kind: "BUYER_PAYMENT", fromId: buyerId, toId: supplierId, amountMinor: 5_000_000n,
        currency: "LKR", dueDate: new Date("2026-10-01T00:00:00Z"), arrivedOn: new Date("2026-10-06T00:00:00Z"),
      },
    });
    const record = (await h.list("lender-a")).find((summary) => summary.id === id)?.trackRecord;
    assert.equal(record?.invoicesPaid, baseline.invoicesPaid + 1);
    assert.ok((record?.onTimeBps ?? 10_000) < 10_000);
    assert.ok((record?.averageDaysLate ?? 0) > 0);
    assert.deepEqual(as<LenderInvoice>(await h.detail("lender-b", id)).trackRecord, record);
  });
});
