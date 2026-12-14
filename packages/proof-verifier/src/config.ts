// Settings for the Midnight backend, and how to read them from the environment (docs/interfaces.md § 9).
import { networks } from "@midnight-ntwrk/midnight-js-utils";
import type { Logger } from "pino";

export interface MidnightProverConfig {
  /** "preview" or "preprod" (Midnight testnets), or "undeployed" for a local network. */
  networkId: string;
  indexerUrl: string;
  indexerWsUrl: string;
  nodeUrl: string;
  nodeWsUrl: string;
  /** Local proof server, e.g. http://localhost:6300 (http://proof-server:6300 in the dev container). */
  proofServerUrl: string;
  /** 64 hex characters. Testnet wallet only; never logged. */
  walletSeed: string;
  /** The deployed minimum-value contract. Needed for prove and verify, not for deploy. */
  contractAddress?: string;
  /** Defaults to the contract compiled into this package. */
  zkConfigPath?: string;
  logger?: Logger;
  /** How long the first wallet sync may take. Default three hours. */
  syncTimeoutMs?: number;
  walletStateDir?: string;
  /** Change this when the indexer database is redeployed or reindexed. */
  indexerDeploymentId?: string;
  /** Explicit assertion that this service owns and can verify the indexer database deployment. */
  indexerOwned?: boolean;
}

export type ProverConfig = MidnightProverConfig | { backend: "memory" };

function toWs(url: string, extraPath = ""): string {
  const parsed = new URL(url);
  parsed.protocol = parsed.protocol === "https:" ? "wss:" : "ws:";
  parsed.pathname = parsed.pathname.replace(/\/$/, "") + extraPath;
  return parsed.toString();
}

/**
 * Reads MIDNIGHT_NETWORK (preview by default), MIDNIGHT_BLOCKFROST_PROJECT_ID (preprod only),
 * MIDNIGHT_INDEXER_URL + MIDNIGHT_NODE_URL (optional overrides), MIDNIGHT_PROOF_SERVER_URL,
 * MIDNIGHT_WALLET_SEED and MIDNIGHT_CONTRACT_ADDRESS. In the dev container, Compose's
 * PROOF_SERVER_URL wins over MIDNIGHT_PROOF_SERVER_URL.
 */
export function midnightConfigFromEnv(env: NodeJS.ProcessEnv = process.env): MidnightProverConfig {
  const read = (name: string) => env[name]?.trim() || undefined;
  const networkId = read("MIDNIGHT_NETWORK") ?? "preview";
  const walletSeed = read("MIDNIGHT_WALLET_SEED");
  if (!walletSeed) throw new Error("MIDNIGHT_WALLET_SEED is not set.");

  const indexer = read("MIDNIGHT_INDEXER_URL");
  const node = read("MIDNIGHT_NODE_URL");
  let endpoints: Pick<MidnightProverConfig, "indexerUrl" | "indexerWsUrl" | "nodeUrl" | "nodeWsUrl">;
  if (indexer && node) {
    endpoints = { indexerUrl: indexer, indexerWsUrl: toWs(indexer, "/ws"), nodeUrl: node, nodeWsUrl: toWs(node) };
  } else if (networkId === "preview" || networkId === "preprod") {
    const projectId = read("MIDNIGHT_BLOCKFROST_PROJECT_ID");
    if (networkId === "preprod" && !projectId) throw new Error("MIDNIGHT_BLOCKFROST_PROJECT_ID is not set.");
    const preset = networkId === "preview" ? networks.preview() : networks.preprod(projectId!);
    endpoints = {
      indexerUrl: preset.indexer.queryURL,
      indexerWsUrl: preset.indexer.subscriptionURL,
      nodeUrl: preset.nodeURL,
      nodeWsUrl: preset.nodeWsURL,
    };
  } else {
    throw new Error(`Set MIDNIGHT_INDEXER_URL and MIDNIGHT_NODE_URL for network "${networkId}".`);
  }

  return {
    networkId,
    ...endpoints,
    proofServerUrl: read("PROOF_SERVER_URL") ?? read("MIDNIGHT_PROOF_SERVER_URL") ?? "http://localhost:6300",
    walletSeed,
    contractAddress: read("MIDNIGHT_CONTRACT_ADDRESS"),
    walletStateDir: read("MIDNIGHT_WALLET_STATE_DIR"),
    indexerDeploymentId: read("MIDNIGHT_INDEXER_DEPLOYMENT_ID"),
    indexerOwned: read("MIDNIGHT_INDEXER_OWNED") === "true",
  };
}
