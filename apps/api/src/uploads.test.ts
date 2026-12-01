import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { HttpError } from "./errors.js";
import { renderTextPdf } from "./pdf.js";
import { acceptDocument } from "./uploads.js";

const bytes = (...values: number[]) => new Uint8Array([...values, 0, 1, 2, 3]);

describe("acceptDocument", () => {
  it("trusts the file's first bytes, not its name", () => {
    assert.equal(acceptDocument("scan.png", bytes(0x25, 0x50, 0x44, 0x46, 0x2d)).contentType, "application/pdf");
    assert.equal(acceptDocument("x.pdf", bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)).contentType, "image/png");
    assert.equal(acceptDocument("x.pdf", bytes(0xff, 0xd8, 0xff, 0xe0)).contentType, "image/jpeg");
    assert.throws(() => acceptDocument("invoice.pdf", new TextEncoder().encode("<html>")),
      (error: unknown) => error instanceof HttpError && error.status === 400);
    assert.throws(() => acceptDocument("empty.pdf", new Uint8Array()), /contains data/);
  });

  it("keeps file names safe for a Content-Disposition header", () => {
    const pdf = bytes(0x25, 0x50, 0x44, 0x46, 0x2d);
    assert.equal(acceptDocument("C:\\scans\\in\"voice\r\n.pdf", pdf).name, "in_voice__.pdf");
    assert.equal(acceptDocument("../../.env", pdf).name, "document.pdf");
    assert.equal(acceptDocument("", pdf).name, "document.pdf");
  });
});

describe("renderTextPdf", () => {
  it("writes a PDF whose cross-reference table points at each object", () => {
    const pdf = new TextDecoder().decode(renderTextPdf("INVOICE", ["Total: LKR 150,000.00 (sample)", "back\\slash"]));
    assert.match(pdf, /^%PDF-1\.4\n/);
    assert.match(pdf, /\(Total: LKR 150,000.00 \\\(sample\\\)\) Tj/);
    const startxref = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(pdf)?.[1]);
    assert.ok(pdf.slice(startxref).startsWith("xref\n0 7\n"));
    const offsets = [...pdf.slice(startxref).matchAll(/^(\d{10}) 00000 n $/gm)].map((match) => Number(match[1]));
    assert.equal(offsets.length, 6);
    offsets.forEach((offset, index) => assert.ok(pdf.slice(offset).startsWith(`${index + 1} 0 obj\n`)));
  });
});
