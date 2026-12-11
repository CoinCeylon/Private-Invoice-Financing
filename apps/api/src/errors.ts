// HTTP errors in the agreed format (docs/interfaces.md § 6): JSON `{ error, code }`, where `error` is a
// sentence safe to show the user. Unexpected errors never leak internals.
import type { ErrorRequestHandler } from "express";
import type { ApiErrorBody, ApiErrorCode } from "@invoice-veil/shared";

export class HttpError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;

  constructor(status: number, code: ApiErrorCode, message: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
  }
}

/** 404 for "missing" and "not visible" alike, so a role never learns which. */
export const notFoundMessage = "This invoice is unavailable.";

export const invalidInput = (message: string) => new HttpError(400, "invalid-input", message);
export const forbidden = (message: string) => new HttpError(403, "forbidden", message);
export const notFound = (message = notFoundMessage) => new HttpError(404, "not-found", message);
export const wrongStatus = (message: string) => new HttpError(409, "wrong-status", message);
export const alreadyFinanced = (message: string) => new HttpError(409, "already-financed", message);
export const proofFailed = (message: string) => new HttpError(409, "proof-failed", message);
export const extractionFailed = (message: string) => new HttpError(502, "extraction-failed", message);
export const chainUnavailable = (message: string) => new HttpError(502, "chain-unavailable", message);

export function requireThat(condition: unknown, error: () => HttpError): asserts condition {
  if (!condition) throw error();
}

function bodyParserError(error: unknown): HttpError | null {
  if (!error || typeof error !== "object" || !("type" in error)) return null;
  if (error.type === "entity.parse.failed") return invalidInput("The request body is not valid JSON.");
  if (error.type === "entity.too.large") return new HttpError(413, "invalid-input", "The request is too large.");
  return null;
}

function databaseSetupMessage(error: unknown): string | null {
  if (!error || typeof error !== "object" || !("code" in error)) return null;
  if (error.code === "P1000") return "The account database rejected the configured credentials. Ask the workspace administrator to check the database password.";
  if (error.code === "P1001" || error.code === "P1017") return "The account database is unavailable. Ask the workspace administrator to check the database service.";
  if (error.code === "P2021") return "The account database tables are missing. Ask the workspace administrator to run database migrations.";
  return null;
}

export const errorHandler: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }
  const known = error instanceof HttpError ? error : bodyParserError(error);
  if (known) {
    const body: ApiErrorBody = { error: known.message, code: known.code };
    res.status(known.status).json(body);
    return;
  }
  const databaseMessage = databaseSetupMessage(error);
  if (databaseMessage) {
    console.error(error);
    res.status(503).json({ error: databaseMessage });
    return;
  }
  console.error(error);
  res.status(500).json({ error: "Something went wrong on the server. Try again." });
};
