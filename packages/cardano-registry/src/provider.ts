import { cst } from "@meshsdk/core";
import { RegistryError } from "@invoice-veil/shared";
import type { Action, Protocol, UTxO } from "@meshsdk/core";
import type { EvaluatorAdapter, EvaluatorVerification } from "./evaluator.js";
import { ogmiosEvaluator } from "./evaluator.js";

export interface BuildParameters {
  protocol: Partial<Protocol> & Pick<Protocol, "minFeeA" | "minFeeB" | "priceMem" | "priceStep" |
    "coinsPerUtxoSize" | "collateralPercent" | "maxCollateralInputs" | "maxTxSize" |
    "maxValSize" | "maxTxExMem" | "maxTxExSteps">;
  costModels: number[][];
}

export interface AddressTransaction {
  txHash: string;
  txIndex: number;
  blockHeight: number;
  blockTime: number;
}

export interface ChainTransaction extends AddressTransaction {
  blockHash: string;
  slot: number;
  validContract: boolean;
}

export interface HistoricalUTxO extends UTxO {
  collateral: boolean;
  reference: boolean;
}

export interface TransactionIO {
  hash: string;
  inputs: HistoricalUTxO[];
  outputs: HistoricalUTxO[];
}

export interface TransactionRedeemer {
  index: number;
  purpose: "spend" | "mint" | "cert" | "reward" | "vote" | "propose";
  scriptHash: string;
  data: string;
}

export interface RegistryProvider {
  fetchAddressUTxOs(address: string, asset?: string): Promise<UTxO[]>;
  fetchUTxOs(txHash: string, outputIndex: number): Promise<UTxO[]>;
  parameters(): Promise<BuildParameters>;
  evaluate(cbor: string, inputs: UTxO[]): Promise<Omit<Action, "data">[]>;
  fetchLatestBlock?(): Promise<{ hash: string; height: number; slot: number }>;
  fetchAddressTransactions?(address: string, toBlock: number): Promise<AddressTransaction[]>;
  fetchTransaction?(txHash: string, timeoutMs?: number): Promise<ChainTransaction | null>;
  fetchTransactionIO?(txHash: string): Promise<TransactionIO | null>;
  fetchTransactionRedeemers?(txHash: string): Promise<TransactionRedeemer[]>;
  fetchTransactionCbor?(txHash: string): Promise<string | null>;
  submitTx?(cbor: string, expectedTxId: string): Promise<string>;
  wait?(milliseconds: number): Promise<void>;
  readonly evaluatorName?: string;
  verifyNetwork?(): Promise<EvaluatorVerification | null>;
}

type BlockfrostOutput = {
  tx_hash?: string;
  output_index: number;
  address: string;
  amount: UTxO["output"]["amount"];
  inline_datum: string | null;
  data_hash: string | null;
  reference_script_hash: string | null;
};

function utxo(row: BlockfrostOutput & { tx_hash: string }): UTxO {
  if (!row || !/^[0-9a-f]{64}$/.test(row.tx_hash) || !Number.isSafeInteger(row.output_index) ||
      row.output_index < 0 || typeof row.address !== "string" || !Array.isArray(row.amount) ||
      !row.amount.every(asset => asset && typeof asset.unit === "string" && typeof asset.quantity === "string") ||
      !(row.inline_datum === null || typeof row.inline_datum === "string") ||
      !(row.data_hash === null || typeof row.data_hash === "string") ||
      !(row.reference_script_hash === null || typeof row.reference_script_hash === "string")) {
    throw new RegistryError("provider-unavailable", "Invalid Blockfrost UTxO row.");
  }
  return {
    input: { txHash: row.tx_hash, outputIndex: row.output_index },
    output: {
      address: row.address, amount: row.amount,
      plutusData: row.inline_datum ?? undefined,
      dataHash: row.data_hash ?? undefined,
      // Builders avoid funding outputs that carry reference scripts.
      scriptHash: row.reference_script_hash ?? undefined,
    },
  };
}

type BlockfrostInput = BlockfrostOutput & {
  tx_hash: string;
  collateral: boolean;
  reference?: boolean;
};

type ProviderOptions = {
  sleep?: (milliseconds: number) => Promise<void>;
  evaluator?: EvaluatorAdapter;
  now?: () => number;
  random?: () => number;
  readTimeoutMs?: number;
  readAttempts?: number;
  unitsPerSecond?: number;
};

type TransportConfig = {
  base: string;
  authHeader: "project_id" | "dmtr-api-key";
  credential: string;
  provider: "blockfrost" | "demeter";
  paceMs: number;
  verifyPreprod: boolean;
  evaluator?: EvaluatorAdapter;
};

export const DEMETER_PREPROD_URL = "https://cardano-preprod.blockfrost-m1.demeter.run/api/v0/";
/** At most 5,000 UTxOs are read for one address (100 per page). */
export const MAX_ADDRESS_UTXO_PAGES = 50;

