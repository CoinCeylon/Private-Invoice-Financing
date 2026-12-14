// HTTP routes behind InvoiceVeilApi; workspace role parameters are checked against the authenticated account.
import express from "express";
import type { Request } from "express";
import { documentKinds, routes } from "@invoice-veil/shared";
import { verifyCardanoProviderFromEnv } from "@invoice-veil/cardano-registry";
import { midnightConfigFromEnv } from "@invoice-veil/proof-verifier";
import { viewContext } from "./checks.js";
import type { Role } from "./contract.js";
import { isDemoRole } from "./demo-organizations.js";
import {
  accountForRequest, adminAccounts, approvePendingAccounts, bindCardanoWallet, bootstrapAdmin, clearAuthCookie, createManager, login, logout,
  managementSummary, publicAccount, registerAccount, requireAccount, setAccountStatus,
} from "./auth.js";
import { errorHandler, forbidden, invalidInput, notFound, requireThat } from "./errors.js";
import { extractionRouter } from "./extraction.js";
import { listInvoices, loadInvoice } from "./invoice-store.js";
import type { Services } from "./services.js";
import { formFile, isMultipart, readMultipart } from "./uploads.js";
import { canView, documentIdFor, ledgerSnapshot, project, summarize } from "./views.js";
import { deleteInvoiceBeforePledge, parseAction, performAction, rerunInvoiceExtraction, uploadInvoice } from "./workflow.js";

async function roleOf(prisma: Services["prisma"], req: Request): Promise<Role> {
  const account = await requireAccount(prisma, req);
  if (account.status === "PENDING") throw forbidden("Your account is waiting for manager approval.");
  const { role } = req.query;
  if (!isDemoRole(role)) throw invalidInput("Query parameter role must be supplier, buyer, lender-a or lender-b.");
  const expected = account.role === "SUPPLIER" ? "supplier" : account.role === "BUYER" ? "buyer" :
    account.role === "LENDER" ? role : null;
  if (account.role === "MANAGER" || account.role === "ADMIN" || role !== expected) {
    throw forbidden("Your account cannot access this workspace.");
  }
  return role;
}

function param(req: Request, name: string): string {
  const value = req.params[name];
  return typeof value === "string" ? value : "";
}

export interface AppOptions {
  /** Enables the `POST /extract/invoice` pass-through to the extraction service. */
  extractionUrl?: string;
  /**
   * Express "trust proxy" setting, so `req.ip` is the real client behind the web proxy (Caddy).
   * Set it only when the API is reachable through that proxy alone (`TRUST_PROXY=1` in Compose).
   */
  trustProxy?: boolean | number | string;
}

/** Parses `TRUST_PROXY`: a hop count, `true`/`false`, or an Express address list such as `loopback`. */
export function parseTrustProxy(value: string | undefined): boolean | number | string | undefined {
  const text = value?.trim();
  if (!text) return undefined;
  if (/^\d+$/.test(text)) return Number(text);
  if (text === "true" || text === "false") return text === "true";
  return text;
}

interface AttemptWindow { count: number; resetAt: number }

/**
 * Counts attempts per key in a fixed window. An attempt is reserved before the slow check runs,
 * so concurrent requests cannot all pass the limit before any of them is counted.
 */
export function attemptLimiter(maxAttempts: number, windowMs: number) {
  const windows = new Map<string, AttemptWindow>();
  return {
    reserve(keys: string[], now = Date.now()): boolean {
      for (const [key, window] of windows) if (window.resetAt <= now) windows.delete(key);
      if (keys.some(key => (windows.get(key)?.count ?? 0) >= maxAttempts)) return false;
      for (const key of keys) {
        const window = windows.get(key) ?? { count: 0, resetAt: now + windowMs };
        window.count += 1;
        windows.set(key, window);
      }
      return true;
    },
    release(keys: string[]): void {
      for (const key of keys) {
        const window = windows.get(key);
        if (window && --window.count <= 0) windows.delete(key);
      }
    },
    clear(keys: string[]): void {
      for (const key of keys) windows.delete(key);
    },
  };
}

function clientKey(req: Request): string {
  return `ip:${req.ip ?? "unknown-client"}`;
}

function emailKey(body: unknown): string | null {
  const email = (body as { email?: unknown } | undefined)?.email;
  return typeof email === "string" && email.trim() ? `email:${email.trim().toLowerCase()}` : null;
}

