/**
 * Network settings for the Midnight scripts, read from the repository's .env.
 *
 * MIDNIGHT_NETWORK picks the testnet: "preview" (hosted by Midnight, no token) or "preprod"
 * (served by Blockfrost, needs MIDNIGHT_BLOCKFROST_PROJECT_ID, a "Midnight Preprod" project).
 * MIDNIGHT_INDEXER_URL and MIDNIGHT_NODE_URL override the preset endpoints when both are set.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { networks } from "@midnight-ntwrk/midnight-js-utils";
import { NetworkId } from "@midnightntwrk/wallet-sdk";
import type { EnvironmentConfiguration } from "@midnight-ntwrk/testkit-js";

export const projectDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const repoEnvFile = path.resolve(projectDir, "../../.env");

if (existsSync(repoEnvFile)) {
  // Does not override variables already set in the shell or by Docker Compose.
  process.loadEnvFile(repoEnvFile);
}

export type MidnightNetworkName = "preview" | "preprod";

export const faucetUrls: Record<MidnightNetworkName, string> = {
  preview: "https://faucet.preview.midnight.network/",
  preprod: "https://midnight-tmnight-preprod.nethermind.dev/",
};

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} is not set. Add it to the .env file in the repository root.`);
  }
  return value;
}

function toWs(url: string, extraPath = ""): string {
  const parsed = new URL(url);
  parsed.protocol = parsed.protocol === "https:" ? "wss:" : "ws:";
  parsed.pathname = parsed.pathname.replace(/\/$/, "") + extraPath;
  return parsed.toString();
}

export function networkName(): MidnightNetworkName {
  const name = (process.env.MIDNIGHT_NETWORK ?? "preview").trim();
  if (name !== "preview" && name !== "preprod") {
    throw new Error(`MIDNIGHT_NETWORK must be "preview" or "preprod", not "${name}".`);
  }
  return name;
}

/** Inside the dev container Compose sets PROOF_SERVER_URL to the proof-server service. */
export function proofServerUrl(): string {
  return (
    process.env.PROOF_SERVER_URL?.trim() ||
    process.env.MIDNIGHT_PROOF_SERVER_URL?.trim() ||
    "http://localhost:6300"
  );
}

export function environment(): EnvironmentConfiguration {
  const name = networkName();
  const preset =
    name === "preview" ? networks.preview() : networks.preprod(required("MIDNIGHT_BLOCKFROST_PROJECT_ID"));

  const indexerOverride = process.env.MIDNIGHT_INDEXER_URL?.trim();
  const nodeOverride = process.env.MIDNIGHT_NODE_URL?.trim();
  const useOverride = Boolean(indexerOverride && nodeOverride);

  return {
    walletNetworkId: name === "preview" ? NetworkId.NetworkId.Preview : NetworkId.NetworkId.PreProd,
    networkId: preset.networkId,
    indexer: useOverride ? indexerOverride! : preset.indexer.queryURL,
    indexerWS: useOverride ? toWs(indexerOverride!, "/ws") : preset.indexer.subscriptionURL,
    node: useOverride ? nodeOverride! : preset.nodeURL,
    nodeWS: useOverride ? toWs(nodeOverride!) : preset.nodeWsURL,
    proofServer: proofServerUrl(),
    // Left empty on purpose: the scripts never ask a faucet for funds. Fund the wallet by hand.
    faucet: undefined,
  };
}

/** The supplier's Midnight test wallet seed (64 hex characters). Never log it. */
export function walletSeed(): string {
  const seed = required("MIDNIGHT_WALLET_SEED");
  if (!/^[0-9a-f]{64}$/i.test(seed)) {
    throw new Error("MIDNIGHT_WALLET_SEED must be 64 hex characters (32 bytes).");
  }
  return seed.toLowerCase();
}
