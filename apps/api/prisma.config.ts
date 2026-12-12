import "./src/env.js";
import { defineConfig, env } from "prisma/config";

function migrationDatabaseUrl(): string {
  // See src/env.ts: with IGNORE_CLOUD_DATABASE_URL=1 the given DATABASE_URL is used as is.
  const direct = process.env.IGNORE_CLOUD_DATABASE_URL === "1" ? "" : process.env.CLOUD_DATABASE_DIRECT_URL?.trim();
  if (direct) return direct;
  const connection = env("DATABASE_URL");
  const url = new URL(connection);
  if (url.hostname.endsWith(".neon.tech") && url.hostname.includes("-pooler.")) {
    url.hostname = url.hostname.replace("-pooler.", ".");
    return url.toString();
  }
  return connection;
}

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  datasource: { url: migrationDatabaseUrl() },
});
