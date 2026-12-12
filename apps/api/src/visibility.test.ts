// Privacy is the product: these check what each role can read through every route (docs/interfaces.md § 6).
// - the buyer never sees offers or fees;
// - a lender sees only its own offer; Lender B never sees Lender A's offer or the documents;
// - amounts, supplier name and documents go only to the selected lender (from Offer selected).
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { documentKinds } from "@invoice-veil/shared";
import type { InvoiceDetail, LenderInvoice, QuoteTerms, Role } from "./contract.js";
import { isoDay } from "./dates.js";
import { skipWithoutDatabase } from "./testing/database.js";
import { fixtureLender, fixturePaymentReference, startHarness } from "./testing/harness.js";
import type { Harness } from "./testing/harness.js";

const lkr = (minorUnits: number) => ({ minorUnits, currency: "LKR" as const });
// Distinctive numbers, so a leak shows up in a plain text search of the JSON.
const offerA: QuoteTerms = { advanceBps: 7531, feeBps: 247, recourseBps: 4973 };
const offerB: QuoteTerms = { advanceBps: 7012, feeBps: 311, recourseBps: 5021 };
const feeOrOffer = /feeBps|advanceBps|recourseBps|offers received|offer selected/i;
const offerTermsOfA = /"advanceBps":7531|"feeBps":247|"recourseBps":4973/;
const offerTermsOfB = /"advanceBps":7012|"feeBps":311|"recourseBps":5021/;
const privateDetails = /"minorUnits":12000000|"minorUnits":15000000|Supplier test fixture|GP-PRIVATE-1|0042 0000 6901/;