function demeterBaseUrl(value: string | undefined): string {
  const raw = value?.trim() || DEMETER_PREPROD_URL;
  let parsed: URL;
  try { parsed = new URL(raw); } catch {
    throw new RegistryError("provider-unavailable", "The Demeter base URL is invalid.");
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash ||
      !["cardano-preprod.blockfrost-m1.demeter.run", "cardano-preprod.blockfrost-m1.dmtr.host"].includes(parsed.hostname)) {
    throw new RegistryError("provider-unavailable", "The Demeter base URL is not an approved Preprod HTTPS endpoint.");
  }
  const path = parsed.pathname.replace(/\/+(?=\/|$)/g, "/").replace(/\/+$/, "");
  if (path !== "" && path !== "/api/v0" && path !== "/api/v0/api/v0") {
    throw new RegistryError("provider-unavailable", "The Demeter base URL must end at /api/v0.");
  }
  parsed.pathname = path === "/api/v0/api/v0" ? "/api/v0/" : `${path || "/api/v0"}/`;
  return parsed.toString();
}

function requireCredential(value: string, provider: string): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9._~:-]+$/.test(value)) {
    throw new RegistryError("provider-unavailable", `A ${provider} Preprod credential is required.`);
  }
  return value;
}

function diagnostic(value: string, secret?: string): string {
  const credential = secret ? value.split(secret).join("[redacted-credential]") : value;
  return credential.replace(/\b[0-9a-f]{2,}\b/gi, "[redacted-hex]")
    .replace(/(?:project_id|dmtr-api-key|authorization)\s*[:=]\s*[^\s,;]+/gi, "[redacted-header]")
    .replace(/\s+/g, " ").trim().slice(0, 240);
}

type SubmissionClassification = {
  code: "script-rejected" | "not-found" | "insufficient-funds" | "missing-signature" |
    "provider-unavailable" | "submit-failed";
  category: string;
  definite: boolean;
};

/**
 * Blockfrost/Demeter submission responses are not a stable error protocol. In
 * particular, an HTTP 500 body containing the word "script" is not evidence
 * of phase-2 failure. Keep the classifier deliberately narrow and let
 * ambiguous responses retain the transaction id for reconciliation.
 */
function classifySubmission(status: number | undefined, detail: string): SubmissionClassification {
  if (status === undefined) return { code: "submit-failed", category: "network", definite: false };
  if (status >= 500 || status === 408) return { code: "submit-failed", category: status >= 500 ? "server" : "timeout", definite: false };
  if (status === 401 || status === 402 || status === 403 || status === 418) {
    return { code: "provider-unavailable", category: "authentication", definite: true };
  }
  if (status === 429) return { code: "provider-unavailable", category: "rate-limit", definite: true };

  const text = detail.toLowerCase();
  if (/badinputs(?:utxo)?|unknowninputs|unknownoutputreference|unknown output reference|already[\s_-]*spent|utxo[^\n]{0,32}not[\s_-]*found/.test(text)) {
    return { code: "not-found", category: "missing-input", definite: true };
  }
  if (/missingrequiredsignatures|missing required signatures|missingvkeywitnesses|missing vkey witnesses|invalid signature/.test(text)) {
    return { code: "missing-signature", category: "missing-signature", definite: true };
  }
  if (/feetoosmall|fee too small|valuenotconserved|value not conserved|collateral[^\n]{0,48}(?:too small|insufficient|invalid)|insufficient(?:funds|fee|collateral)|max tx size|maximum transaction size/.test(text)) {
    return { code: "insufficient-funds", category: "fee-value-collateral", definite: true };
  }
  // These identifiers indicate a validator/Plutus phase-2 result, rather
  // than merely mentioning a script in a transport error.
  if (/scriptexecutionfailure|scriptfailures|plutus(?:v[123])?failure|validatorfailure|phase[\s-]*2[^\n]{0,24}(?:failure|failed|rejected)/.test(text)) {
    return { code: "script-rejected", category: "phase-2-validator", definite: true };
  }
  if (/scriptintegrity(?:hash)?mismatch|missingrequiredscripts|missing required scripts|missingcostmodel|missing cost model|invalidcostmodel|invalid redeemer|missing redeemer|invalid execution budget|validationtagmismatch/.test(text)) {
    return { code: "provider-unavailable", category: "transaction-integrity-or-context", definite: true };
  }
  if (/mempool|ledger rejected|transaction rejected|bad transaction/.test(text)) {
    return { code: "submit-failed", category: "mempool-rejected", definite: true };
  }
  return { code: "submit-failed", category: "unknown-http", definite: false };
}

/**
 * Blockfrost transport for Mesh. Mesh 1.9.1's address-query adapter converts
 * every error to an empty array, which is unsafe for registration pre-checks.
 */
