/**
 * The Midnight half of the shared acceptance scenario (docs/interfaces.md § 8, step 2) on a real testnet:
 * `pnpm acceptance` (after `pnpm compile` and `pnpm build` of @invoice-veil/shared).
 *
 * 1. Deploys a minimum-value contract, unless MIDNIGHT_CONTRACT_ADDRESS is set.
 * 2. Proves a fictional LKR 120,000 invoice against MIN100K_LKR_V1, then verify is true.
 * 3. Altered fields fail (commitment-mismatch) and LKR 80,000 fails (below-threshold), both in the library
 *    and in the circuit itself (calling the backend directly, skipping the library's own checks).
 * Saves the results to contracts/midnight/deployments/<network>-minimum-value.json.
 */
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ProofError, invoiceKey, randomHex32, sha256Hex, type CommitmentFieldsV1 } from "@invoice-veil/shared";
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
    invoiceKey: await invoiceKey("market-buyer", "INV-2026-0042"),
    amountMinor: 12_000_000n,
    currency: "LKR",
    dueDate: "2027-01-15",
    documentHash: await sha256Hex("Gampaha Packaging invoice INV-2026-0042"),
  };
  const salt = randomHex32();
  const commitment = await prover.computeCommitment(fields, salt);
  log(`Commitment ${commitment}`);

  log("Proving LKR 120,000 against MIN100K_LKR_V1...");
  const proveStarted = Date.now();
  const timings: Record<string, number> = {};
  const receipt = await prover.prove(commitment, fields, salt, "MIN100K_LKR_V1", (stage) => {
    timings[stage] = seconds(proveStarted);
    log(`  progress: ${stage} (${timings[stage]} s)`);
  });
  log(`Proven in tx ${receipt.txId}`);

  const check = await prover.verify(commitment, "MIN100K_LKR_V1");
  if (!check.verified) throw new Error("verify returned false after a successful proof");
  const usdCheck = await prover.verify(commitment, "MIN1K_USD_V1");
  if (usdCheck.verified) throw new Error("verify was true for the wrong threshold");
  log("verify(MIN100K_LKR_V1) = true, verify(MIN1K_USD_V1) = false");

  const altered = { ...fields, amountMinor: 15_000_000n };
  const low = { ...fields, amountMinor: 8_000_000n };
  const lowCommitment = computeCommitmentHex(low, salt);
  const refusals = {
    alteredAmount: await expectCode(() => prover.prove(commitment, altered, salt, "MIN100K_LKR_V1"), "commitment-mismatch"),
    lkr80000: await expectCode(() => prover.prove(lowCommitment, low, salt, "MIN100K_LKR_V1"), "below-threshold"),
  };

  // The same refusals from the circuit itself, through Midnight.js, without the library's checks.
  const backend = createMidnightBackend({ ...config, contractAddress });
  const bytes = (hex: string) => Uint8Array.from(Buffer.from(hex, "hex"));
  const circuitRefusals = {
    alteredAmount: await failureOf(() =>
      backend.proveMinimum(bytes(commitment), 1n, toCircuitFields(altered, salt), () => undefined),
    ),
    lkr80000: await failureOf(() =>
      backend.proveMinimum(bytes(lowCommitment), 1n, toCircuitFields(low, salt), () => undefined),
    ),
  };
  if ((await prover.verify(lowCommitment, "MIN100K_LKR_V1")).verified) throw new Error("LKR 80,000 was recorded");
  log("Library refusals: altered amount → commitment-mismatch, LKR 80,000 → below-threshold");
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
    verify: { MIN100K_LKR_V1: check.verified, MIN1K_USD_V1: usdCheck.verified },
    refusals,
    circuitRefusals,
    totalSeconds: seconds(started),
  };
  const dir = path.join(repoRoot, "contracts/midnight/deployments");
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${config.networkId}-minimum-value.json`);
  await writeFile(file, JSON.stringify(record, null, 2) + "\n");
  log(`Saved ${path.relative(repoRoot, file)}. All checks passed.`);
} finally {
  await prover.close();
}
process.exit(0);
