// Multipart uploads (invoices and bank slips). Parsed with the web-standard `Request.formData()` that ships with
// Node, so no extra dependency. Files are checked by their first bytes, not by the name the browser sent.
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import type { Request } from "express";
import { HttpError, invalidInput } from "./errors.js";
import type { UploadedFile } from "./extraction.js";

/** Same limit as the extraction service. */
export const maxFileBytes = 10 * 1024 * 1024;
/** Room for the multipart boundaries and the other form fields. */
const multipartOverheadBytes = 64 * 1024;

const fileTypes = [
  { contentType: "application/pdf", extension: "pdf", magic: [0x25, 0x50, 0x44, 0x46, 0x2d] },
  { contentType: "image/png", extension: "png", magic: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
  { contentType: "image/jpeg", extension: "jpg", magic: [0xff, 0xd8, 0xff] },
] as const;

export function isMultipart(req: Request): boolean {
  return Boolean(req.is("multipart/form-data"));
}

export async function readMultipart(req: Request): Promise<FormData> {
  const length = Number(req.headers["content-length"]);
  if (!Number.isFinite(length)) throw new HttpError(411, "invalid-input", "The upload must state its size.");
  if (length > maxFileBytes + multipartOverheadBytes) {
    throw new HttpError(413, "invalid-input", "File is larger than 10 MB.");
  }
  // `duplex` is required by Node's fetch for a streamed body but missing from its RequestInit type.
  const init: RequestInit & { duplex: "half" } = {
    method: "POST",
    headers: { "content-type": req.headers["content-type"] ?? "" },
    body: Readable.toWeb(req) as ReadableStream<Uint8Array>,
    duplex: "half",
  };
  try {
    return await new globalThis.Request("http://api.local/upload", init).formData();
  } catch {
    throw invalidInput("The upload could not be read. Send it as multipart/form-data.");
  }
}

function safeFileName(name: string, extension: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  // Keep printable ASCII only: the name ends up in a Content-Disposition header.
  const cleaned = base.replace(/[^\w .()-]/g, "_").replace(/\s+/g, " ").trim().slice(-120);
  if (!cleaned || cleaned.startsWith(".")) return `document.${extension}`;
  return cleaned;
}

/** Checks a received file (size, PDF / PNG / JPEG by its bytes) and returns it with a trusted content type. */
export function acceptDocument(name: string, bytes: Uint8Array<ArrayBuffer>): UploadedFile {
  if (bytes.length === 0) throw invalidInput("Choose a file that contains data.");
  if (bytes.length > maxFileBytes) throw new HttpError(413, "invalid-input", "File is larger than 10 MB.");
  const type = fileTypes.find(({ magic }) => magic.every((byte, index) => bytes[index] === byte));
  if (!type) throw invalidInput("Choose a PDF, PNG or JPEG file.");
  return { name: safeFileName(name, type.extension), contentType: type.contentType, bytes };
}

/** The `file` field of a multipart form, checked. Null when the field is absent. */
export async function formFile(form: FormData, field = "file"): Promise<UploadedFile | null> {
  const value = form.get(field);
  if (value === null) return null;
  if (typeof value === "string") throw invalidInput(`Send ${field} as a file.`);
  return acceptDocument(value.name, new Uint8Array(await value.arrayBuffer()));
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}
