// Everything a request handler needs, passed in explicitly so tests can swap any part (fake chain, fake
// extraction service, a fixed clock, their own database).
import type { ChainServices } from "./chain.js";
import type { ExtractionClient } from "./extraction.js";
import type { PrismaClient } from "./generated/prisma/client.js";
import type { ChainIndexer } from "./indexer.js";
import type { BackgroundJobs } from "./jobs.js";

export interface Services {
  prisma: PrismaClient;
  chain: ChainServices;
  extraction: ExtractionClient;
  jobs: BackgroundJobs;
  indexer: ChainIndexer;
  now: () => Date;
}
