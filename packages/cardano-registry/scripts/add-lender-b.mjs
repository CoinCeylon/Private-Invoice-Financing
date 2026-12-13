import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AppWallet } from "@meshsdk/core";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const envFile = path.join(root, ".env");
if (!existsSync(envFile)) throw new Error(`No private .env found at ${envFile}.`);

const source = readFileSync(envFile, "utf8");
const existing = source.match(/^CARDANO_LENDER_B_MNEMONIC=(.*)$/m)?.[1]?.trim();
const replaceInvalid = process.argv.includes("--replace-invalid");
if (existing && !replaceInvalid) throw new Error("CARDANO_LENDER_B_MNEMONIC is already set; refusing to overwrite it.");
if (existing && replaceInvalid) {
  const { createDemoSigner } = await import("../dist/index.js");
  const candidate = existing.replace(/^\"|\"$/g, "");
  try {
    await createDemoSigner(candidate);
    throw new Error("CARDANO_LENDER_B_MNEMONIC is valid; refusing to overwrite it.");
  } catch (error) {
    if (error instanceof Error && error.message.includes("valid; refusing")) throw error;
  }
}

const mnemonic = AppWallet.brew(256).join(" ");
const line = `CARDANO_LENDER_B_MNEMONIC="${mnemonic}"`;
const next = /^CARDANO_LENDER_B_MNEMONIC=.*$/m.test(source)
  ? source.replace(/^CARDANO_LENDER_B_MNEMONIC=.*$/m, line)
  : `${source.replace(/\n?$/, "\n")}${line}\n`;
writeFileSync(envFile, next, { mode: 0o600 });
console.log("Wrote a new CARDANO_LENDER_B_MNEMONIC to .env (not shown).");
