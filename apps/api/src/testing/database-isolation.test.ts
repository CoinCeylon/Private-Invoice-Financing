// The throwaway test databases and their migrations must never reach the cloud database
// that a developer's root .env may configure through CLOUD_DATABASE_URL.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { assertTestDatabaseUrl, migrationEnv } from "./database.js";

const apiDir = fileURLToPath(new URL("../..", import.meta.url));
const local = "postgresql://invoice:fictional@postgres:5432/invoice_veil_test_abc";
const cloud = "postgresql://user:fictional@ep-cloud-example.eu-central-1.aws.neon.tech/neondb";

/** Resolves DATABASE_URL and the Prisma migration URL in a fresh process, as the Prisma CLI would. */
function resolvedUrls(env: NodeJS.ProcessEnv): { database: string; migrations: string } {
  const script = `
    await import("./src/env.ts");
    const config = (await import("./prisma.config.ts")).default;
    console.log(JSON.stringify({ database: process.env.DATABASE_URL, migrations: config.datasource.url }));
  `;
  const output = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
    cwd: apiDir, env, encoding: "utf8",
  });
  return JSON.parse(output.trim().split("\n").at(-1) ?? "{}");
}

test("the migration environment keeps the throwaway URL even when a cloud URL is configured", () => {
  const env = { ...migrationEnv(local), CLOUD_DATABASE_URL: cloud, CLOUD_DATABASE_DIRECT_URL: cloud };
  assert.deepEqual(resolvedUrls(env), { database: local, migrations: local });
});

test("without the opt-out the cloud URL still takes precedence for the API", () => {
  const env = { ...process.env, DATABASE_URL: local, CLOUD_DATABASE_URL: cloud, CLOUD_DATABASE_DIRECT_URL: "" };
  assert.equal(resolvedUrls(env).database, cloud);
});

test("test databases are refused on managed cloud hosts", () => {
  assert.throws(() => assertTestDatabaseUrl(cloud), /Refusing to run database tests/);
  assert.doesNotThrow(() => assertTestDatabaseUrl(local));
});
