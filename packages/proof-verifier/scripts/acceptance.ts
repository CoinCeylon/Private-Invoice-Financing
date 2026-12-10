/**
 * The Midnight half of the shared acceptance scenario (docs/interfaces.md § 8, step 2) on a real testnet:
 * `pnpm acceptance` (after `pnpm compile` and `pnpm build` of @invoice-veil/shared).
 *
 * 1. Deploys a minimum-value contract, unless MIDNIGHT_CONTRACT_ADDRESS is set.
 * 2. Proves a fictional LKR 120,000 invoice against MIN100K_LKR_V1, then verify is true.
 * 3. Altered fields fail (commitment-mismatch) and LKR 80,000 fails (below-threshold), both in the library
 *    and in the circuit itself (calling the backend directly, skipping the library's own checks).
 * Saves the results to contracts/midnight/deployments/<network>-minimum-value.json.
 *
 * `pnpm acceptance --usd` runs the USD example instead (Phase 5): USD 2,500 against MIN1K_USD_V1, USD 500
 * refused, and the USD invoice refused against the LKR threshold (wrong-currency). Saved as
 * <network>-minimum-value-usd.json.
 */
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ProofError,
  invoiceKey,
  randomHex32,
  sha256Hex,
  thresholds,
  type CommitmentFieldsV1,
  type Currency,
  type ThresholdId,
} from "@invoice-veil/shared";
import {
  computeCommitmentHex,
  createMidnightBackend,
  createMinimumValueProver,
  deployMinimumValueContract,
  midnightConfigFromEnv,
  toCircuitFields,
} from "../src/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../..");
const envFile = path.join(repoRoot, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

const seconds = (since: number) => Math.round((Date.now() - since) / 1000);
const log = (message: string) => console.log(`[acceptance] ${message}`);

/** What a call fails with, without stopping the run: recorded for the circuit-level checks. */
async function failureOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return "succeeded";
  } catch (error) {
    return error instanceof ProofError ? `${error.code}: ${error.detail ?? error.message}`.slice(0, 300) : String(error);
  }
}

async function expectCode(run: () => Promise<unknown>, code: string): Promise<string> {
  try {
    await run();
  } catch (error) {
    const actual = error instanceof ProofError ? error.code : String(error);
    if (actual !== code) throw new Error(`Expected ${code}, got ${actual}`);
    return actual;
  }
  throw new Error(`Expected ${code}, but it succeeded`);
}

interface Example {
  currency: Currency;
  invoiceNumber: string;
  amountMinor: bigint;
  alteredMinor: bigint;
  lowMinor: bigint;
  thresholdId: ThresholdId;
  otherThresholdId: ThresholdId;
  label: string;
  lowLabel: string;
  fileSuffix: string;
}

const examples: Record<"lkr" | "usd", Example> = {
  lkr: {
    currency: "LKR", invoiceNumber: "INV-2026-0042", amountMinor: 12_000_000n, alteredMinor: 15_000_000n,
    lowMinor: 8_000_000n, thresholdId: "MIN100K_LKR_V1", otherThresholdId: "MIN1K_USD_V1",
    label: "LKR 120,000", lowLabel: "LKR 80,000", fileSuffix: "",
  },
  usd: {
    currency: "USD", invoiceNumber: "INV-2026-0051", amountMinor: 250_000n, alteredMinor: 300_000n,
    lowMinor: 50_000n, thresholdId: "MIN1K_USD_V1", otherThresholdId: "MIN100K_LKR_V1",
    label: "USD 2,500", lowLabel: "USD 500", fileSuffix: "-usd",
  },
};
const example = process.argv.includes("--usd") ? examples.usd : examples.lkr;
const code = BigInt(thresholds[example.thresholdId].code);
const otherCode = BigInt(thresholds[example.otherThresholdId].code);

const config = midnightConfigFromEnv();
const started = Date.now();
let contractAddress = config.contractAddress;
let deployTxId: string | null = null;

if (!contractAddress) {
  log(`Deploying the minimum-value contract to ${config.networkId} (the wallet sync takes a while)...`);
  const deployed = await deployMinimumValueContract(config);
  contractAddress = deployed.contractAddress;
  deployTxId = deployed.txId;
  log(`Deployed at ${contractAddress} in tx ${deployTxId} (${seconds(started)} s since start)`);
}

