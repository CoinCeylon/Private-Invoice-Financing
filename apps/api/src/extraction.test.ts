import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { createExtractionClient, ExtractionError, extractionRouter } from "./extraction.js";

type Handler = (req: IncomingMessage, body: Buffer, res: ServerResponse) => void;

function listen(server: Server): Promise<string> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
  });
}

function reply(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}

function upload(fileName = "invoice_0042.pdf"): FormData {
  const form = new FormData();
  form.append("file", new Blob(["%PDF-1.3 fictional invoice"], { type: "application/pdf" }), fileName);
  return form;
}

describe("POST /extract/invoice", () => {
  let handle: Handler;
  let received: { contentType?: string; body: string } | null;
  let extraction: Server;
  let api: Server;
  let apiUrl: string;

  before(async () => {
    extraction = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => handle(req, Buffer.concat(chunks), res));
    });
    const extractionUrl = await listen(extraction);

    const app = express();
    app.use(express.json());
    app.use(extractionRouter(extractionUrl));
    api = createServer(app);
    apiUrl = await listen(api);
  });

  after(() => {
    api.close();
    extraction.close();
  });

  beforeEach(() => {
    received = null;
    handle = (req, body, res) => {
      received = { contentType: req.headers["content-type"], body: body.toString() };
      reply(res, 200, { extractor_version: "test", fields: { invoice_number: { value: "INV-2026-0042" } } });
    };
  });

  it("forwards the supplier's file unchanged and returns the extraction result", async () => {
    const response = await fetch(`${apiUrl}/extract/invoice?role=supplier`, { method: "POST", body: upload() });

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      extractor_version: "test", fields: { invoice_number: { value: "INV-2026-0042" } },
    });
    assert.match(received?.contentType ?? "", /^multipart\/form-data; boundary=/);
    assert.match(received?.body ?? "", /filename="invoice_0042.pdf"/);
    assert.match(received?.body ?? "", /%PDF-1.3 fictional invoice/);
  });

  it("lets only the supplier upload an invoice", async () => {
    const buyer = await fetch(`${apiUrl}/extract/invoice?role=buyer`, { method: "POST", body: upload() });
    assert.equal(buyer.status, 403);
    const nobody = await fetch(`${apiUrl}/extract/invoice?role=nobody`, { method: "POST", body: upload() });
    assert.equal(nobody.status, 400);
    assert.equal(received, null);
  });

  it("rejects uploads that are not multipart or are too large before calling the service", async () => {
    const json = await fetch(`${apiUrl}/extract/invoice?role=supplier`, {
      method: "POST", headers: { "content-type": "application/json" }, body: "{}",
    });
    assert.equal(json.status, 415);

    const big = new FormData();
    big.append("file", new Blob([new Uint8Array(11 * 1024 * 1024)]), "huge.pdf");
    const tooLarge = await fetch(`${apiUrl}/extract/invoice?role=supplier`, { method: "POST", body: big });
    assert.equal(tooLarge.status, 413);
    assert.deepEqual(await tooLarge.json(), { error: "File is larger than 10 MB." });
    assert.equal(received, null);
  });

  it("passes on the service's reason when it cannot read the document", async () => {
    handle = (_req, _body, res) => reply(res, 422, { detail: "No readable text found." });
    const response = await fetch(`${apiUrl}/extract/invoice?role=supplier`, { method: "POST", body: upload() });
    assert.equal(response.status, 422);
    assert.deepEqual(await response.json(), { error: "No readable text found." });
  });

  it("answers 502 without internal details when the service fails", async () => {
    handle = (_req, _body, res) => reply(res, 500, { detail: "Traceback: secret internals" });
    const response = await fetch(`${apiUrl}/extract/invoice?role=supplier`, { method: "POST", body: upload() });
    assert.equal(response.status, 502);
    assert.doesNotMatch(JSON.stringify(await response.json()), /Traceback/);
  });
});

describe("POST /extract/invoice with the service down", () => {
  it("answers 502", async () => {
    const app = express();
    app.use(extractionRouter("http://127.0.0.1:9"));
    const api = createServer(app);
    const apiUrl = await listen(api);
    try {
      const response = await fetch(`${apiUrl}/extract/invoice?role=supplier`, { method: "POST", body: upload() });
      assert.equal(response.status, 502);
      assert.match((await response.json()).error, /unavailable/);
    } finally {
      api.close();
    }
  });
});

describe("extraction client", () => {
  let handle: Handler;
  let received: { path?: string; contentType?: string; body: string } | null;
  let service: Server;
  let url: string;
  const file = { name: "slip.png", contentType: "image/png", bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) };

  before(async () => {
    service = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => handle(req, Buffer.concat(chunks), res));
    });
    url = await listen(service);
  });

  after(() => {
    service.close();
  });

  beforeEach(() => {
    received = null;
    handle = (req, body, res) => {
      received = { path: req.url, contentType: req.headers["content-type"], body: body.toString() };
      reply(res, 200, { ok: true, discrepancies: [] });
    };
  });

  it("sends the slip with the payment instruction as a JSON string field", async () => {
    const instruction = { amount_minor: 12_000_000, currency: "LKR" as const, destination_account: "0042 0000 6901", reference: "INV-0042-01" };
    await createExtractionClient(url).extractSlip(file, instruction);
    assert.equal(received?.path, "/extract/slip");
    assert.match(received?.contentType ?? "", /^multipart\/form-data/);
    assert.match(received?.body ?? "", /name="instruction"\r\n\r\n\{"amount_minor":12000000,"currency":"LKR"/);
    assert.match(received?.body ?? "", /filename="slip.png"/);
  });

  it("posts the check as JSON", async () => {
    const result = await createExtractionClient(url).checkInvoice({ invoice: { total_minor: 1 } });
    assert.deepEqual(result, { ok: true, discrepancies: [] });
    assert.equal(received?.path, "/check/invoice");
    assert.equal(received?.contentType, "application/json");
  });

  it("tells an unreadable document (4xx, with the service's reason) from an outage", async () => {
    handle = (_req, _body, res) => reply(res, 422, { detail: "No readable text found." });
    await assert.rejects(createExtractionClient(url).extractInvoice(file),
      (error: unknown) => error instanceof ExtractionError && error.kind === "unreadable" && error.message === "No readable text found.");

    handle = (_req, _body, res) => reply(res, 500, { detail: "Traceback" });
    await assert.rejects(createExtractionClient(url).extractInvoice(file),
      (error: unknown) => error instanceof ExtractionError && error.kind === "unavailable" && !/Traceback/.test(error.message));

    await assert.rejects(createExtractionClient("http://127.0.0.1:9").extractInvoice(file),
      (error: unknown) => error instanceof ExtractionError && error.kind === "unavailable");
  });
});
