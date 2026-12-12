import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "dotenv";

const apiDirectory = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const envFiles = [resolve(apiDirectory, ".env"), resolve(apiDirectory, "../../.env")];

// Keep explicit process values first, then API-local values, and use the root .env
// as a fallback. Blank placeholders should not hide a configured root value.
for (const file of envFiles) {
  if (!existsSync(file)) continue;
  const values = parse(readFileSync(file));
  for (const [key, value] of Object.entries(values)) {
    if (!process.env[key]?.trim() && value.trim()) process.env[key] = value;
  }
}

// Compose supplies a local DATABASE_URL. An explicit cloud URL takes precedence
// for both the API and Prisma migrations without changing the local default.
// IGNORE_CLOUD_DATABASE_URL=1 keeps the given DATABASE_URL: the test database
// helper sets it so migrations for a throwaway database never reach the cloud.
if (process.env.IGNORE_CLOUD_DATABASE_URL !== "1" && process.env.CLOUD_DATABASE_URL?.trim()) {
  process.env.DATABASE_URL = process.env.CLOUD_DATABASE_URL.trim();
}
