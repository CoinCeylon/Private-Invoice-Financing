// The real backend: a supplier test wallet, the local proof server and a Midnight testnet.
import { deployContract, findDeployedContract } from "@midnight-ntwrk/midnight-js-contracts";
import { httpClientProofProvider } from "@midnight-ntwrk/midnight-js-http-client-proof-provider";
import { indexerPublicDataProvider } from "@midnight-ntwrk/midnight-js-indexer-public-data-provider";
import { NodeZkConfigProvider } from "@midnight-ntwrk/midnight-js-node-zk-config-provider";
import { CompiledContract } from "@midnight-ntwrk/midnight-js-protocol/v9/compact-js";
import { ContractState } from "@midnight-ntwrk/midnight-js-protocol/v9/compact-runtime";
import type { ProofProvider, PublicDataProvider } from "@midnight-ntwrk/midnight-js-types";
import { createMidnightProviders } from "@midnight-ntwrk/midnight-js-utils";
import {
  FluentWalletBuilder,
  MidnightWalletProvider,
  inMemoryPrivateStateProvider,
  waitForFunds,
  type EnvironmentConfiguration,
} from "@midnight-ntwrk/testkit-js";
import type { NetworkId } from "@midnightntwrk/wallet-sdk";
import { pino, type Logger } from "pino";
import * as Rx from "rxjs";
import type { ProofBackend } from "./backend.js";
import type { CircuitFields } from "./commitment.js";
import type { MidnightProverConfig } from "./config.js";
import { MinimumValue, defaultZkConfigPath } from "./contract.js";
import { toProofError } from "./errors.js";

type Circuit = "proveMinimum";

function environment(config: MidnightProverConfig): EnvironmentConfiguration {
  return {
    walletNetworkId: config.networkId as NetworkId.NetworkId,
    networkId: config.networkId,
    indexer: config.indexerUrl,
    indexerWS: config.indexerWsUrl,
    node: config.nodeUrl,
    nodeWS: config.nodeWsUrl,
    proofServer: config.proofServerUrl,
    faucet: undefined,
  };
}

function publicData(config: MidnightProverConfig): PublicDataProvider {
  return indexerPublicDataProvider(config.indexerUrl, config.indexerWsUrl);
}

/** Wallet, providers and contract binding. Starting one syncs the wallet, which takes minutes. */
class Session {
  private witnessFields: CircuitFields | undefined;
  private onLocalProof: (() => void) | undefined;
  readonly compiledContract;
  readonly providers;

  private constructor(
    readonly wallet: MidnightWalletProvider,
    config: MidnightProverConfig,
  ) {
    const zkConfigPath = config.zkConfigPath ?? defaultZkConfigPath;
    const zkConfigProvider = new NodeZkConfigProvider<Circuit>(zkConfigPath);
    const baseProofProvider = httpClientProofProvider(config.proofServerUrl, zkConfigProvider);
    const proofProvider: ProofProvider = {
      supportedEras: baseProofProvider.supportedEras,
      proveTx: async (tx, proveConfig) => {
        const proven = await baseProofProvider.proveTx(tx, proveConfig);
        this.onLocalProof?.();
        return proven;
      },
    };
    this.providers = createMidnightProviders({
      privateStateProvider: inMemoryPrivateStateProvider<string, undefined>(),
      publicDataProvider: publicData(config),
      zkConfigProvider,
      proofProvider,
      walletProvider: wallet,
      midnightProvider: wallet,
      config: { networkId: config.networkId, ttlSeconds: 3600 },
    });
    this.compiledContract = CompiledContract.make("minimum-value", MinimumValue.Contract<undefined>).pipe(
      CompiledContract.withWitnesses({
        invoiceFields: ({ privateState }: { privateState: undefined }): [undefined, CircuitFields] => {
          if (!this.witnessFields) throw new Error("No invoice fields for the witness.");
          return [privateState, this.witnessFields];
        },
      }),
      CompiledContract.withCompiledFileAssets(zkConfigPath),
    );
  }

  static async start(config: MidnightProverConfig, logger: Logger): Promise<Session> {
    const env = environment(config);
    const { wallet, seeds, keystore } = await FluentWalletBuilder.forEnvironment(env)
      .withSeed(config.walletSeed)
      .buildWithoutStarting();
    // withWallet, not build(): build() writes the seed to the log.
    const provider = await MidnightWalletProvider.withWallet(logger, env, wallet, seeds, keystore);
    await provider.start(false);
    logger.info(`Midnight wallet ${keystore.getBech32Address().asString()} syncing with ${config.networkId}...`);
    const state$ = wallet.state();
    const progress = state$.pipe(Rx.throttleTime(60_000)).subscribe((state) => {
      const shielded = state.shielded.progress;
      const unshielded = state.unshielded.progress;
      const dust = state.dust.progress;
      logger.info({
        synced: state.isSynced,
        shielded: `${shielded.appliedIndex}/${shielded.highestRelevantWalletIndex} connected=${shielded.isConnected}`,
        unshielded: `${unshielded.appliedId}/${unshielded.highestTransactionId} connected=${unshielded.isConnected} indexer=${unshielded.indexerLiveness._tag}`,
        dust: `${dust.appliedIndex}/${dust.highestRelevantWalletIndex} connected=${dust.isConnected}`,
      }, "Midnight wallet sync progress");
    });
    try {
      await Rx.firstValueFrom(
        state$.pipe(
          Rx.filter((state) => state.isSynced),
          Rx.timeout({ first: config.syncTimeoutMs ?? 3 * 60 * 60_000 }),
        ),
      );
    } catch (error) {
      await wallet.stop();
      throw error;
    } finally {
      progress.unsubscribe();
    }
    // Registers tNIGHT for DUST (fees) if the wallet has no DUST yet.
    const night = await waitForFunds(wallet, env, false, keystore);
    if (night === 0n) throw new Error("The Midnight wallet holds no tNIGHT; fund it from the faucet.");
    await Rx.firstValueFrom(
      wallet.state().pipe(
        Rx.filter((state) => state.dust.balance(new Date()) > 0n),
        Rx.timeout({ first: 10 * 60_000 }),
      ),
    );
    logger.info("Midnight wallet synced and has DUST for fees.");
    return new Session(provider, config);
  }

