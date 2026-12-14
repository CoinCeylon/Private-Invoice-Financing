import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, open, readFile, rename, chmod } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { WalletFacade } from "@midnightntwrk/wallet-sdk";
import type { MidnightProverConfig } from "./config.js";

export interface SavedWalletState {
  shielded: string;
  unshielded: string;
  dust: string;
}

interface Checkpoint extends SavedWalletState {
  format: 1;
  scope: string;
  sdkVersion: string;
  savedAt: string;
}

const sdkPackageFile = join(dirname(fileURLToPath(import.meta.resolve("@midnightntwrk/wallet-sdk"))), "../package.json");
const walletSdkVersion: string = JSON.parse(readFileSync(sdkPackageFile, "utf8")).version;

// Scope includes the public wallet identity, all network endpoints and the indexer deployment marker.
// An operator must change MIDNIGHT_INDEXER_DEPLOYMENT_ID after an indexer database rebuild.
export function checkpointScope(config: MidnightProverConfig, address: string): string {
  return createHash("sha256").update(JSON.stringify({
    address, network: config.networkId, sdk: walletSdkVersion, indexer: config.indexerUrl,
    indexerWs: config.indexerWsUrl, node: config.nodeUrl,
    deployment: config.indexerDeploymentId ?? "unspecified",
  })).digest("hex");
}

export function walletStateFile(config: MidnightProverConfig, address: string): string | undefined {
  return config.walletStateDir ? join(config.walletStateDir, `${checkpointScope(config, address)}.json`) : undefined;
}

export function registrationAttemptFile(config: MidnightProverConfig, address: string): string | undefined {
  if (!config.walletStateDir) return undefined;
  const walletId = createHash("sha256").update(`${config.networkId}|${address}`).digest("hex");
  return join(config.walletStateDir, `${walletId}.registration-pending`);
}

/** Public Preview does not attest its indexer database identity; a local label cannot prove cursor compatibility. */
export function checkpointRestoreAllowed(config: MidnightProverConfig): boolean {
  if (!config.indexerOwned || !config.indexerDeploymentId) return false;
  return new URL(config.indexerUrl).hostname.toLowerCase() !== "indexer.preview.midnight.network";
}

export async function loadWalletState(file: string, scope: string): Promise<SavedWalletState | undefined> {
  let raw: string;
  try { raw = await readFile(file, "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  const saved: unknown = JSON.parse(raw);
  if (!saved || typeof saved !== "object") throw new Error("Invalid Midnight wallet checkpoint.");
  const entry = saved as Partial<Checkpoint>;
  if (entry.format !== 1 || entry.scope !== scope || entry.sdkVersion !== walletSdkVersion ||
      ![entry.shielded, entry.unshielded, entry.dust].every((v) => typeof v === "string" && v.length > 0)) {
    throw new Error("Incompatible Midnight wallet checkpoint.");
  }
  return { shielded: entry.shielded!, unshielded: entry.unshielded!, dust: entry.dust! };
}

export async function quarantineWalletState(file: string): Promise<void> {
  try { await rename(file, `${file}.invalid-${Date.now()}-${randomUUID()}`); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
}

const writes = new Map<string, Promise<void>>();
export function saveWalletState(wallet: Pick<WalletFacade, "shielded" | "unshielded" | "dust">, file: string, scope: string): Promise<void> {
  const current = writes.get(file);
  if (current) return current;
  const task = writeWalletState(wallet, file, scope);
  writes.set(file, task);
  void task.finally(() => writes.delete(file)).catch(() => undefined);
  return task;
}

async function writeWalletState(wallet: Pick<WalletFacade, "shielded" | "unshielded" | "dust">, file: string, scope: string): Promise<void> {
  const [shielded, unshielded, dust] = await Promise.all([
    wallet.shielded.serializeState(), wallet.unshielded.serializeState(), wallet.dust.serializeState(),
  ]);
  const checkpoint: Checkpoint = { format: 1, scope, sdkVersion: walletSdkVersion, savedAt: new Date().toISOString(), shielded, unshielded, dust };
  const directory = dirname(file);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700);
  const temporary = `${file}.${randomUUID()}.tmp`;
  const handle = await open(temporary, "wx", 0o600);
  try { await handle.writeFile(JSON.stringify(checkpoint)); await handle.sync(); }
  finally { await handle.close(); }
  await rename(temporary, file);
  await chmod(file, 0o600);
  const dir = await open(directory, "r");
  try {
    await dir.sync();
  } catch (error) {
    // Windows does not support fsync on directory handles; Linux Docker does.
    if (process.platform !== "win32" || (error as NodeJS.ErrnoException).code !== "EPERM") throw error;
  } finally { await dir.close(); }
}