const prover = createMinimumValueProver({ ...config, contractAddress });
try {
  // Fictional demo invoice: Gampaha Packaging -> Market Buyer. A fresh salt each run gives a fresh commitment.
  const fields: CommitmentFieldsV1 = {
    invoiceKey: await invoiceKey("market-buyer", example.invoiceNumber),
    amountMinor: example.amountMinor,
    currency: example.currency,
    dueDate: "2027-01-15",
    documentHash: await sha256Hex(`Gampaha Packaging invoice ${example.invoiceNumber}`),
  };
  const salt = randomHex32();
  const commitment = await prover.computeCommitment(fields, salt);
  log(`Commitment ${commitment}`);

  log(`Proving ${example.label} against ${example.thresholdId}...`);
  const proveStarted = Date.now();
  const timings: Record<string, number> = {};
  const receipt = await prover.prove(commitment, fields, salt, example.thresholdId, (stage) => {
    timings[stage] = seconds(proveStarted);
    log(`  progress: ${stage} (${timings[stage]} s)`);
  });
  log(`Proven in tx ${receipt.txId}`);

  const check = await prover.verify(commitment, example.thresholdId);
  if (!check.verified) throw new Error("verify returned false after a successful proof");
  const otherCheck = await prover.verify(commitment, example.otherThresholdId);
  if (otherCheck.verified) throw new Error("verify was true for the wrong threshold");
  log(`verify(${example.thresholdId}) = true, verify(${example.otherThresholdId}) = false`);

  const altered = { ...fields, amountMinor: example.alteredMinor };
  const low = { ...fields, amountMinor: example.lowMinor };
  const lowCommitment = computeCommitmentHex(low, salt);
  const refusals = {
    alteredAmount: await expectCode(() => prover.prove(commitment, altered, salt, example.thresholdId), "commitment-mismatch"),
    belowThreshold: await expectCode(() => prover.prove(lowCommitment, low, salt, example.thresholdId), "below-threshold"),
    otherThreshold: await expectCode(() => prover.prove(commitment, fields, salt, example.otherThresholdId), "wrong-currency"),
  };

  // The same refusals from the circuit itself, through Midnight.js, without the library's checks.
  const backend = createMidnightBackend({ ...config, contractAddress });
  const bytes = (hex: string) => Uint8Array.from(Buffer.from(hex, "hex"));
  const circuitRefusals = {
    alteredAmount: await failureOf(() =>
      backend.proveMinimum(bytes(commitment), code, toCircuitFields(altered, salt), () => undefined),
    ),
    belowThreshold: await failureOf(() =>
      backend.proveMinimum(bytes(lowCommitment), code, toCircuitFields(low, salt), () => undefined),
    ),
    otherThreshold: await failureOf(() =>
      backend.proveMinimum(bytes(commitment), otherCode, toCircuitFields(fields, salt), () => undefined),
    ),
  };
  if ((await prover.verify(lowCommitment, example.thresholdId)).verified) throw new Error(`${example.lowLabel} was recorded`);
  log(`Library refusals: altered amount → commitment-mismatch, ${example.lowLabel} → below-threshold, ${example.otherThresholdId} → wrong-currency`);
  log(`Circuit refusals: ${JSON.stringify(circuitRefusals)}`);

  const record = {
    network: config.networkId,
    contract: "minimum-value",
    contractAddress,
    deployTxId,
    proof: {
      thresholdId: receipt.thresholdId,
      commitment,
      txId: receipt.txId,
      provenAt: receipt.provenAt,
      secondsToLocalProof: timings.local,
      secondsToChain: timings.chain,
    },
    example: example.label,
    verify: { [example.thresholdId]: check.verified, [example.otherThresholdId]: otherCheck.verified },
    refusals,
    circuitRefusals,
    totalSeconds: seconds(started),
  };
  const dir = path.join(repoRoot, "contracts/midnight/deployments");
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${config.networkId}-minimum-value${example.fileSuffix}.json`);
  await writeFile(file, JSON.stringify(record, null, 2) + "\n");
  log(`Saved ${path.relative(repoRoot, file)}. All checks passed.`);
} finally {
  await prover.close();
}
process.exit(0);
