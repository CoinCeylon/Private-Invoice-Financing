/**
 * Makes a new Midnight test wallet seed and writes it to MIDNIGHT_WALLET_SEED in the repository's
 * .env, without printing it. Refuses if a seed is already set. `pnpm wallet:new`, then `pnpm wallet`.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Deliberately does not import config.ts: that loads the whole wallet SDK, which is slow to start.
const repoEnvFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../.env");
if (existsSync(repoEnvFile)) process.loadEnvFile(repoEnvFile);

if (process.env.MIDNIGHT_WALLET_SEED?.trim()) {
  console.error("MIDNIGHT_WALLET_SEED is already set. Remove it from .env first if you really want a new wallet.");
  process.exit(1);
}
if (!existsSync(repoEnvFile)) {
  console.error(`No .env at ${repoEnvFile}. Copy .env.example to .env first.`);
  process.exit(1);
}

const line = `MIDNIGHT_WALLET_SEED=${randomBytes(32).toString("hex")}`;
const text = readFileSync(repoEnvFile, "utf8");
const next = /^MIDNIGHT_WALLET_SEED=.*$/m.test(text)
  ? text.replace(/^MIDNIGHT_WALLET_SEED=.*$/m, line)
  : `${text.replace(/\n?$/, "\n")}${line}\n`;
writeFileSync(repoEnvFile, next);
console.log("Wrote a new MIDNIGHT_WALLET_SEED to .env (not shown). Run `pnpm wallet` to see its address.");