describe("what each role can see", { skip: skipWithoutDatabase }, () => {
  let h: Harness;
  let id: string;

  async function everything(role: Role): Promise<string> {
    const [list, detail, snapshot] = await Promise.all([
      h.get(role, "/invoices").then((response) => response.text()),
      h.get(role, `/invoices/${id}`).then((response) => response.text()),
      h.get(role, "/ledger-snapshot").then((response) => response.text()),
    ]);
    return `${list}\n${detail}\n${snapshot}`;
  }

  before(async () => {
    h = await startHarness();
    id = await h.sample();
    await h.must("supplier", id, { type: "submit-for-review", fields: { invoiceNumber: "GP-PRIVATE-1", amount: lkr(15_000_000), termDays: 45 } });
  });

  after(async () => {
    await h?.close();
  });

  it("keeps drafts with the supplier and shows lenders nothing before the listing", async () => {
    const draft = await h.sample();
    assert.equal((await h.get("buyer", `/invoices/${draft}`)).status, 404);
    assert.ok(!(await h.list("buyer")).some((summary) => summary.id === draft));
    assert.ok((await h.list("buyer")).some((summary) => summary.id === id), "submitted for review: the buyer sees it");

    for (const lender of ["lender-a", "lender-b"] as const) {
      assert.deepEqual(await h.list(lender), []);
      assert.equal((await h.get(lender, `/invoices/${id}`)).status, 404);
      for (const kind of documentKinds) {
        assert.equal((await h.get(lender, `/invoices/${id}/documents/${kind}`)).status, 404);
      }
    }
  });

  it("shows an open listing to every lender without the amount, supplier or documents", async () => {
    await h.must("buyer", id, { type: "approve", amount: lkr(12_000_000), acceptedTerms: true });
    await h.must("supplier", id, { type: "generate-proof" });
    await h.must("supplier", id, { type: "list" });

    for (const lender of ["lender-a", "lender-b"] as const) {
      const detail = await h.detail(lender, id) as LenderInvoice;
      assert.equal(detail.status, "Listed");
      assert.deepEqual(detail.amount, { visibility: "hidden" });
      assert.equal(detail.supplier, null);
      assert.equal(detail.dueDate, null);
      assert.equal(detail.financing, null);
      assert.equal(detail.canQuote, true);
      assert.deepEqual(detail.provenMinimum, lkr(10_000_000), "proof verified on Midnight, entry Available on Cardano");
      assert.doesNotMatch(JSON.stringify(detail), privateDetails);
      assert.equal((await h.get(lender, `/invoices/${id}/documents/invoice`)).status, 404);
    }
  });

  it("seals offers: the buyer never sees offers or fees, and each lender sees only its own", async () => {
    await h.must("lender-a", id, { type: "quote", terms: offerA });
    await h.must("lender-b", id, { type: "quote", terms: offerB });

    const buyer = await h.detail("buyer", id);
    assert.equal(buyer.status, "Listed", "the buyer is not told that offers exist");
    assert.doesNotMatch(await everything("buyer"), feeOrOffer);

    const a = await h.detail("lender-a", id) as LenderInvoice;
    const b = await h.detail("lender-b", id) as LenderInvoice;
    assert.deepEqual(a.ownOffer, { ...fixtureLender("lender-a"), ...offerA });
    assert.deepEqual(b.ownOffer, { ...fixtureLender("lender-b"), ...offerB });
    assert.doesNotMatch(await everything("lender-b"), offerTermsOfA);
    assert.doesNotMatch(await everything("lender-a"), offerTermsOfB);

    const supplier = await h.detail("supplier", id);
    assert.equal(supplier.viewer === "supplier" && supplier.offers.length, 2, "the supplier compares both");
  });

  it("discloses amount, supplier and documents only to the selected lender, from Offer selected", async () => {
    await h.must("supplier", id, { type: "select-offer", lender: "lender-a" });

    const a = await h.detail("lender-a", id) as LenderInvoice;
    assert.deepEqual(a.amount, { visibility: "visible", money: lkr(12_000_000) });
    assert.equal(a.supplier, "Supplier test fixture");
    assert.ok(a.financing);
    assert.equal(a.financing.documents.invoice.fields.invoiceNumber, h.extraction.invoiceNumber);
    assert.equal((await h.get("lender-a", `/invoices/${id}/documents/invoice`)).status, 200);

    const b = await h.detail("lender-b", id) as LenderInvoice;
    assert.equal(b.status, "Offer selected");
    assert.deepEqual(b.amount, { visibility: "hidden" });
    assert.equal(b.supplier, null);
    assert.equal(b.financing, null);
    assert.equal(b.canQuote, false);
    for (const kind of documentKinds) {
      assert.equal((await h.get("lender-b", `/invoices/${id}/documents/${kind}`)).status, 404, kind);
    }
    const seenByB = await everything("lender-b");
    assert.doesNotMatch(seenByB, offerTermsOfA);
    assert.doesNotMatch(seenByB, privateDetails);

    assert.doesNotMatch(await everything("buyer"), feeOrOffer);
    assert.equal((await h.detail("buyer", id)).status, "Listed");
  });

  it("keeps payment details between the buyer and the recorded lender", async () => {
    await h.must("lender-a", id, { type: "sign-pledge" });
    await h.must("lender-a", id, { type: "send-advance" });
    await h.must("buyer", id, { type: "instruct-payment" });
    assert.equal((await h.uploadSlip(id, "transfer-matched.pdf")).status, 204);

    const a = await h.detail("lender-a", id) as LenderInvoice;
    assert.equal(a.financing?.payment?.lender, fixtureLender("lender-a").lenderName);
    assert.equal(a.financing?.slip?.result, "match");
    assert.equal((await h.get("lender-a", `/invoices/${id}/documents/slip`)).status, 200);
    assert.equal((await h.get("buyer", `/invoices/${id}/documents/slip`)).status, 200);
    assert.equal((await h.get("supplier", `/invoices/${id}/documents/slip`)).status, 404);

    const b = await h.detail("lender-b", id) as LenderInvoice;
    assert.equal(b.provenMinimum, null, "pledged to another lender: no longer verified for Lender B");
    const seenByB = await everything("lender-b");
    assert.doesNotMatch(seenByB, privateDetails);
    assert.ok(!seenByB.includes(fixturePaymentReference(id, "lender-a")) && !seenByB.includes("transfer-matched"), "no payment details");

    const buyer = await h.detail("buyer", id);
    assert.doesNotMatch(JSON.stringify(buyer), feeOrOffer);
    assert.equal(buyer.viewer === "buyer" && buyer.instruction?.amount.minorUnits, 12_000_000, "the full amount, no fee");
  });

  it("hides the invoice from a lender that never quoted, even after it is financed", async () => {
    const other = await h.sample();
    await h.must("supplier", other, { type: "submit-for-review", fields: { invoiceNumber: "GP-PRIVATE-2", amount: lkr(15_000_000), termDays: 45 } });
    await h.must("buyer", other, { type: "approve", amount: lkr(12_000_000), acceptedTerms: true });
    await h.must("supplier", other, { type: "generate-proof" });
    await h.must("supplier", other, { type: "list" });
    await h.must("lender-a", other, { type: "quote", terms: offerA });
    assert.ok((await h.list("lender-b")).some((summary) => summary.id === other), "open listing: visible");

    await h.must("supplier", other, { type: "select-offer", lender: "lender-a" });
    assert.ok(!(await h.list("lender-b")).some((summary) => summary.id === other));
    assert.equal((await h.get("lender-b", `/invoices/${other}`)).status, 404);
    const action = await h.act("lender-b", other, { type: "confirm-payment", receipt: { amount: lkr(1), arrivalDate: isoDay(new Date()) } });
    assert.equal(action.status, 404, "404, not 403: the role must not learn the invoice exists");
  });

  it("agrees between the list filter and the detail rules for every role", async () => {
    for (const role of ["supplier", "buyer", "lender-a", "lender-b"] as const) {
      const listed = new Set((await h.list(role)).map((summary) => summary.id));
      const all = await h.services.prisma.invoice.findMany({ select: { reference: true } });
      for (const { reference } of all) {
        const response = await h.get(role, `/invoices/${reference}`);
        assert.equal(response.status === 200, listed.has(reference), `${role} ${reference}`);
        if (response.status === 200) assert.equal(((await response.json()) as InvoiceDetail).id, reference);
      }
    }
  });
});
