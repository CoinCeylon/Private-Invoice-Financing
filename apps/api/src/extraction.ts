// Talks to the extraction service (services/extraction). Browsers never call that service directly: the API
// checks who is asking and how big the upload is first.
// - `createExtractionClient`: what the workflow uses (read an invoice, check it, read a slip).
// - `extractionRouter`: `POST /extract/invoice`, a pass-through for trying the reader on its own.
import { Readable } from "node:stream";
import { Router } from "express";
import type { Response } from "express";
import type { PrismaClient } from "./generated/prisma/client.js";
import { accountForRequest } from "./auth.js";
import type {
  CheckRequest, CheckResult, InvoiceExtraction, SlipExtraction, SlipInstruction,
} from "@invoice-veil/shared";
import { isDemoRole } from "./demo-organizations.js";

/** A file the API received and stored. */
export interface UploadedFile {
  name: string;
  contentType: string;
  bytes: Uint8Array<ArrayBuffer>;
}

/** `unreadable`: the service could not use this file (4xx). `unavailable`: the service is down or failed. */
export class ExtractionError extends Error {
  readonly kind: "unreadable" | "unavailable";

  constructor(kind: "unreadable" | "unavailable", message: string) {
    super(message);
    this.name = "ExtractionError";
    this.kind = kind;
  }
}

export interface ExtractionClient {
  extractInvoice(file: UploadedFile): Promise<InvoiceExtraction>;
  checkInvoice(request: CheckRequest): Promise<CheckResult>;
  extractSlip(file: UploadedFile, instruction: SlipInstruction): Promise<SlipExtraction>;
}

function filePart(file: UploadedFile): FormData {
  const form = new FormData();
  form.append("file", new Blob([file.bytes], { type: file.contentType }), file.name);
  return form;
}

export function createExtractionClient(extractionUrl: string, requestTimeoutMs = 60_000): ExtractionClient {
  async function call<T>(path: string, init: RequestInit): Promise<T> {
    let upstream: globalThis.Response;
    try {
      upstream = await fetch(`${extractionUrl}${path}`, { ...init, signal: AbortSignal.timeout(requestTimeoutMs) });
    } catch {
      throw new ExtractionError("unavailable", "The extraction service is unavailable.");
    }
    if (upstream.ok) return (await upstream.json()) as T;
    if (clientErrors.has(upstream.status)) {
      throw new ExtractionError("unreadable", (await errorDetail(upstream)) ?? "The document could not be read.");
    }
    throw new ExtractionError("unavailable", `The extraction service answered ${upstream.status}.`);
  }

  return {
    extractInvoice: (file) => call("/extract/invoice", { method: "POST", body: filePart(file) }),
    checkInvoice: (request) => call("/check/invoice", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request),
    }),
    extractSlip(file, instruction) {
      const form = filePart(file);
      form.append("instruction", JSON.stringify(instruction));
      return call("/extract/slip", { method: "POST", body: form });
    },
  };
}

/** The extraction service accepts files up to 10 MB; allow a little extra for the multipart headers. */
export const maxUploadBytes = 10 * 1024 * 1024 + 64 * 1024;

const timeoutMs = 60_000;

/** Extraction errors that describe a problem with the upload itself and are safe to pass on. */
const clientErrors = new Set([400, 413, 415, 422]);

function sendError(res: Response, status: number, error: string) {
  res.status(status).json({ error });
}

async function errorDetail(upstream: globalThis.Response): Promise<string | null> {
  const body: unknown = await upstream.json().catch(() => null);
  if (body && typeof body === "object" && "detail" in body && typeof body.detail === "string") {
    return body.detail;
  }
  return null;
}

export function extractionRouter(extractionUrl: string, prisma?: PrismaClient): Router {
  const router = Router();

  // Body: multipart/form-data with one `file` field (PDF, PNG or JPEG). Response: the extraction
  // service's InvoiceExtraction (fields with confidence, line items, review reasons), unchanged.
  router.post("/extract/invoice", async (req, res) => {
    if (prisma) {
      const account = await accountForRequest(prisma, req);
      if (!account) { sendError(res, 401, "Sign in to continue."); return; }
      if (account.role !== "SUPPLIER" || account.status !== "ACTIVE") {
        sendError(res, 403, "An approved supplier account is required."); return;
      }
    } else {
      const { role } = req.query;
      if (!isDemoRole(role)) { sendError(res, 400, "The test request needs a valid role."); return; }
      if (role !== "supplier") { sendError(res, 403, "Only a supplier can upload an invoice."); return; }
    }
    if (!req.is("multipart/form-data")) {
      sendError(res, 415, "Send the invoice as multipart/form-data with a file field.");
      return;
    }
    const length = Number(req.headers["content-length"]);
    if (!Number.isFinite(length)) {
      sendError(res, 411, "The upload must state its size.");
      return;
    }
    if (length > maxUploadBytes) {
      sendError(res, 413, "File is larger than 10 MB.");
      return;
    }

    // Stream the request straight through: the file is never buffered or stored by the API.
    // `duplex` is required by Node's fetch for a streamed body but missing from its RequestInit type.
    const init: RequestInit & { duplex: "half" } = {
      method: "POST",
      headers: { "content-type": req.headers["content-type"] ?? "" },
      body: Readable.toWeb(req) as ReadableStream<Uint8Array>,
      duplex: "half",
      signal: AbortSignal.timeout(timeoutMs),
    };

    let upstream: globalThis.Response;
    try {
      upstream = await fetch(`${extractionUrl}/extract/invoice`, init);
    } catch {
      sendError(res, 502, "The extraction service is unavailable. Try again, or enter the fields manually.");
      return;
    }

    if (upstream.ok) {
      res.json(await upstream.json());
      return;
    }
    if (clientErrors.has(upstream.status)) {
      sendError(res, upstream.status, (await errorDetail(upstream)) ?? "The document could not be read.");
      return;
    }
    sendError(res, 502, "The extraction service failed. Try again, or enter the fields manually.");
  });

  return router;
}
