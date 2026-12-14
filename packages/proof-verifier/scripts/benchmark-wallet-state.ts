// Offline storage benchmark. It does not start a wallet or submit a proof.
import { performance } from "node:perf_hooks";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadWalletState, saveWalletState } from "../dist/wallet-state.js";

const dir = await mkdtemp(join(tmpdir(), "midnight-wallet-bench-"));
const file = join(dir, "state.json");
const scope = "offline-benchmark";
const payload = "x".repeat(1024 * 1024);
const component = (name: string) => ({ serializeState: async () => `${name}${payload}` });
const wallet = { shielded: component("s"), unshielded: component("u"), dust: component("d") };
try {
  const before = process.memoryUsage();
  const cold = performance.now();
  await saveWalletState(wallet as never, file, scope);
  const coldMs = performance.now() - cold;
  const restored = performance.now();
  await loadWalletState(file, scope);
  const restoredMs = performance.now() - restored;
  const writes: number[] = [];
  const reads: number[] = [];
  for (let i = 0; i < 10; i++) {
    let start = performance.now();
    await saveWalletState(wallet as never, file, scope);
    writes.push(performance.now() - start);
    start = performance.now();
    await loadWalletState(file, scope);
    reads.push(performance.now() - start);
  }
  const after = process.memoryUsage();
  const mean = (items: number[]) => Number((items.reduce((a, b) => a + b, 0) / items.length).toFixed(2));
  console.log(JSON.stringify({ kind: "offline-storage-only", stateBytes: payload.length * 3,
    firstWriteMs: Number(coldMs.toFixed(2)), firstReadMs: Number(restoredMs.toFixed(2)),
    repeatedWriteMeanMs: mean(writes), repeatedReadMeanMs: mean(reads),
    rssBeforeMiB: Number((before.rss / 1048576).toFixed(2)),
    rssAfterMiB: Number((after.rss / 1048576).toFixed(2)),
    heapBeforeMiB: Number((before.heapUsed / 1048576).toFixed(2)),
    heapAfterMiB: Number((after.heapUsed / 1048576).toFixed(2)) }));
} finally {
  await rm(dir, { recursive: true, force: true });
}
