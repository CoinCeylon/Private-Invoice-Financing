// Test support: a throwaway PostgreSQL database per test file, with the real migrations applied.
// Needs DATABASE_URL (set inside the dev container); tests that use it are skipped without it.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PrismaPg } from "@prisma/adapter-pg";
import { parse } from "dotenv";
import { demoDeliveryReceipt, demoPurchaseOrder } from "../demo-documents.js";
import { demoOrganizations } from "../demo-organizations.js";
import { PrismaClient } from "../generated/prisma/client.js";

export const databaseUrl = process.env.DATABASE_URL;

/** For `describe(name, { skip }, ...)`. */
export const skipWithoutDatabase = databaseUrl ? false : "needs DATABASE_URL (run the tests inside the dev container)";

const apiDir = fileURLToPath(new URL("../..", import.meta.url));
const prismaBin = fileURLToPath(new URL("../../node_modules/.bin/prisma", import.meta.url));

export interface TestDatabase {
  prisma: PrismaClient;
  drop(): Promise<void>;
}

/** Hosts that must never receive a throwaway test database or its migrations. */
function cloudHosts(): string[] {
  // The same files src/env.ts reads: the test process itself does not load them.
  const files = [new URL("../../.env", import.meta.url), new URL("../../../../.env", import.meta.url)];
  const values = [process.env.CLOUD_DATABASE_URL, process.env.CLOUD_DATABASE_DIRECT_URL];
  for (const file of files) {
    if (!existsSync(file)) continue;
    const parsed = parse(readFileSync(file));
    values.push(parsed.CLOUD_DATABASE_URL, parsed.CLOUD_DATABASE_DIRECT_URL);
  }
  return values
    .map(value => { try { return value?.trim() ? new URL(value.trim()).hostname : ""; } catch { return ""; } })
    .filter(Boolean);
}

/** Throws unless `url` points at a local or dev-container PostgreSQL, never a managed cloud database. */
export function assertTestDatabaseUrl(url: string): void {
  const host = new URL(url).hostname;
  if (host.endsWith(".neon.tech") || cloudHosts().includes(host)) {
    throw new Error(`Refusing to run database tests against ${host}: use the dev container's local PostgreSQL.`);
  }
}

/** Environment for the Prisma CLI: the throwaway URL, with the cloud override in src/env.ts switched off. */
export function migrationEnv(url: string): NodeJS.ProcessEnv {
  return { ...process.env, DATABASE_URL: url, IGNORE_CLOUD_DATABASE_URL: "1" };
}

export async function createTestDatabase(): Promise<TestDatabase> {
  if (!databaseUrl) throw new Error("DATABASE_URL is not set.");
  assertTestDatabaseUrl(databaseUrl);
  const name = `invoice_veil_test_${randomBytes(6).toString("hex")}`;
  const admin = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
  await admin.$executeRawUnsafe(`CREATE DATABASE "${name}"`);

  const url = new URL(databaseUrl);
  url.pathname = `/${name}`;
  execFileSync(prismaBin, ["migrate", "deploy"], {
    cwd: apiDir,
    env: migrationEnv(url.toString()),
    stdio: "pipe",
  });

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.toString() }) });
  return {
    prisma,
    async drop() {
      await prisma.$disconnect();
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      await admin.$disconnect();
    },
  };
}

/** The four demo organizations and the buyer's purchase order and delivery receipt (as in prisma/seed.ts). */
export async function seedBasics(prisma: PrismaClient): Promise<void> {
  for (const organization of Object.values(demoOrganizations)) {
    await prisma.organization.create({ data: organization });
  }
  const order = await prisma.purchaseOrder.create({
    data: {
      buyerId: demoOrganizations.buyer.id,
      supplierId: demoOrganizations.supplier.id,
      reference: demoPurchaseOrder.reference,
      amountMinor: demoPurchaseOrder.amountMinor,
      currency: demoPurchaseOrder.currency,
      issuedOn: new Date("2026-11-10T00:00:00Z"),
      lineItems: demoPurchaseOrder.lineItems,
    },
  });
  await prisma.deliveryReceipt.create({
    data: {
      purchaseOrderId: order.id,
      reference: demoDeliveryReceipt.reference,
      amountMinor: demoDeliveryReceipt.amountMinor,
      currency: demoDeliveryReceipt.currency,
      receivedOn: new Date("2026-11-28T00:00:00Z"),
      lines: demoDeliveryReceipt.lines,
    },
  });
}
