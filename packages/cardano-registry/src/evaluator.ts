import { RegistryError } from "@invoice-veil/shared";
import type { Action, UTxO } from "@meshsdk/core";

export type Evaluation = Omit<Action, "data">[];

export interface EvaluatorVerification {
  tip: { id: string; slot: number; blockNo?: number };
  networkMagic: number;
  synchronized: boolean;
}

export interface EvaluatorAdapter {
  readonly name: "ogmios";
  evaluate(cbor: string, inputs: UTxO[]): Promise<Evaluation>;
  verify(): Promise<EvaluatorVerification>;
}

type EvaluatorOptions = {
  sleep?: (milliseconds: number) => Promise<void>;
};

const MAX_RESPONSE_BYTES = 1_000_000;
const REQUEST_TIMEOUT_MS = 20_000;

export interface ValidationEvidence {
  provider: "ogmios";
  method: "evaluateTransaction";
  httpStatus: number;
  correlationMatches: true;
  rpcCode: 3010;
  failures: { purpose: string; index: number; code: 3012; validationError: string; traces: string[] }[];
}

export class OgmiosValidationError extends RegistryError {
  constructor(readonly evidence: ValidationEvidence) {
    super("script-rejected", "Ogmios returned correlated script validation failure.");
  }
}

export function parseValidationFailure(value: unknown, status: number, secret = ""): ValidationEvidence | null {
  const row = value as any;
  if (!row || row.code !== 3010 || !Array.isArray(row.data) || !row.data.length || row.data.length > 64) return null;
  const failures: ValidationEvidence["failures"] = [];
  for (const item of row.data) {
    const pointer = item?.validator;
    const failure = item?.error;
    if (!pointer || !["spend", "mint", "publish", "withdraw", "vote", "propose"].includes(pointer.purpose) ||
        !safeInteger(pointer.index) || failure?.code !== 3012 ||
        typeof failure.data?.validationError !== "string" || !Array.isArray(failure.data.traces) ||
        !failure.data.traces.every((trace: unknown) => typeof trace === "string")) return null;
    failures.push({ purpose: pointer.purpose, index: pointer.index, code: 3012,
      validationError: diagnostic(failure.data.validationError, secret || undefined),
      traces: failure.data.traces.slice(0, 16).map((trace: string) => diagnostic(trace, secret || undefined)) });
  }
  return { provider: "ogmios", method: "evaluateTransaction", httpStatus: status,
    correlationMatches: true, rpcCode: 3010, failures };
}

function diagnostic(value: string, secret?: string): string {
  const credential = secret ? value.split(secret).join("[redacted-credential]") : value;
  return credential.replace(/\b[0-9a-f]{2,}\b/gi, "[redacted-hex]")
    .replace(/(?:dmtr-api-key|authorization)\s*[:=]\s*[^\s,;]+/gi, "[redacted-header]")
    .replace(/\s+/g, " ").trim().slice(0, 240);
}

function object(value: unknown, message: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new RegistryError("provider-unavailable", message);
  }
  return value as Record<string, unknown>;
}

function credential(value: string): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9._~:-]+$/.test(value)) {
    throw new RegistryError("provider-unavailable", "An Ogmios Preprod credential is required.");
  }
  return value;
}

function ogmiosUrl(value: string): string {
  let parsed: URL;
  try { parsed = new URL(value.trim()); } catch {
    throw new RegistryError("provider-unavailable", "The Ogmios URL is invalid.");
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash ||
      parsed.hostname !== "cardano-preprod-v7.ogmios-m1.dmtr.host" || (parsed.pathname !== "/" && parsed.pathname !== "")) {
    throw new RegistryError("provider-unavailable", "The Ogmios URL must be the approved HTTPS Preprod V7 endpoint.");
  }
  parsed.pathname = "/";
  return parsed.toString();
}

function safeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0;
}

function transientStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

function retryDelay(response: Response, attempt: number): number {
  const value = response.headers.get("retry-after");
  if (value && /^\d+$/.test(value)) return Math.min(2_000, Number(value) * 1_000);
  if (value) {
    const date = Date.parse(value);
    if (Number.isFinite(date)) return Math.min(2_000, Math.max(0, date - Date.now()));
  }
  return Math.min(2_000, 100 * 2 ** attempt);
}

