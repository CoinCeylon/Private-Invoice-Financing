import "./env.js";
import { PrismaPg } from "@prisma/adapter-pg";
import { createApp, parseTrustProxy } from "./app.js";
import { createChainServices, createUnavailableChain, parseChainMode, platformParties } from "./chain.js";
import { createExtractionClient } from "./extraction.js";
import { PrismaClient } from "./generated/prisma/client.js";
import { ChainIndexer } from "./indexer.js";
import { BackgroundJobs } from "./jobs.js";
import type { Services } from "./services.js";
import { recoverInterruptedWork, restoreFakeChain } from "./startup.js";

const mode = parseChainMode(process.env.CHAIN_MODE);
const extractionUrl = process.env.EXTRACTION_URL ?? "http://localhost:8000";
const indexerIntervalMs = Number(process.env.INDEXER_INTERVAL_MS ?? 5_000);

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
const chain = await createChainServices(mode).catch((error: unknown) => {
  console.error("Real chain initialization failed. Account services remain available:", error);
  return createUnavailableChain();
});

let lastSlot = -1;
try {
  await recoverInterruptedWork(prisma);
  lastSlot = mode === "fake" ? await restoreFakeChain(prisma, chain) : await ChainIndexer.lastIndexedSlot(prisma);
} catch (error) {
  console.error("Startup recovery failed (is the database up?). Continuing without it:", error);
}

// Only the platform's own entries update invoices (an unavailable chain has no keys and never syncs).
const indexer = new ChainIndexer(prisma, chain.registry, lastSlot, chain.unavailableReason ? undefined : platformParties(chain));
const services: Services = {
  prisma,
  chain,
  extraction: createExtractionClient(extractionUrl),
  jobs: new BackgroundJobs(),
  indexer,
  now: () => new Date(),
};

// Transactions the API submits are confirmed by the indexer; poll for them (and for anything else on chain).
if (!chain.unavailableReason) setInterval(() => {
  indexer.sync().catch((error: unknown) => console.warn("Chain indexer run failed:", error));
}, indexerIntervalMs).unref();

const port = Number(process.env.PORT ?? 4000);
const server = createApp(services, { extractionUrl, trustProxy: parseTrustProxy(process.env.TRUST_PROXY) }).listen(port, () => {
  console.log(`API listening on http://localhost:${port} (CHAIN_MODE=${mode})`);
});

if (mode === "real" && !chain.unavailableReason && "warmup" in chain.prover && typeof chain.prover.warmup === "function") {
  void chain.prover.warmup().catch((error: unknown) => console.error("Midnight wallet startup failed:", error));
}

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  server.close();
  try {
    if (!chain.unavailableReason && "close" in chain.prover && typeof chain.prover.close === "function") {
      await chain.prover.close();
    }
  } finally {
    await prisma.$disconnect();
  }
}
process.once("SIGTERM", () => { void shutdown(); });
process.once("SIGINT", () => { void shutdown(); });