export function createApp(services: Services, options: AppOptions = {}): express.Express {
  const { prisma } = services;
  const app = express();
  app.disable("x-powered-by");
  if (options.trustProxy !== undefined) app.set("trust proxy", options.trustProxy);
  app.use(express.json());

  app.get("/health", async (_req, res) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      res.json({
        status: services.chain.unavailableReason ? "degraded" : "ok", database: "connected", chainMode: services.chain.mode,
        chainStatus: services.chain.unavailableReason ? "unavailable" : "initialized",
      });
    } catch {
      res.status(503).json({ status: "error", database: "unreachable", chainMode: services.chain.mode });
    }
  });

  app.get("/health/networks", async (_req, res) => {
    const extractionUrl = options.extractionUrl;
    let extraction: "up" | "down" = "down";
    if (extractionUrl) {
      try {
        const response = await fetch(`${extractionUrl}/health`, { signal: AbortSignal.timeout(2_000) });
        extraction = response.ok ? "up" : "down";
      } catch { extraction = "down"; }
    }
    const live = services.chain.mode === "real";
    let cardano: "up" | "down" | "unknown" | "simulated" | "setup" = live ? "down" : "simulated";
    let midnight: "up" | "down" | "unknown" | "simulated" | "setup" = live ? "down" : "simulated";
    let midnightProviders: { proofServer: "up" | "down"; indexer: "up" | "down"; node: "up" | "down" } | null = null;
    if (live && services.chain.unavailableReason) {
      cardano = "setup";
      midnight = "setup";
    } else if (live) {
      try {
        const probe = await verifyCardanoProviderFromEnv();
        cardano = probe.evaluatorSynchronized === false ? "down" : "up";
      } catch { cardano = "down"; }
      try {
        const config = midnightConfigFromEnv();
        const probe = async (url: string): Promise<"up" | "down"> => {
          try { return (await fetch(url, { signal: AbortSignal.timeout(2_500) })).status < 500 ? "up" : "down"; }
          catch { return "down"; }
        };
        const [proofServer, indexer, node] = await Promise.all([
          probe(config.proofServerUrl), probe(config.indexerUrl), probe(config.nodeUrl),
        ]);
        midnightProviders = { proofServer, indexer, node };
        // These services do not expose a shared health route. A 405 at the GraphQL or node root
        // means the host is reachable and rejected only the probe method; 5xx is an outage.
        midnight = Object.values(midnightProviders).every((status) => status === "up") ? "up" : "down";
      } catch { midnight = "down"; }
    }
    let walletStatus: Record<string, unknown> | null = null;
    if (live && !services.chain.unavailableReason && "status" in services.chain.prover &&
      typeof services.chain.prover.status === "function") {
      try { walletStatus = await services.chain.prover.status() as Record<string, unknown>; }
      catch { walletStatus = { phase: "error", proofReady: false, error: "wallet status unavailable" }; }
    }
    if (walletStatus && midnight !== "up") walletStatus = { ...walletStatus, proofReady: false };
    res.json({
      timestamp: new Date().toISOString(),
      cardano,
      midnight,
      midnightProviders,
      midnightWallet: walletStatus,
      gemini: extraction === "up" ? "up" : "down",
      chainMode: services.chain.mode,
      chainReason: services.chain.unavailableReason ?? null,
    });
  });

  // Every registration attempt counts, successful or not: each one costs a password hash.
  const registrations = attemptLimiter(20, 60 * 60_000);
  app.post("/auth/register", async (req, res) => {
    if (!registrations.reserve([clientKey(req)])) {
      res.status(429).json({ error: "Too many sign-up attempts. Try again later.", code: "forbidden" });
      return;
    }
    // Every new account waits for manager approval and gets no session until then.
    const account = await registerAccount(prisma, req.body);
    res.status(202).json({ account, pendingApproval: true });
  });
  // Failed sign-ins are limited per client and per account. The attempt is reserved before the
  // password check and released only when it succeeds.
  const loginAttempts = attemptLimiter(10, 15 * 60_000);
  app.post("/auth/login", async (req, res) => {
    const email = emailKey(req.body);
    const keys = email ? [clientKey(req), email] : [clientKey(req)];
    if (!loginAttempts.reserve(keys)) {
      res.status(429).json({ error: "Too many sign-in attempts. Try again in 15 minutes.", code: "forbidden" });
      return;
    }
    const account = await login(prisma, req.body, res);
    loginAttempts.release(keys);
    if (email) loginAttempts.clear([email]);
    res.json({ account });
  });
  app.post("/auth/logout", async (req, res) => { await logout(prisma, req, res); res.status(204).end(); });
  app.post("/auth/bootstrap-admin", async (req, res) => {
    res.status(201).json({ account: await bootstrapAdmin(prisma, req, res, req.body) });
  });
  app.get("/auth/me", async (req, res) => {
    const account = await accountForRequest(prisma, req);
    if (!account) { clearAuthCookie(res); res.status(401).json({ error: "Sign in to continue.", code: "forbidden" }); return; }
    res.json({ account: publicAccount(account) });
  });
  app.post("/auth/cardano-wallet", async (req, res) => {
    const account = await requireAccount(prisma, req);
    res.json({ account: await bindCardanoWallet(prisma, account, req.body) });
  });
  app.get("/organizations/buyers", async (req, res) => {
    const account = await requireAccount(prisma, req);
    requireThat(account.role === "SUPPLIER" && account.status === "ACTIVE", () => forbidden("An approved supplier account is required."));
    const buyers = await prisma.organization.findMany({
      where: { role: "BUYER", users: { some: { role: "BUYER", status: "ACTIVE" } } },
      select: { id: true, name: true }, orderBy: { name: "asc" },
    });
    res.json({ buyers });
  });
  app.get("/management/accounts", async (req, res) => {
    const actor = await requireAccount(prisma, req);
    res.json({ accounts: (await adminAccounts(prisma, actor)).map(publicAccount) });
  });
  app.get("/management/summary", async (req, res) => {
    const actor = await requireAccount(prisma, req);
    res.json(await managementSummary(prisma, actor));
  });
  app.get("/management/midnight/registration-plan", async (req, res) => {
    const actor = await requireAccount(prisma, req);
    requireThat(actor.role === "ADMIN" && actor.status === "ACTIVE", () => forbidden("An active administrator is required."));
    requireThat(services.chain.mode === "real" && !services.chain.unavailableReason, () => forbidden("A real Midnight wallet is required."));
    const prover = services.chain.prover;
    requireThat("registrationPlan" in prover && typeof prover.registrationPlan === "function", () => forbidden("Registration planning is unavailable."));
    res.json(await prover.registrationPlan());
  });
  app.post("/management/midnight/registration", async (req, res) => {
    const actor = await requireAccount(prisma, req);
    requireThat(actor.role === "ADMIN" && actor.status === "ACTIVE", () => forbidden("An active administrator is required."));
    requireThat(services.chain.mode === "real" && !services.chain.unavailableReason, () => forbidden("A real Midnight wallet is required."));
    const prover = services.chain.prover;
    requireThat("approveRegistration" in prover && typeof prover.approveRegistration === "function", () => forbidden("Registration is unavailable."));
    res.json(await prover.approveRegistration(req.body?.planId, req.body?.confirmation));
  });
  app.post("/management/managers", async (req, res) => {
    const actor = await requireAccount(prisma, req);
    res.status(201).json({ account: await createManager(prisma, actor, req.body) });
  });
  app.post("/management/accounts/approve-pending", async (req, res) => {
    res.json(await approvePendingAccounts(prisma, await requireAccount(prisma, req)));
  });
  app.patch("/management/accounts/:id", async (req, res) => {
    const actor = await requireAccount(prisma, req);
    if (!req.body || typeof req.body !== "object" || !["ACTIVE", "SUSPENDED"].includes(req.body.status)) {
      throw invalidInput("Status must be ACTIVE or SUSPENDED.");
    }
    res.json({ account: await setAccountStatus(prisma, actor, param(req, "id"), req.body.status) });
  });

  // Refuse finance work before it can write partial state when chain initialization failed.
  app.use((_req, res, next) => {
    if (services.chain.unavailableReason) {
      res.status(503).json({ error: services.chain.unavailableReason, code: "chain-unavailable" });
      return;
    }
    next();
  });

  // The most recently updated invoice this role can see that is registered on Cardano. 404 when there is none.
  app.get(routes.ledgerSnapshot, async (req, res) => {
    const role = await roleOf(prisma, req);
    const account = await requireAccount(prisma, req);
    const organizationId = account.organizationId ?? undefined;
    const registered = await listInvoices(prisma, role, { invoiceKey: { not: null } }, organizationId);
    registered.sort((left, right) => right.updatedAt.getTime() - left.updatedAt.getTime());
    // The snapshot always states a proven minimum, so it shows the latest invoice whose minimum this role can
    // rely on: a lender only one whose Midnight proof verifies against its Cardano entry (bounded chain reads).
    for (const invoice of registered.slice(0, 10)) {
      const context = await viewContext(services, role, [invoice]);
      if (summarize(role, invoice, context, organizationId).provenMinimum) {
        res.json(ledgerSnapshot(role, invoice, context, organizationId));
        return;
      }
    }
    throw notFound("No registered invoice to show yet.");
  });

  app.get(routes.invoices, async (req, res) => {
    const role = await roleOf(prisma, req);
    const account = await requireAccount(prisma, req);
    const invoices = await listInvoices(prisma, role, {}, account.organizationId ?? undefined);
    const context = await viewContext(services, role, invoices);
    res.json(invoices.map((invoice) => summarize(role, invoice, context, account.organizationId ?? undefined)));
  });

  // Supplier upload requires the original file and a selected active buyer organization.
  app.post(routes.invoices, async (req, res) => {
    const role = await roleOf(prisma, req);
    requireThat(role === "supplier", () => forbidden("Only a supplier can upload an invoice."));
    const account = await requireAccount(prisma, req);
    const form = isMultipart(req) ? await readMultipart(req) : null;
    const file = form ? await formFile(form) : null;
    const buyerId = form?.get("buyerId");
    requireThat(typeof buyerId === "string" && buyerId.length > 0, () => invalidInput("Choose the buyer organization."));
    res.status(201).json({ id: await uploadInvoice(services, role, file, account.organizationId ?? "", buyerId) });
  });

  app.get("/invoices/:id", async (req, res) => {
    const role = await roleOf(prisma, req);
    const account = await requireAccount(prisma, req);
    const invoice = await loadInvoice(prisma, param(req, "id"));
    if (!invoice || !canView(role, invoice, account.organizationId ?? undefined)) throw notFound();
    res.json(project(role, invoice, await viewContext(services, role, [invoice], { openings: true, organizationId: account.organizationId ?? undefined }), account.organizationId ?? undefined));
  });

  app.delete("/invoices/:id", async (req, res) => {
    const role = await roleOf(prisma, req);
    const account = await requireAccount(prisma, req);
    requireThat(role === "supplier", () => forbidden("Only the supplier can delete this invoice."));
    await deleteInvoiceBeforePledge(services, param(req, "id"), account.organizationId ?? "");
    res.status(204).end();
  });

  app.post("/invoices/:id/extract", async (req, res) => {
    const role = await roleOf(prisma, req);
    const account = await requireAccount(prisma, req);
    requireThat(role === "supplier", () => forbidden("Only the supplier can run invoice extraction."));
    res.json(await rerunInvoiceExtraction(services, param(req, "id"), account.organizationId ?? ""));
  });

  // JSON InvoiceAction, or (slip upload) multipart with a JSON string field `action` and a `file` field.
  app.post("/invoices/:id/actions", async (req, res) => {
    const role = await roleOf(prisma, req);
    const account = await requireAccount(prisma, req);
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
    await performAction(services, role, param(req, "id"), parseAction(body), file, account.organizationId ?? undefined);
    res.status(204).end();
  });

  // The original file, with the same visibility as the data: never to a lender that was not selected.
  app.get("/invoices/:id/documents/:kind", async (req, res) => {
    const role = await roleOf(prisma, req);
    const account = await requireAccount(prisma, req);
    const kind = param(req, "kind");
    requireThat(documentKinds.some((known) => known === kind),
      () => invalidInput("Document kind must be invoice, purchase-order, delivery-receipt or slip."));
    const invoice = await loadInvoice(prisma, param(req, "id"));
    if (!invoice || !canView(role, invoice, account.organizationId ?? undefined)) throw notFound();
    const documentId = documentIdFor(role, invoice, kind, account.organizationId ?? undefined);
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

  if (options.extractionUrl) app.use(extractionRouter(options.extractionUrl, prisma));

  app.use((_req, res) => {
    res.status(404).json({ error: "There is no such route.", code: "not-found" });
  });
  app.use(errorHandler);
  return app;
}