function classifyRpcError(value: unknown): { code: "script-rejected" | "not-found" | "provider-unavailable"; category: string } {
  const data = object(value, "The Ogmios JSON-RPC error is malformed.");
  const identifiers: string[] = [];
  const collect = (entry: unknown, depth = 0): void => {
    if (depth > 4 || entry === null || entry === undefined) return;
    if (typeof entry === "string") {
      if (/^[A-Za-z][A-Za-z0-9_/-]{2,80}$/.test(entry)) identifiers.push(entry.toLowerCase());
      return;
    }
    if (typeof entry !== "object") return;
    for (const [key, item] of Object.entries(entry as Record<string, unknown>)) {
      if (/^(code|error|failure|kind|type|reason|tag|validator|purpose|message)$/i.test(key)) collect(item, depth + 1);
      else if (key === "data" || key === "details" || key === "failures") collect(item, depth + 1);
    }
  };
  collect(data);
  const text = identifiers.join(" ");
  // Only exact Ogmios/ledger failure identifiers are phase-2 evidence. A
  // generic outer error whose message happens to mention a script is not.
  if (/(?:script(?:execution)?failure|scriptfailures|plutus(?:v[123])?failure|validatorfailure|phase2(?:failure|validation))/.test(text)) {
    return { code: "script-rejected", category: "script-rejection" };
  }
  if (/(?:unknowninputs|unknownoutputreference|unknownoutputreferences|alreadyspent|spentinput)/.test(text)) {
    return { code: "not-found", category: "missing-input" };
  }
  if (/(?:unknowntransaction|missingdatum|missingredeemer|missingrequiredscripts|missingcostmodel|invalidcostmodel|cannotcreateevaluationcontext|unsupportedera|incompatibleera|deseriali[sz]ation|malformed|invalidtransaction|invalidexecutionbudget)/.test(text)) {
    return { code: "provider-unavailable", category: "invalid-transaction" };
  }
  if (/(?:notenoughsynced|nodetiptoo old|nodetiptoo.?old|notsynced|not-synchronized)/.test(text.replace(/\s+/g, ""))) {
    return { code: "provider-unavailable", category: "node-unsynchronized" };
  }
  return { code: "provider-unavailable", category: "unknown-evaluation" };
}

function mapEvaluation(value: unknown): Evaluation {
  if (!Array.isArray(value) || value.length === 0) {
    throw new RegistryError(
      "provider-unavailable",
      "The Ogmios evaluation result is empty or malformed."
    );
  }

  const seen = new Set<string>();

  return value.map(entry => {
    const row = object(
      entry,
      "The Ogmios evaluation redeemer is malformed."
    );

    let purpose: unknown;
    let index: unknown;

    // Legacy string-based pointer.
    if (typeof row.validator === "string") {
      const match = /^(spend|mint):(\d+)$/.exec(row.validator);

      if (!match) {
        throw new RegistryError(
          "provider-unavailable",
          "Invalid Ogmios string redeemer pointer."
        );
      }

      purpose = match[1];
      index = Number(match[2]);
    } else {
      // Structured Ogmios redeemer pointer.
      const pointer = object(
        row.validator,
        "The Ogmios redeemer pointer is malformed."
      );

      purpose = pointer.purpose;
      index = pointer.index;
    }

    if (purpose !== "spend" && purpose !== "mint") {
      throw new RegistryError(
        "provider-unavailable",
        "The Ogmios evaluation returned an unexpected redeemer purpose."
      );
    }

    if (
      typeof index !== "number" ||
      !Number.isSafeInteger(index) ||
      index < 0
    ) {
      throw new RegistryError(
        "provider-unavailable",
        "The Ogmios redeemer index is invalid."
      );
    }

    const key = `${purpose}:${index}`;

    if (seen.has(key)) {
      throw new RegistryError(
        "provider-unavailable",
        "The Ogmios evaluation contains a duplicate redeemer pointer."
      );
    }

    seen.add(key);

    const budget = object(
      row.budget,
      "The Ogmios execution budget is malformed."
    );

    if (
      !safeInteger(budget.memory) ||
      !safeInteger(budget.cpu)
    ) {
      throw new RegistryError(
        "provider-unavailable",
        "The Ogmios execution budget is outside the safe integer range."
      );
    }

    return {
      tag: purpose === "spend" ? "SPEND" : "MINT",
      index,
      budget: {
        mem: budget.memory,
        steps: budget.cpu,
      },
    };
  });
}



function tip(value: unknown): { id: string; slot: number; blockNo?: number } {
  const root = object(value, "The Ogmios network tip response is malformed.");
  const candidate = root.tip ?? root;
  const data = object(candidate, "The Ogmios network tip is malformed.");
  const id = data.id ?? data.hash;
  const blockNo = data.blockNo ?? data.blockHeight;
  if (typeof id !== "string" || !/^[0-9a-f]{64}$/i.test(id) || !safeInteger(data.slot) ||
      (blockNo !== undefined && !safeInteger(blockNo))) {
    throw new RegistryError("provider-unavailable", "The Ogmios network tip is malformed.");
  }
  return { id, slot: data.slot, ...(blockNo === undefined ? {} : { blockNo }) };
}