function compatibleProvider(config: TransportConfig, options: ProviderOptions = {}): RegistryProvider {
  const { base, authHeader, credential, provider } = config;
  const evaluator = config.evaluator ?? options.evaluator;
  const sleep = options.sleep ?? (milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)));
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  const readTimeout = options.readTimeoutMs ?? (provider === "demeter" ? 180_000 : 20_000);
  const attempts = options.readAttempts ?? 3;
  const units = options.unitsPerSecond ?? 3;
  if (!Number.isFinite(units) || units < 0.1 || units > 5) throw new RegistryError("provider-unavailable", "Demeter pacing must be between 0.1 and 5 units per second.");
  const paceMs = provider === "demeter" ? Math.ceil(1000 / units) : config.paceMs;
  if (!Number.isInteger(attempts) || attempts < 1 || attempts > 5 || !Number.isFinite(readTimeout) || readTimeout < 1 || readTimeout > 300_000)
    throw new RegistryError("provider-unavailable", "Invalid bounded provider retry configuration.");
  const datumCache = new Map<string, unknown>();
  const pendingDatums = new Map<string, Promise<unknown>>();
  let queued = 0;
  let cooldownUntil = 0;
  let nextRequestAt = 0;
  let pacing = Promise.resolve();
  let networkCheck: Promise<void> | undefined;

  function observeRateLimit(response: Response): void {
    if (provider !== "demeter" || response.status !== 429) return;
    const retry = response.headers.get("retry-after");
    const delay = retry && /^\d+$/.test(retry) ? Number(retry) * 1000 : retry ? Date.parse(retry) - now() : NaN;
    cooldownUntil = Math.max(cooldownUntil, now() + (Number.isFinite(delay) ? Math.max(0, delay) : 60_000 + Math.floor(random() * 5_000)));
  }

  async function pace(weight: number, maximumDelay = Number.POSITIVE_INFINITY): Promise<void> {
    if (config.paceMs === 0) return;
    if (queued >= 128) throw new RegistryError("provider-unavailable", "Provider request queue is full.");
    queued++;
    const deadline = now() + maximumDelay;
    const scheduled = pacing.then(async () => {
      const delay = Math.max(0, Math.max(nextRequestAt, cooldownUntil) - now());
      if (now() + delay >= deadline) {
        throw new RegistryError("provider-unavailable", "The Cardano provider request deadline cannot cover queued pacing/cooldown; rate limits may reflect shared-port or daily quota exhaustion.");
      }
      const observedCooldown = cooldownUntil;
      if (delay > 0) await sleep(delay);
      // A concurrent response may extend the cooldown while this caller sleeps.
      let observed = observedCooldown;
      while (cooldownUntil > observed) {
        observed = cooldownUntil;
        const extra = Math.max(0, observed - now());
        if (now() + extra >= deadline) throw new RegistryError("provider-unavailable", "Rate-limit cooldown exceeds request deadline; shared-port or daily quota may be exhausted.");
        if (extra) await sleep(extra);
      }
      nextRequestAt = Math.max(now(), nextRequestAt) + paceMs * weight;
    });
    pacing = scheduled.catch(() => undefined);
    try { await scheduled; } finally { queued--; }
  }

  async function ensurePreprod(timeoutMs: number): Promise<void> {
    if (!config.verifyPreprod) return;
    networkCheck ??= request("genesis", undefined, false, timeoutMs, 1, true).then(value => {
      const genesis = object(value, "Invalid provider genesis response.");
      if (genesis.network_magic !== 1) {
        throw new RegistryError("provider-unavailable", "The configured Cardano provider is not Preprod.");
      }
    }).catch(error => {
      networkCheck = undefined;
      throw error;
    });
    await networkCheck;
  }

  async function request(path: string, body?: object, allowMissing = false, timeoutMs = readTimeout, weight = 1, skipNetworkCheck = false): Promise<unknown> {
    const hash = /^scripts\/datum\/([0-9a-f]{64})\/cbor$/.exec(path)?.[1];
    if (!hash || body !== undefined) return transport(path, body, allowMissing, timeoutMs, weight, skipNetworkCheck);
    if (datumCache.has(hash)) return structuredClone(datumCache.get(hash));
    let pending = pendingDatums.get(hash);
    if (!pending) {
      if (pendingDatums.size >= 128) throw new RegistryError("provider-unavailable", "Datum request queue is full.");
      pending = transport(path, body, allowMissing, timeoutMs, weight, skipNetworkCheck).then(value => {
        const data = object(value, "Invalid datum evidence.");
        try {
          if (typeof data.cbor !== "string" || String(cst.PlutusData.fromCbor(data.cbor).hash()) !== hash) throw new Error();
        } catch { throw new RegistryError("provider-unavailable", "Datum evidence hash mismatch."); }
        if (datumCache.size >= 256) datumCache.delete(datumCache.keys().next().value!);
        datumCache.set(hash, value);
        return value;
      }).finally(() => pendingDatums.delete(hash));
      pendingDatums.set(hash, pending);
    }
    return structuredClone(await pending);
  }

  async function transport(
    path: string, body?: object, allowMissing = false, timeoutMs = readTimeout, weight = 1, skipNetworkCheck = false,
  ): Promise<unknown> {
    const overallDeadline = now() + Math.max(1, timeoutMs);
    if (!skipNetworkCheck) await ensurePreprod(Math.max(1, overallDeadline - now()));
    const read = body === undefined;
    const deadline = overallDeadline;
    let status: number | undefined;
    let responseDetail = "";
    let retryAfter = "";
    for (let attempt = 0; attempt < (read ? attempts : 1); attempt++) {
      try {
        const remaining = deadline - now();
        if (remaining <= 0) break;
        await pace(weight, remaining);
        const requestRemaining = deadline - now();
        if (requestRemaining <= 0) break;
        const response = await fetch(base + path, {
          method: read ? "GET" : "POST",
          headers: { [authHeader]: credential, "Content-Type": "application/json" },
          body: read ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(Math.max(1, Math.min(20_000, requestRemaining))),
          redirect: "error",
        });
        observeRateLimit(response);
        if (allowMissing && response.status === 404) return null;
        if (response.ok) {
          try {
            return await response.json();
          } catch {
            throw new RegistryError("provider-unavailable", "The Cardano Preprod provider returned malformed JSON.");
          }
        }
        status = response.status;
        retryAfter = response.headers.get("retry-after") ?? "";
        responseDetail = diagnostic(await response.text().catch(() => ""), credential);
        const transient = response.status === 408 || response.status === 429 || response.status >= 500;

        const retry = response.headers.get("retry-after");
        const seconds = retry && /^\d+$/.test(retry) ? Number(retry) : null;
        const dateDelay = retry && seconds === null ? Date.parse(retry) - now() : Number.NaN;
        const delay = seconds !== null ? seconds * 1_000 : Number.isFinite(dateDelay) ? Math.max(0, dateDelay) : 100 * 2 ** attempt;
        if (status === 429 && provider === "demeter") {
          const cooldown = retry ? delay : Math.min(120_000, 60_000 * 2 ** attempt) + Math.floor(random() * 5_000);
          cooldownUntil = Math.max(cooldownUntil, now() + cooldown);
        }
        if (!transient || attempt === attempts - 1 || !read) break;
        const retryRemaining = deadline - now();
        if (retryRemaining <= 0) break;
        if (status !== 429 || provider !== "demeter") await sleep(Math.min(delay, retryRemaining));
      } catch (error) {
        if (error instanceof RegistryError) throw error;
        if (!read || attempt === attempts - 1) break;
        const remaining = deadline - now();
        if (remaining <= 0) break;
        await sleep(Math.min(100 * 2 ** attempt, remaining));
      }
    }
    const method = read ? "GET" : "POST";
    const category = status === undefined ? "network" : status === 401 || status === 403 ? "authentication" :
      status === 408 || status === 429 ? "rate-limit" : status >= 500 ? "server" : "http";
    const suffix = [status === undefined ? "network" : `HTTP ${status}`, `category=${category}`, `attempt-limit=${read ? attempts : 1}`,
      retryAfter ? `retry-after=${diagnostic(retryAfter, credential)}` : "",
      responseDetail ? `detail=${responseDetail}` : ""].filter(Boolean).join(" ");
    throw new RegistryError("provider-unavailable", `${provider} ${method} ${path} failed (${suffix}).${status === 429 ? " Rate limit persists; shared-port or daily quota may be exhausted." : ""}`, responseDetail || undefined);
  }

  function mapEvaluation(value: unknown): Omit<Action, "data">[] {
    const data = object(value, "The provider returned a malformed evaluation response.") as {
      result?: { EvaluationResult?: Record<string, { memory: number; steps: number }>; EvaluationFailure?: Record<string, unknown> };
      EvaluationResult?: Record<string, { memory: number; steps: number }>;
      EvaluationFailure?: Record<string, unknown>;
    };
    const resultValue = data.result ?? data;
    if (!resultValue || typeof resultValue !== "object" || Array.isArray(resultValue)) {
      throw new RegistryError("provider-unavailable", "The provider returned a malformed evaluation response.");
    }
    const result = resultValue as {
      EvaluationResult?: Record<string, { memory: number; steps: number }>;
      EvaluationFailure?: unknown;
    };
    const failure = result.EvaluationFailure;
    if (failure && typeof failure === "object" && !Array.isArray(failure) && "ScriptFailures" in failure) {
      throw new RegistryError("script-rejected", "The registry validator rejected this transaction.");
    }
    if (failure && typeof failure === "object" && !Array.isArray(failure) && "UnknownInputs" in failure) {
      throw new RegistryError("not-found", "The provider could not resolve an evaluation input.");
    }
    if (!result.EvaluationResult || typeof result.EvaluationResult !== "object") {
      throw new RegistryError("provider-unavailable", "The provider did not return usable evaluation results.");
    }
    return Object.entries(result.EvaluationResult).map(([pointer, budget]) => {
      const match = /^(spend|mint):(\d+)$/.exec(pointer);
      if (!match || !budget || typeof budget !== "object" ||
          !Number.isSafeInteger((budget as { memory?: unknown }).memory) ||
          (budget as { memory: number }).memory < 0 ||
          !Number.isSafeInteger((budget as { steps?: unknown }).steps) ||
          (budget as { steps: number }).steps < 0) {
        throw new RegistryError("provider-unavailable", "Unexpected evaluator response.");
      }
      return { tag: match[1] === "spend" ? "SPEND" : "MINT", index: Number(match[2]),
        budget: { mem: (budget as { memory: number }).memory, steps: (budget as { steps: number }).steps } };
    });
  }

  async function demeterEvaluation(cbor: string): Promise<Omit<Action, "data">[]> {
    if (!/^(?:[0-9a-f]{2})+$/.test(cbor)) {
      throw new RegistryError("provider-unavailable", "Demeter evaluation requires even-length hexadecimal CBOR.");
    }
    await ensurePreprod(20_000);
    await pace(10, 20_000);
    let response: Response;
    try {
      response = await fetch(base + "utils/txs/evaluate", {
        method: "POST", headers: { [authHeader]: credential, "Content-Type": "application/cbor" },
        body: cbor, signal: AbortSignal.timeout(20_000), redirect: "error",
      });
    } catch {
      throw new RegistryError("provider-unavailable", "Demeter POST /utils/txs/evaluate failed (network).");
    }
    const text = await response.text().catch(() => "");
    let parsed: unknown;
    try { parsed = text ? JSON.parse(text) : undefined; } catch { parsed = undefined; }
    if (parsed && !response.ok) {
      try { return mapEvaluation(parsed); } catch (error) {
        if (error instanceof RegistryError && ["script-rejected", "not-found"].includes(error.code)) throw error;
      }
    }
    if (!response.ok) {
      const detail = diagnostic(text, credential);
      // HTTP 5xx (including a body that mentions a script) is transport or
      // provider evidence, not proof of a validator result.
      observeRateLimit(response);
      if (response.status >= 500 || response.status === 408 || response.status === 429 ||
          /scriptexecutionfailure|scriptfailures|plutus(?:v[123])?failure|validatorfailure/.test(text.toLowerCase())) {
        if (response.status < 500 && response.status !== 408 && response.status !== 429 &&
            /scriptexecutionfailure|scriptfailures|plutus(?:v[123])?failure|validatorfailure/.test(text.toLowerCase())) {
          throw new RegistryError("script-rejected", "The registry validator rejected this transaction.", detail || undefined);
        }
      }
      if (/unknowninputs|unknownoutputreference|badinputs|unavailable\s+input/i.test(text)) {
        throw new RegistryError("not-found", "The provider could not resolve an evaluation input.", detail || undefined);
      }
      const retryAfter = response.headers.get("retry-after");
      const category = response.status === 401 || response.status === 403 ? "authentication" :
        response.status === 408 || response.status === 429 ? "rate-limit" : response.status >= 500 ? "server" : "http";
      const suffix = [`HTTP ${response.status}`, `category=${category}`, "attempts=1",
        retryAfter ? `retry-after=${diagnostic(retryAfter, credential)}` : ""]
        .filter(Boolean).join(" ");
      throw new RegistryError("provider-unavailable", `Demeter POST /utils/txs/evaluate failed (${suffix}).`, detail || undefined);
    }
    if (!parsed) {
      throw new RegistryError("provider-unavailable",
        `Demeter POST /utils/txs/evaluate failed (HTTP ${response.status} category=malformed attempts=1).`,
        diagnostic(text, credential) || undefined);
    }
    try {
      return mapEvaluation(parsed);
    } catch (error) {
      if (error instanceof RegistryError && error.code !== "provider-unavailable") throw error;
      throw new RegistryError("provider-unavailable",
        `Demeter POST /utils/txs/evaluate failed (HTTP ${response.status} category=malformed attempts=1).`,
        diagnostic(text, credential) || undefined);
    }
  }

  function object(value: unknown, message: string): Record<string, unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new RegistryError("provider-unavailable", message);
    }
    return value as Record<string, unknown>;
  }

  function safeInteger(value: unknown): value is number {
    return Number.isSafeInteger(value) && Number(value) >= 0;
  }

  function historical(row: BlockfrostOutput & { tx_hash: string }, collateral: boolean, reference: boolean): HistoricalUTxO {
    return { ...utxo(row), collateral, reference };
  }

  return {
    evaluatorName: evaluator?.name ?? provider,
    async verifyNetwork() {
      await ensurePreprod(20_000);
      return evaluator ? evaluator.verify() : null;
    },
    async fetchAddressUTxOs(address, asset) {
      const results: UTxO[] = [];
      const path = `addresses/${encodeURIComponent(address)}/utxos${asset ? "/" + encodeURIComponent(asset) : ""}`;
      // Anyone can send dust to a public wallet address: bound the pages read so a flooded wallet fails
      // quickly with a clear error instead of stalling every transaction built from it.
      for (let page = 1; page <= MAX_ADDRESS_UTXO_PAGES; page++) {
        const data = await request(`${path}?count=100&page=${page}`, undefined, page === 1);
        if (data === null) return [];
        if (!Array.isArray(data)) throw new RegistryError("provider-unavailable", "Invalid UTxO response.");
        results.push(...data.map(row => utxo(row as BlockfrostOutput & { tx_hash: string })));
        if (data.length < 100) return results;
      }
      throw new RegistryError("provider-unavailable",
        `The address holds more than ${MAX_ADDRESS_UTXO_PAGES * 100} UTxOs. Consolidate the wallet before building transactions.`);
    },
    async fetchUTxOs(txHash, outputIndex) {
      const data = await request(`txs/${txHash}/utxos`, undefined, true) as { outputs: BlockfrostOutput[] } | null;
      if (data === null) return [];
      if (!Array.isArray(data.outputs)) throw new RegistryError("provider-unavailable", "Invalid transaction outputs response.");
      return data.outputs.filter(row => row.output_index === outputIndex).map(row => utxo({ ...row, tx_hash: txHash }));
    },
    async fetchLatestBlock() {
      const data = object(await request("blocks/latest"), "Invalid latest block response.");
      if (typeof data.hash !== "string" || !/^[0-9a-f]{64}$/.test(data.hash) ||
          !safeInteger(data.height) || !safeInteger(data.slot)) {
        throw new RegistryError("provider-unavailable", "Invalid latest block response.");
      }
      return { hash: data.hash, height: data.height, slot: data.slot };
    },
    async fetchAddressTransactions(address, toBlock) {
      if (!safeInteger(toBlock)) throw new RegistryError("provider-unavailable", "Invalid history anchor.");
      const records = new Map<string, AddressTransaction>();
      let previous: AddressTransaction | undefined;
      const path = `addresses/${encodeURIComponent(address)}/transactions`;
      for (let page = 1; page <= 100_000; page++) {
        const data = await request(`${path}?order=asc&count=100&page=${page}&to=${toBlock}`, undefined, page === 1);
        if (data === null) return [];
        if (!Array.isArray(data)) throw new RegistryError("provider-unavailable", "Invalid address history response.");
        for (const value of data) {
          const row = object(value, "Invalid address history row.");
          if (typeof row.tx_hash !== "string" || !/^[0-9a-f]{64}$/.test(row.tx_hash) ||
              !safeInteger(row.tx_index) || !safeInteger(row.block_height) || !safeInteger(row.block_time) ||
              row.block_time > 8_640_000_000_000 ||
              row.block_height > toBlock) {
            throw new RegistryError("provider-unavailable", "Invalid address history row.");
          }
          const next = { txHash: row.tx_hash, txIndex: row.tx_index,
            blockHeight: row.block_height, blockTime: row.block_time };
          const existing = records.get(next.txHash);
          if (existing) {
            if (JSON.stringify(existing) !== JSON.stringify(next)) {
              throw new RegistryError("provider-unavailable", "Conflicting transaction history rows.");
            }
            continue;
          }
          if (previous && (next.blockHeight < previous.blockHeight ||
              (next.blockHeight === previous.blockHeight && next.txIndex < previous.txIndex))) {
            throw new RegistryError("provider-unavailable", "Address history changed during pagination.");
          }
          records.set(next.txHash, next);
          previous = next;
        }
        if (data.length < 100) return [...records.values()];
      }
      throw new RegistryError("provider-unavailable", "Address history exceeded the safe pagination limit.");
    },
    async fetchTransaction(txHash, timeoutMs) {
      const value = await request(`txs/${txHash}`, undefined, true, timeoutMs);
      if (value === null) return null;
      const data = object(value, "Invalid transaction response.");
      if (data.hash !== txHash || typeof data.block !== "string" || !/^[0-9a-f]{64}$/.test(data.block) ||
          !safeInteger(data.block_height) || !safeInteger(data.block_time) || data.block_time > 8_640_000_000_000 || !safeInteger(data.slot) ||
          !safeInteger(data.index) || typeof data.valid_contract !== "boolean") {
        throw new RegistryError("provider-unavailable", "Invalid transaction response.");
      }
      return { txHash, txIndex: data.index, blockHeight: data.block_height,
        blockTime: data.block_time, blockHash: data.block, slot: data.slot,
        validContract: data.valid_contract };
    },
    async fetchTransactionIO(txHash) {
      const value = await request(`txs/${txHash}/utxos`, undefined, true);
      if (value === null) return null;
      const data = object(value, "Invalid transaction UTxO response.");
      if (data.hash !== txHash || !Array.isArray(data.inputs) || !Array.isArray(data.outputs)) {
        throw new RegistryError("provider-unavailable", "Invalid transaction UTxO response.");
      }
      try {
        return {
          hash: txHash,
          inputs: data.inputs.map(value => {
            const row = value as BlockfrostInput;
            if (typeof row.collateral !== "boolean") throw new Error("Invalid input flags");
            return historical(row, row.collateral, row.reference === true);
          }),
          outputs: data.outputs.map(value => {
            const row = value as BlockfrostOutput & { collateral?: boolean };
            return historical({ ...row, tx_hash: txHash }, row.collateral === true, false);
          }),
        };
      } catch {
        throw new RegistryError("provider-unavailable", "Invalid transaction UTxO response.");
      }
    },
    async fetchTransactionRedeemers(txHash) {
      const value = await request(`txs/${txHash}/redeemers`, undefined, true);
      if (value === null) return [];
      if (!Array.isArray(value)) throw new RegistryError("provider-unavailable", "Invalid redeemer response.");
      const results: TransactionRedeemer[] = [];
      const decoded = new Map<string, string>();
      for (const item of value) {
        const row = object(item, "Invalid redeemer response.");
        if (!safeInteger(row.tx_index) || !["spend", "mint", "cert", "reward", "vote", "propose"].includes(String(row.purpose)) ||
            typeof row.script_hash !== "string" || !/^[0-9a-f]{56}$/.test(row.script_hash) ||
            typeof row.redeemer_data_hash !== "string" || !/^[0-9a-f]{64}$/.test(row.redeemer_data_hash)) {
          throw new RegistryError("provider-unavailable", "Invalid redeemer response.");
        }
        let data = decoded.get(row.redeemer_data_hash);
        if (!data) {
          const datum = object(await request(`scripts/datum/${row.redeemer_data_hash}/cbor`), "Invalid redeemer data response.");
          if (typeof datum.cbor !== "string" || !/^(?:[0-9a-f]{2})+$/.test(datum.cbor)) {
            throw new RegistryError("provider-unavailable", "Invalid redeemer data response.");
          }
          data = datum.cbor;
          decoded.set(row.redeemer_data_hash, data);
        }
        results.push({ index: row.tx_index, purpose: row.purpose as TransactionRedeemer["purpose"],
          scriptHash: row.script_hash, data });
      }
      return results;
    },
    async fetchTransactionCbor(txHash) {
      const value = await request(`txs/${txHash}/cbor`, undefined, true);
      if (value === null) return null;
      const data = object(value, "Invalid transaction CBOR response.");
      if (typeof data.cbor !== "string" || !/^(?:[0-9a-f]{2})+$/.test(data.cbor)) {
        throw new RegistryError("provider-unavailable", "Invalid transaction CBOR response.");
      }
      return data.cbor;
    },
    async submitTx(cbor, expectedTxId) {
      try {
        await ensurePreprod(20_000);
        await pace(1);
        const response = await fetch(base + "tx/submit", {
          method: "POST",
          headers: { [authHeader]: credential, "Content-Type": "application/cbor" },
          body: Buffer.from(cbor, "hex"),
          signal: AbortSignal.timeout(20_000),
          redirect: "error",
        });
        observeRateLimit(response);
        if (response.ok) {
          let txId: unknown;
          try { txId = await response.json(); }
          catch { throw new RegistryError("provider-unavailable", "The provider returned malformed submission data."); }
          if (typeof txId !== "string" || !/^[0-9a-f]{64}$/.test(txId)) {
            throw new RegistryError("provider-unavailable", "The provider returned malformed submission data.");
          }
          return txId;
        }
        const rawDetail = await response.text().catch(() => "");
        const detail = diagnostic(rawDetail, credential);
        const classification = classifySubmission(response.status, rawDetail);
        const outcome = classification.definite ? "definite" : "ambiguous";
        const context = `provider=${provider} status=${response.status} category=${classification.category} outcome=${outcome} ledger=${expectedTxId}`;
        if (!classification.definite) {
          throw new RegistryError("submit-failed",
            `Transaction submission outcome is uncertain; reconcile the original transaction ID (${context}${detail ? ` detail=${detail}` : ""}).`, expectedTxId);
        }
        const message = classification.code === "script-rejected"
          ? "The registry validator rejected the submitted transaction."
          : classification.code === "not-found"
            ? "A submitted transaction input is no longer available."
            : classification.code === "insufficient-funds"
              ? "The submitted transaction has insufficient fees, value or collateral."
              : classification.code === "missing-signature"
                ? "The submitted transaction is missing a required signature."
                : classification.code === "provider-unavailable"
                  ? "The provider rejected the transaction context or integrity checks."
                  : "The Preprod mempool rejected the signed transaction.";
        throw new RegistryError(classification.code, `${message} (${context}${detail ? ` detail=${detail}` : ""}).`, detail || expectedTxId);
      } catch (error) {
        if (error instanceof RegistryError) throw error;
        throw new RegistryError("submit-failed",
          "Transaction submission outcome is uncertain; reconcile the original transaction ID (provider=unknown category=network outcome=ambiguous).", expectedTxId);
      }
    },
    wait: sleep,
    async parameters() {
      const data = await request("epochs/latest/parameters") as Record<string, unknown>;
      const models = data.cost_models_raw as Record<string, number[]> | undefined;
      if (data.protocol_major !== undefined && data.protocol_major !== 11) {
        throw new RegistryError("provider-unavailable", "The provider returned unsupported Cardano protocol parameters.");
      }
      if (!models || ![models.PlutusV1, models.PlutusV2, models.PlutusV3].every(model =>
        Array.isArray(model) && model.every(value => Number.isSafeInteger(value)))) {
        throw new RegistryError("provider-unavailable", "The provider returned incomplete Plutus cost models.");
      }
      return {
        protocol: {
          minFeeA: Number(data.min_fee_a), minFeeB: Number(data.min_fee_b),
          priceMem: Number(data.price_mem), priceStep: Number(data.price_step),
          coinsPerUtxoSize: Number(data.coins_per_utxo_size),
          maxTxSize: Number(data.max_tx_size), maxValSize: Number(data.max_val_size),
          collateralPercent: Number(data.collateral_percent),
          maxCollateralInputs: Number(data.max_collateral_inputs),
          maxTxExMem: String(data.max_tx_ex_mem), maxTxExSteps: String(data.max_tx_ex_steps),
        },
        costModels: [models.PlutusV1, models.PlutusV2, models.PlutusV3],
      };
    },
    async evaluate(cbor, inputs) {
      if (evaluator) {
        await ensurePreprod(20_000);
        return evaluator.evaluate(cbor, inputs);
      }
      if (provider === "demeter") return demeterEvaluation(cbor);
      return mapEvaluation(await request("utils/txs/evaluate/utxos", { cbor, additionalUtxoSet: [] }, false, 20_000, 10));
    },
  };
}

