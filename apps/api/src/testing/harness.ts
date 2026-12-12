// Test support: the API with a fake chain, a fake extraction service and its own database, served on a free
// port, plus small helpers to call it the way http-api.ts does.
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { CheckRequest, CheckResult, InvoiceExtraction, SlipExtraction, SlipInstruction } from "@invoice-veil/shared";
import { createApp } from "../app.js";
import { encryptBankDetail } from "../auth.js";
import { createFakeChain, platformParties } from "../chain.js";
import type { InvoiceAction, InvoiceDetail, InvoiceSummary, Role } from "../contract.js";
import { sampleInvoice } from "../demo-documents.js";
import { demoOrganizations, demoRoles, isDemoRole } from "../demo-organizations.js";
import type { DemoRole } from "../demo-organizations.js";
import type { PrismaClient } from "../generated/prisma/client.js";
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
  /** The Cookie header that signs a request in as the fixture account of `role`. */
  headers(role: Role): { cookie: string };
  get(role: Role, path: string): Promise<Response>;
  list(role: Role): Promise<InvoiceSummary[]>;
  detail(role: Role, id: string): Promise<InvoiceDetail>;
  /** POSTs the action and waits for background work (proofs, slip reading) to finish. */
  act(role: Role, id: string, action: InvoiceAction): Promise<Response>;
  /** Like `act`, but fails the test unless the server answered 204. */
  must(role: Role, id: string, action: InvoiceAction): Promise<void>;
  upload(role: Role, file?: { name: string; type: string; bytes: Uint8Array<ArrayBuffer> }): Promise<Response>;
  /** Uploads a fictional invoice PDF as the supplier and returns its reference. */
  sample(): Promise<string>;
  /** Uploads a bank slip file as the buyer. The fake extraction reads a file name with "mismatch" as a mismatch. */
  uploadSlip(id: string, fileName: string): Promise<Response>;
  close(): Promise<void>;
}

export const pdfBytes = (text = "fictional invoice") => new TextEncoder().encode(`%PDF-1.4\n${text}\n%%EOF\n`);

const accountRoles = { supplier: "SUPPLIER", buyer: "BUYER", "lender-a": "LENDER", "lender-b": "LENDER" } as const;

/** Fictional payout details for the fixture lenders: the buyer's payment instruction needs them. */
export const fixtureBankDetails = {
  "lender-a": { bankName: "Demo Commercial Bank", bankBranch: "Colombo", bankAccount: "0042 0000 6901" },
  "lender-b": { bankName: "Demo Commercial Bank", bankBranch: "Gampaha", bankAccount: "0042 0000 6902" },
} as const;

/** How the API names a fixture lender in offers: by organization id, with the organization's name. */
export function fixtureLender(role: "lender-a" | "lender-b") {
  return { lender: demoOrganizations[role].id, lenderName: demoOrganizations[role].name };
}

/** The buyer's payment reference for an invoice paid to a fixture lender (as `paymentReference` in workflow.ts). */
export function fixturePaymentReference(invoiceId: string, role: "lender-a" | "lender-b"): string {
  return `INV-${invoiceId.slice(-4)}-${demoOrganizations[role].id.replaceAll("-", "").slice(-6).toUpperCase()}`;
}

// A fixed, test-only key so lender payout details can be stored encrypted, as in production.
process.env.BANK_DETAILS_ENCRYPTION_KEY ||= "0f".repeat(32);

/**
 * One active account per fixture organization, each with a live session. Returns the Cookie header to send for
 * each workspace role, so requests go through the same session checks as the web client's.
 */
export async function signInFixtureAccounts(prisma: PrismaClient): Promise<Record<DemoRole, string>> {
  const cookies = {} as Record<DemoRole, string>;
  for (const role of ["lender-a", "lender-b"] as const) {
    const details = fixtureBankDetails[role];
    await prisma.organization.update({ where: { id: demoOrganizations[role].id }, data: {
      bankName: encryptBankDetail(details.bankName), bankBranch: encryptBankDetail(details.bankBranch),
      bankAccount: encryptBankDetail(details.bankAccount),
    } });
  }
  for (const role of demoRoles) {
    cookies[role] = await signedInAccount(prisma, {
      email: `${role}@example.test`, role: accountRoles[role], organizationId: demoOrganizations[role].id,
    });
  }
  return cookies;
}

/** Creates an active account with a live session in `organizationId`; returns the Cookie header for it. */
export async function signedInAccount(
  prisma: PrismaClient, { email, role, organizationId }: { email: string; role: "SUPPLIER" | "BUYER" | "LENDER"; organizationId: string },
): Promise<string> {
  const account = await prisma.userAccount.create({ data: {
    email, displayName: `${email} (test)`, role, status: "ACTIVE", organizationId, passwordHash: "test-only-no-password-login",
  } });
  const token = randomBytes(32).toString("base64url");
  await prisma.authSession.create({ data: {
    tokenHash: createHash("sha256").update(token).digest("hex"), userId: account.id,
    expiresAt: new Date(Date.now() + 86_400_000),
  } });
  return `invoice_veil_session=${encodeURIComponent(token)}`;
}

export async function startHarness(now: () => Date = () => new Date()): Promise<Harness> {
  const database: TestDatabase = await createTestDatabase();
  await seedBasics(database.prisma);
  const cookies = await signInFixtureAccounts(database.prisma);
  const cookie = (role: Role) => ({ cookie: cookies[role as DemoRole] ?? "" });
  const chain = createFakeChain();
  const extraction = new FakeExtraction();
  const services: Services = {
    prisma: database.prisma,
    chain,
    extraction,
    jobs: new BackgroundJobs(),
    indexer: new ChainIndexer(database.prisma, chain.registry, -1, platformParties(chain)),
    now,
  };
  const server: Server = createServer(createApp(services));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const get = (role: Role, path: string) =>
    fetch(`${url}${path}${path.includes("?") ? "&" : "?"}role=${role}`, { headers: cookie(role) });
  const act = async (role: Role, id: string, action: InvoiceAction) => {
    // Tests name lenders by role; the API, like the web client, selects an offer by the lender's organization id.
    const body = action.type === "select-offer" && isDemoRole(action.lender)
      ? { ...action, lender: demoOrganizations[action.lender].id }
      : action;
    const response = await fetch(`${url}/invoices/${id}/actions?role=${role}`, {
      method: "POST", headers: { "content-type": "application/json", ...cookie(role) }, body: JSON.stringify(body),
    });
    await services.jobs.idle();
    return response;
  };
  const upload = (role: Role, file?: { name: string; type: string; bytes: Uint8Array<ArrayBuffer> }) => {
    const form = new FormData();
    if (file) form.append("file", new Blob([file.bytes], { type: file.type }), file.name);
    form.append("buyerId", demoOrganizations.buyer.id);
    return fetch(`${url}/invoices?role=${role}`, { method: "POST", body: form, headers: cookie(role) });
  };

  return {
    services,
    extraction,
    url,
    headers: cookie,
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
    async uploadSlip(id, fileName) {
      const form = new FormData();
      form.append("action", JSON.stringify({ type: "upload-slip", source: { kind: "upload" } }));
      form.append("file", new Blob([pdfBytes("slip")], { type: "application/pdf" }), fileName);
      const response = await fetch(`${url}/invoices/${id}/actions?role=buyer`, {
        method: "POST", body: form, headers: cookie("buyer"),
      });
      await services.jobs.idle();
      return response;
    },
    async sample() {
      const response = await upload("supplier", { name: "invoice.pdf", type: "application/pdf", bytes: pdfBytes() });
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
