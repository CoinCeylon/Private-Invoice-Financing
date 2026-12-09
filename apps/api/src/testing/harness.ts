// Test support: the API with a fake chain, a fake extraction service and its own database, served on a free
// port, plus small helpers to call it the way http-api.ts does.
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { CheckRequest, CheckResult, InvoiceExtraction, SlipExtraction, SlipInstruction } from "@invoice-veil/shared";
import { createApp } from "../app.js";
import { createFakeChain } from "../chain.js";
import type { InvoiceAction, InvoiceDetail, InvoiceSummary, Role } from "../contract.js";
import { sampleInvoice } from "../demo-documents.js";
import type { ExtractionClient, UploadedFile } from "../extraction.js";
import { ExtractionError } from "../extraction.js";
import { ChainIndexer } from "../indexer.js";
import { BackgroundJobs } from "../jobs.js";
import type { Services } from "../services.js";
import { createTestDatabase, seedBasics } from "./database.js";
import type { TestDatabase } from "./database.js";

/** Stands in for services/extraction. Reads every invoice as `invoiceNumber`, and a slip by its file name. */
export class FakeExtraction implements ExtractionClient {
  invoiceNumber = "INV-2026-0042";
  available = true;
  readonly checks: CheckRequest[] = [];
  readonly slips: SlipInstruction[] = [];

  async extractInvoice(): Promise<InvoiceExtraction> {
    if (!this.available) throw new ExtractionError("unavailable", "down");
    return sampleInvoice(this.invoiceNumber, "2026-11-20").extraction;
  }

  async checkInvoice(request: CheckRequest): Promise<CheckResult> {
    if (!this.available) throw new ExtractionError("unavailable", "down");
    this.checks.push(request);
    const over = (request.invoice.total_minor ?? 0) - (request.purchase_order?.total_minor ?? 0);
    return over > 0
      ? { ok: false, discrepancies: [{ code: "PO_AMOUNT_EXCEEDED", severity: "error", message: "Over the order.", difference_minor: over }] }
      : { ok: true, discrepancies: [] };
  }

  async extractSlip(file: UploadedFile, instruction: SlipInstruction): Promise<SlipExtraction> {
    if (!this.available) throw new ExtractionError("unavailable", "down");
    this.slips.push(instruction);
    const matches = !/mismatch/i.test(file.name);
    const field = <T>(value: T) => ({ value, confidence: "high" as const, source_line: null });
    return {
      extractor_version: "fake",
      document: { source: "pdf_text", pages: 1, ocr_confidence: null },
      fields: {
        amount_minor: field(matches ? instruction.amount_minor : instruction.amount_minor - 500_000),
        currency: field(instruction.currency),
        destination_account: field(instruction.destination_account),
        beneficiary_name: field("Lender"),
        reference: field(matches ? instruction.reference : "SOMETHING-ELSE"),
        transfer_date: field("2026-12-01"),
      },
      match: matches
        ? { status: "match", reasons: [], note: "" }
        : { status: "mismatch", reasons: [{ code: "AMOUNT_SHORT", severity: "error", message: "Slip shows less than required." }], note: "" },
    };
  }
}

export interface Harness {
  services: Services;
  extraction: FakeExtraction;
  url: string;
  get(role: Role, path: string): Promise<Response>;
  list(role: Role): Promise<InvoiceSummary[]>;
  detail(role: Role, id: string): Promise<InvoiceDetail>;
  /** POSTs the action and waits for background work (proofs, slip reading) to finish. */
  act(role: Role, id: string, action: InvoiceAction): Promise<Response>;
  /** Like `act`, but fails the test unless the server answered 204. */
  must(role: Role, id: string, action: InvoiceAction): Promise<void>;
  upload(role: Role, file?: { name: string; type: string; bytes: Uint8Array<ArrayBuffer> }): Promise<Response>;
  /** Uploads the sample invoice as the supplier and returns its reference. */
  sample(): Promise<string>;
  close(): Promise<void>;
}

export const pdfBytes = (text = "fictional invoice") => new TextEncoder().encode(`%PDF-1.4\n${text}\n%%EOF\n`);

export async function startHarness(now: () => Date = () => new Date()): Promise<Harness> {
  const database: TestDatabase = await createTestDatabase();
  await seedBasics(database.prisma);
  const chain = createFakeChain();
  const extraction = new FakeExtraction();
  const services: Services = {
    prisma: database.prisma,
    chain,
    extraction,
    jobs: new BackgroundJobs(),
    indexer: new ChainIndexer(database.prisma, chain.registry),
    now,
  };
  const server: Server = createServer(createApp(services));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const get = (role: Role, path: string) => fetch(`${url}${path}${path.includes("?") ? "&" : "?"}role=${role}`);
  const act = async (role: Role, id: string, action: InvoiceAction) => {
    const response = await fetch(`${url}/invoices/${id}/actions?role=${role}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(action),
    });
    await services.jobs.idle();
    return response;
  };
  const upload = (role: Role, file?: { name: string; type: string; bytes: Uint8Array<ArrayBuffer> }) => {
    const form = new FormData();
    if (file) form.append("file", new Blob([file.bytes], { type: file.type }), file.name);
    return fetch(`${url}/invoices?role=${role}`, { method: "POST", body: form });
  };

  return {
    services,
    extraction,
    url,
    get,
    list: async (role) => (await get(role, "/invoices")).json() as Promise<InvoiceSummary[]>,
    async detail(role, id) {
      const response = await get(role, `/invoices/${id}`);
      if (response.status !== 200) throw new Error(`GET /invoices/${id} as ${role} answered ${response.status}`);
      return response.json() as Promise<InvoiceDetail>;
    },
    act,
    async must(role, id, action) {
      const response = await act(role, id, action);
      if (response.status !== 204) {
        throw new Error(`${action.type} as ${role} answered ${response.status}: ${await response.text()}`);
      }
    },
    upload,
    async sample() {
      const response = await upload("supplier");
      if (response.status !== 201) throw new Error(`Sample upload answered ${response.status}: ${await response.text()}`);
      return ((await response.json()) as { id: string }).id;
    },
    async close() {
      await services.jobs.idle();
      await new Promise((resolve) => server.close(resolve));
      await database.drop();
    },
  };
}