  /** One call at a time: the witness and the progress callback are per call. */
  async withCall<T>(fields: CircuitFields | undefined, onLocalProof: () => void, run: () => Promise<T>): Promise<T> {
    this.witnessFields = fields;
    this.onLocalProof = onLocalProof;
    try {
      return await run();
    } finally {
      this.witnessFields = undefined;
      this.onLocalProof = undefined;
    }
  }
}

// One wallet session per wallet and network in this process, shared by deploy and the backend,
// because starting one means a long sync.
const sessions = new Map<string, Promise<Session>>();
const sessionKey = (config: MidnightProverConfig) => `${config.networkId}|${config.walletSeed}`;

function sessionStarter(config: MidnightProverConfig, logger: Logger) {
  const key = sessionKey(config);
  const start = () => {
    let session = sessions.get(key);
    if (!session) {
      session = Session.start(config, logger).catch((error) => {
        sessions.delete(key);
        throw error;
      });
      sessions.set(key, session);
    }
    return session;
  };
  const stop = async () => {
    const session = sessions.get(key);
    if (!session) return;
    sessions.delete(key);
    try {
      await (await session).wallet.stop();
    } catch {
      // The session never finished starting.
    }
  };
  return { start, stop };
}

/** Serialises async work. */
function queue() {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(run: () => Promise<T>): Promise<T> => {
    const next = tail.then(run, run);
    tail = next.catch(() => undefined);
    return next;
  };
}

export function defaultLogger(): Logger {
  return pino({ level: process.env.LOG_LEVEL ?? "info", base: { module: "proof-verifier" } });
}

export function createMidnightBackend(config: MidnightProverConfig): ProofBackend {
  const contractAddress = config.contractAddress;
  if (!contractAddress) throw new Error("contractAddress (MIDNIGHT_CONTRACT_ADDRESS) is required.");
  const logger = config.logger ?? defaultLogger();
  const session = sessionStarter(config, logger);
  const serial = queue();
  const reader = publicData(config);
  const findContract = (s: Session) =>
    findDeployedContract(s.providers, { compiledContract: s.compiledContract, contractAddress });
  let found: ReturnType<typeof findContract> | undefined;

  return {
    contractAddress,
    proveMinimum(commitment, thresholdCode, fields, onLocalProof) {
      return serial(async () => {
        let stage: "proving" | "submitting" = "proving";
        try {
          const s = await session.start();
          found ??= findContract(s);
          const contract = await found;
          const call = await s.withCall(
            fields,
            () => {
              stage = "submitting";
              onLocalProof();
            },
            () => contract.callTx.proveMinimum(commitment, thresholdCode),
          );
          return { txId: call.public.txId };
        } catch (error) {
          logger.warn({ err: error instanceof Error ? error.message : String(error) }, "Midnight proof failed");
          throw toProofError(error, stage);
        }
      });
    },
    async readProven(commitment) {
      const read = await reader.queryContractState(contractAddress);
      if (!read) throw new Error(`No contract at ${contractAddress} on ${config.networkId}.`);
      const proven = MinimumValue.ledger(read.contractState.deserialize({ v9: ContractState }).data).proven;
      return proven.member(commitment) ? proven.lookup(commitment) : undefined;
    },
    async close() {
      await session.stop();
    },
  };
}

/**
 * Deploys a new minimum-value contract with the configured wallet and returns its address and tx id.
 * Leaves the wallet running for a prover made from the same config; call that prover's close(), or
 * stopMidnightWallet(config), when done.
 */
export async function deployMinimumValueContract(
  config: MidnightProverConfig,
): Promise<{ contractAddress: string; txId: string }> {
  const s = await sessionStarter(config, config.logger ?? defaultLogger()).start();
  const deployed = await s.withCall(undefined, () => undefined, () =>
    deployContract(s.providers, { compiledContract: s.compiledContract }),
  );
  return { contractAddress: deployed.deployTxData.public.contractAddress, txId: deployed.deployTxData.public.txId };
}

/** Stops the wallet started for this config, if any. */
export function stopMidnightWallet(config: MidnightProverConfig): Promise<void> {
  return sessionStarter(config, config.logger ?? defaultLogger()).stop();
}