export function ogmiosEvaluator(url: string, apiKey: string, options: EvaluatorOptions = {}): EvaluatorAdapter {
  const base = ogmiosUrl(url);
  const secret = credential(apiKey);
  const sleep = options.sleep ?? (milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)));
  let requestNumber = 0;
  let queue = Promise.resolve();

  async function rpc(method: string, params?: Record<string, unknown>, timeoutMs = REQUEST_TIMEOUT_MS): Promise<unknown> {
    const run = queue.then(async () => {
      const id = `invoice-veil-ogmios-${++requestNumber}`;
      const deadline = Date.now() + timeoutMs;
      for (let attempt = 0; attempt < 3; attempt++) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        let response: Response;
        try {
          response = await fetch(base, {
            method: "POST",
            headers: { "dmtr-api-key": secret, "Content-Type": "application/json" },
            body: JSON.stringify({ jsonrpc: "2.0", method, ...(params ? { params } : {}), id }),
            signal: AbortSignal.timeout(Math.min(REQUEST_TIMEOUT_MS, remaining)),
            redirect: "error",
          });
        } catch {
          if (attempt < 2 && Date.now() < deadline) {
            await sleep(Math.min(200 * 2 ** attempt, Math.max(1, deadline - Date.now())));
            continue;
          }
          throw new RegistryError("provider-unavailable", `Ogmios POST / failed (category=network attempts=${attempt + 1}).`);
        }
        const text = await response.text().catch(() => "");
        if (text.length > MAX_RESPONSE_BYTES) {
          throw new RegistryError("provider-unavailable", "Ogmios returned an oversized response (category=malformed).", "response-too-large");
        }
        let parsed: unknown;
        try { parsed = text ? JSON.parse(text) : undefined; } catch {
          throw new RegistryError("provider-unavailable", "Ogmios returned malformed JSON-RPC data (category=malformed).");
        }
        // Some Ogmios HTTP ports deliver correlated JSON-RPC failures with 400.
        if ((response.status === 400 || response.ok) && method === "evaluateTransaction") {
          const candidate = parsed as Record<string, unknown> | undefined;
          if (candidate?.jsonrpc === "2.0" && candidate.id === id &&
              (candidate.method === undefined || candidate.method === method)) {
            const evidence = parseValidationFailure(candidate.error, response.status, secret);
            if (evidence) throw new OgmiosValidationError(evidence);
          }
        }
        if (!response.ok) {
          if (transientStatus(response.status) && attempt < 2 && Date.now() < deadline) {
            await sleep(Math.min(retryDelay(response, attempt), Math.max(1, deadline - Date.now())));
            continue;
          }
          const category = response.status === 401 || response.status === 403 ? "authentication" :
            response.status === 429 ? "rate-limit" : response.status >= 500 ? "server" : "http";
          throw new RegistryError("provider-unavailable", `Ogmios POST / failed (HTTP ${response.status} category=${category} attempts=${attempt + 1}).`, diagnostic(text, secret));
        }
        const root = object(parsed, "Ogmios returned a malformed JSON-RPC response.");
        if (root.jsonrpc !== "2.0" || root.id !== id || (root.method !== undefined && root.method !== method)) {
          throw new RegistryError("provider-unavailable", "Ogmios returned a mismatched JSON-RPC response (category=correlation).");
        }
        if (root.error !== undefined) {
          const classified = classifyRpcError(root.error);
          const detail = diagnostic(JSON.stringify(root.error), secret);
          throw new RegistryError(classified.code, `Ogmios ${method} failed (category=${classified.category}).`, detail || undefined);
        }
        if (!("result" in root)) throw new RegistryError("provider-unavailable", "Ogmios omitted the JSON-RPC result (category=malformed).");
        return root.result;
      }
      throw new RegistryError("provider-unavailable", `Ogmios ${method} timed out (category=timeout).`);
    });
    queue = run.then(() => undefined, () => undefined);
    return run;
  }

  return {
    name: "ogmios",
    async evaluate(cbor, inputs) {
      if (!/^(?:[0-9a-f]{2})+$/.test(cbor)) {
        throw new RegistryError("provider-unavailable", "Ogmios evaluation requires even-length hexadecimal CBOR.");
      }
      // The registry supplies confirmed query results. Ogmios resolves these from
      // its synchronized ledger; we deliberately do not override them with an
      // additionalUtxoSet because V7 prefers manual entries and could mask datum
      // or spent-input evidence. Unknown inputs remain an explicit not-found error.
      if (!inputs.every(input => /^[0-9a-f]{64}$/.test(input.input.txHash) &&
          Number.isSafeInteger(input.input.outputIndex) && input.input.outputIndex >= 0)) {
        throw new RegistryError("provider-unavailable", "Ogmios evaluation received malformed confirmed input evidence.");
      }
      return mapEvaluation(await rpc("evaluateTransaction", { transaction: { cbor } }));
    },
    async verify() {
      const networkTip = tip(await rpc("queryNetwork/tip"));
      const genesis = object(await rpc("queryNetwork/genesisConfiguration", { era: "shelley" }),
        "The Ogmios Shelley genesis response is malformed.");
      if (genesis.networkMagic !== 1) {
        throw new RegistryError("provider-unavailable", "The configured Ogmios endpoint is not Cardano Preprod.");
      }
      return { tip: networkTip, networkMagic: genesis.networkMagic, synchronized: true };
    },
  };
}
