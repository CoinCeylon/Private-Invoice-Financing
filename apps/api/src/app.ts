// HTTP routes behind every InvoiceVeilApi method (docs/interfaces.md § 6, packages/shared/src/http.ts).
// Every route takes `?role=supplier|buyer|lender-a|lender-b` until there is real sign-in.
import express from "express";
import type { Request } from "express";
import { documentKinds, formatMinor, routes } from "@invoice-veil/shared";
import { viewContext } from "./checks.js";
import type { Role } from "./contract.js";
import { isDemoRole } from "./demo-organizations.js";
import { errorHandler, forbidden, invalidInput, notFound, requireThat } from "./errors.js";
import { extractionRouter } from "./extraction.js";
import { listInvoices, loadInvoice } from "./invoice-store.js";
import type { Services } from "./services.js";
import { formFile, isMultipart, readMultipart } from "./uploads.js";
import { canView, documentIdFor, ledgerSnapshot, project, summarize } from "./views.js";
import { parseAction, performAction, uploadInvoice } from "./workflow.js";

function roleOf(req: Request): Role {
  const { role } = req.query;
  if (!isDemoRole(role)) throw invalidInput("Query parameter role must be supplier, buyer, lender-a or lender-b.");
  return role;
}

function param(req: Request, name: string): string {
  const value = req.params[name];
  return typeof value === "string" ? value : "";
}

export interface AppOptions {
  /** Enables the `POST /extract/invoice` pass-through to the extraction service. */
  extractionUrl?: string;
}

export function createApp(services: Services, options: AppOptions = {}): express.Express {
  const { prisma } = services;
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json());

  app.get("/health", async (_req, res) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      res.json({
        status: "ok", database: "connected", chainMode: services.chain.mode, example: formatMinor(12_000_000, "LKR"),
      });
    } catch {
      res.status(503).json({ status: "error", database: "unreachable", chainMode: services.chain.mode });
    }
  });

  // The most recently updated invoice this role can see that is registered on Cardano. 404 when there is none.
  app.get(routes.ledgerSnapshot, async (req, res) => {
    const role = roleOf(req);
    const registered = await listInvoices(prisma, role, { invoiceKey: { not: null } });
    const latest = registered.sort((left, right) => right.updatedAt.getTime() - left.updatedAt.getTime())[0];
    if (!latest) throw notFound("No registered invoice to show yet.");
    res.json(ledgerSnapshot(role, latest, await viewContext(services, role, [latest])));
  });

  app.get(routes.invoices, async (req, res) => {
    const role = roleOf(req);
    const invoices = await listInvoices(prisma, role);
    const context = await viewContext(services, role, invoices);
    res.json(invoices.map((invoice) => summarize(role, invoice, context)));
  });

  // Multipart with an optional `file`. Without a file the API stores a fictional sample invoice.
  app.post(routes.invoices, async (req, res) => {
    const role = roleOf(req);
    requireThat(role === "supplier", () => forbidden("Only a supplier can upload an invoice."));
    const file = isMultipart(req) ? await formFile(await readMultipart(req)) : null;
    res.status(201).json({ id: await uploadInvoice(services, role, file) });
  });

  app.get("/invoices/:id", async (req, res) => {
    const role = roleOf(req);
    const invoice = await loadInvoice(prisma, param(req, "id"));
    if (!invoice || !canView(role, invoice)) throw notFound();
    res.json(project(role, invoice, await viewContext(services, role, [invoice], { openings: true })));
  });

  // JSON InvoiceAction, or (slip upload) multipart with a JSON string field `action` and a `file` field.
  app.post("/invoices/:id/actions", async (req, res) => {
    const role = roleOf(req);
    let body: unknown = req.body;
    let file = null;
    if (isMultipart(req)) {
      const form = await readMultipart(req);
      const action = form.get("action");
      if (typeof action !== "string") throw invalidInput("Send the action as a JSON string field named action.");
      try {
        body = JSON.parse(action);
      } catch {
        throw invalidInput("The action field is not valid JSON.");
      }
      file = await formFile(form);
    }
    await performAction(services, role, param(req, "id"), parseAction(body), file);
    res.status(204).end();
  });

  // The original file, with the same visibility as the data: never to a lender that was not selected.
  app.get("/invoices/:id/documents/:kind", async (req, res) => {
    const role = roleOf(req);
    const kind = param(req, "kind");
    requireThat(documentKinds.some((known) => known === kind),
      () => invalidInput("Document kind must be invoice, purchase-order, delivery-receipt or slip."));
    const invoice = await loadInvoice(prisma, param(req, "id"));
    if (!invoice || !canView(role, invoice)) throw notFound();
    const documentId = documentIdFor(role, invoice, kind);
    const document = documentId ? await prisma.document.findUnique({ where: { id: documentId } }) : null;
    if (!document) throw notFound("This document is unavailable.");
    res.set({
      "Content-Type": document.contentType,
      "Content-Disposition": `inline; filename="${document.fileName}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox",
    });
    res.end(Buffer.from(document.content));
  });

  if (options.extractionUrl) app.use(extractionRouter(options.extractionUrl));

  app.use((_req, res) => {
    res.status(404).json({ error: "There is no such route.", code: "not-found" });
  });
  app.use(errorHandler);
  return app;
}