export function blockfrostProvider(projectId: string, options: ProviderOptions = {}): RegistryProvider {
  return compatibleProvider({
    base: "https://cardano-preprod.blockfrost.io/api/v0/",
    authHeader: "project_id",
    credential: requireCredential(projectId, "Blockfrost"),
    provider: "blockfrost",
    paceMs: 0,
    verifyPreprod: false,
  }, options);
}

export function demeterProvider(apiKey: string, options: ProviderOptions = {}): RegistryProvider {
  return compatibleProvider({
    base: DEMETER_PREPROD_URL,
    authHeader: "project_id",
    credential: requireCredential(apiKey, "Demeter"),
    provider: "demeter",
    paceMs: 334,
    verifyPreprod: true,
  }, options);
}

export function providerFromEnvironment(
  environment: Record<string, string | undefined>, options: ProviderOptions = {},
): RegistryProvider {
  if (environment.CARDANO_NETWORK !== "preprod") {
    throw new RegistryError("provider-unavailable", "CARDANO_NETWORK must explicitly be preprod.");
  }
  const evaluatorSelection = environment.CARDANO_EVALUATOR?.trim();
  if (evaluatorSelection && evaluatorSelection !== "ogmios") {
    throw new RegistryError("provider-unavailable", "CARDANO_EVALUATOR must be ogmios when explicitly configured.");
  }
  const evaluator = evaluatorSelection === "ogmios"
    ? ogmiosEvaluator(environment.OGMIOS_URL ?? "", environment.OGMIOS_API_KEY ?? "", options)
    : undefined;
  if (environment.CARDANO_PROVIDER === "demeter") {
    options = { ...options,
      ...(environment.DEMETER_REQUEST_UNITS_PER_SECOND ? { unitsPerSecond: Number(environment.DEMETER_REQUEST_UNITS_PER_SECOND) } : {}),
      ...(environment.DEMETER_READ_TIMEOUT_MS ? { readTimeoutMs: Number(environment.DEMETER_READ_TIMEOUT_MS) } : {}),
      ...(environment.DEMETER_READ_ATTEMPTS ? { readAttempts: Number(environment.DEMETER_READ_ATTEMPTS) } : {}),
    };
    return compatibleProvider({
      base: demeterBaseUrl(environment.DEMETER_BASE_URL),
      authHeader: "project_id",
      credential: requireCredential(environment.DEMETER_API_KEY ?? "", "Demeter"),
      provider: "demeter",
      paceMs: 334,
      verifyPreprod: true,
      evaluator,
    }, options);
  }
  if (environment.CARDANO_PROVIDER === "blockfrost") {
    const projectId = environment.BLOCKFROST_PROJECT_ID ?? "";
    if (!/^preprod[A-Za-z0-9]+$/.test(projectId)) {
      throw new RegistryError("provider-unavailable", "A Blockfrost Preprod project ID is required.");
    }
    return compatibleProvider({
      base: "https://cardano-preprod.blockfrost.io/api/v0/",
      authHeader: "project_id",
      credential: requireCredential(projectId, "Blockfrost"),
      provider: "blockfrost",
      paceMs: 0,
      verifyPreprod: false,
      evaluator,
    }, options);
  }
  throw new RegistryError("provider-unavailable", "CARDANO_PROVIDER must explicitly be demeter or blockfrost.");
}
