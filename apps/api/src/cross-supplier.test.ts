// One supplier must never read another supplier's private invoice data: not through an invoice number that
// collides on the registry key, and not through a purchase-order reference in its own uploaded file.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { SupplierInvoice } from "./contract.js";
import { demoOrganizations } from "./demo-organizations.js";
import { skipWithoutDatabase } from "./testing/database.js";
import { pdfBytes, signedInAccount, startHarness } from "./testing/harness.js";
import type { Harness } from "./testing/harness.js";

const lkr = (minorUnits: number) => ({ minorUnits, currency: "LKR" as const });
const otherSupplierId = "00000000-0000-4000-8000-0000000000aa";

describe("isolation between suppliers", { skip: skipWithoutDatabase }, () => {
  let h: Harness;
  let other: Record<string, string>;

  /** Uploads a file as the second supplier, addressed to the fixture buyer. */
  async function uploadAsOther(text: string): Promise<string> {
    const form = new FormData();
    form.append("file", new Blob([pdfBytes(text)], { type: "application/pdf" }), "invoice.pdf");
    form.append("buyerId", demoOrganizations.buyer.id);
    const response = await fetch(`${h.url}/invoices?role=supplier`, { method: "POST", body: form, headers: other });
    assert.equal(response.status, 201, await response.clone().text());
    return ((await response.json()) as { id: string }).id;
  }

  async function detailAsOther(id: string): Promise<SupplierInvoice> {
    const response = await fetch(`${h.url}/invoices/${id}?role=supplier`, { headers: other });
    assert.equal(response.status, 200);
    return response.json() as Promise<SupplierInvoice>;
  }

  before(async () => {
    h = await startHarness();
    await h.services.prisma.organization.create({ data: { id: otherSupplierId, name: "Second supplier fixture", role: "SUPPLIER" } });
    other = { cookie: await signedInAccount(h.services.prisma, {
      email: "second-supplier@example.test", role: "SUPPLIER", organizationId: otherSupplierId,
    }) };
  });

  after(async () => {
    await h?.close();
  });

  it("does not match another supplier's purchase order and delivery receipt by reference", async () => {
    // The fake extraction reads the fixture buyer's PO reference from every file, as in the audit finding.
    const own = await h.detail("supplier", await h.sample()) as SupplierInvoice;
    assert.equal(own.documents.purchaseOrder.name, "PO-7781.pdf", "the supplier the order was placed with sees it");

    const id = await uploadAsOther("second supplier invoice");
    const draft = await detailAsOther(id);
    assert.equal(draft.documents.purchaseOrder.name, "No purchase order on file");
    assert.equal(draft.documents.deliveryReceipt.name, "No delivery receipt on file");
    assert.doesNotMatch(JSON.stringify(draft), /PO-7781|GRN-3309|12000000/);
    for (const kind of ["purchase-order", "delivery-receipt"]) {
      const file = await fetch(`${h.url}/invoices/${id}/documents/${kind}?role=supplier`, { headers: other });
      assert.equal(file.status, 404);
    }
  });

  it("refuses an approval that would link another supplier's registered invoice and copy its fields", async () => {
    h.extraction.invoiceNumber = "INV-2026-SHARED";
    try {
      // The fixture supplier's invoice is approved first and registered under (buyer, INV-2026-SHARED).
      const first = await h.sample();
      await h.must("supplier", first, {
        type: "submit-for-review", fields: { invoiceNumber: "INV-2026-SHARED", amount: lkr(15_000_000), termDays: 45 },
      });
      await h.must("buyer", first, { type: "approve", amount: lkr(12_345_600), acceptedTerms: true });

      // The second supplier submits an invoice with the same number to the same buyer.
      const second = await uploadAsOther("same number, different supplier");
      const submit = await fetch(`${h.url}/invoices/${second}/actions?role=supplier`, {
        method: "POST", headers: { "content-type": "application/json", ...other },
        body: JSON.stringify({ type: "submit-for-review", fields: { invoiceNumber: "INV-2026-SHARED", amount: lkr(9_000_000), termDays: 30 } }),
      });
      assert.equal(submit.status, 204);

      const approval = await h.act("buyer", second, { type: "approve", amount: lkr(9_000_000), acceptedTerms: true });
      assert.equal(approval.status, 409);
      assert.deepEqual(await approval.json(), {
        error: "Another supplier has already registered this invoice number with this buyer. Check the invoice number.",
        code: "wrong-status",
      });

      const [one, two] = await Promise.all([first, second].map((reference) =>
        h.services.prisma.invoice.findUniqueOrThrow({ where: { reference } })));
      assert.equal(two.status, "AWAITING_BUYER_REVIEW", "the second invoice is not approved");
      assert.equal(two.salt, null);
      assert.equal(two.commitment, null);
      assert.notEqual(two.amountMinor, one.amountMinor);
      assert.doesNotMatch(JSON.stringify(await detailAsOther(second)), /12345600/, "the first supplier's amount stays private");
    } finally {
      h.extraction.invoiceNumber = "INV-2026-0042";
    }
  });
});
