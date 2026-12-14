// The real backend: a supplier test wallet, the local proof server and a Midnight testnet.
import { createHash, randomUUID } from "node:crypto";
import { ProofError } from "@invoice-veil/shared";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { deployContract, findDeployedContract } from "@midnight-ntwrk/midnight-js-contracts";
import { httpClientProofProvider } from "@midnight-ntwrk/midnight-js-http-client-proof-provider";
import { indexerPublicDataProvider } from "@midnight-ntwrk/midnight-js-indexer-public-data-provider";
import { NodeZkConfigProvider } from "@midnight-ntwrk/midnight-js-node-zk-config-provider";
import { CompiledContract } from "@midnight-ntwrk/midnight-js-protocol/v9/compact-js";
import { ContractState } from "@midnight-ntwrk/midnight-js-protocol/v9/compact-runtime";
import { unshieldedToken } from "@midnight-ntwrk/midnight-js-protocol/v9";
import type { ProofProvider, PublicDataProvider } from "@midnight-ntwrk/midnight-js-types";
import { createMidnightProviders } from "@midnight-ntwrk/midnight-js-utils";
import {
  DEFAULT_DUST_OPTIONS,
  MidnightWalletProvider,
  WalletSeeds,
  inMemoryPrivateStateProvider,
  type EnvironmentConfiguration,
} from "@midnight-ntwrk/testkit-js";
import { DefaultForkSchedule, DustWallet, InMemoryTransactionHistoryStorage, PublicKey,
  ShieldedWallet, UnshieldedWallet, WalletEntrySchema, WalletFacade, createKeystore,
  mergeWalletEntries, type NetworkId } from "@midnightntwrk/wallet-sdk";
import { pino, type Logger } from "pino";
import * as Rx from "rxjs";
import type { ProofBackend } from "./backend.js";
import type { CircuitFields } from "./commitment.js";
import type { MidnightProverConfig } from "./config.js";
import { MinimumValue, defaultZkConfigPath } from "./contract.js";
import { toProofError } from "./errors.js";
import { requireRegistrationApproval, type RegistrationApproval } from "./registration-approval.js";
import { getOrStart } from "./single-flight.js";
import { fundingReadiness } from "./wallet-readiness.js";
import { checkpointRestoreAllowed, checkpointScope, loadWalletState, quarantineWalletState, registrationAttemptFile,
  saveWalletState, walletStateFile, type SavedWalletState } from "./wallet-state.js";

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
  private checkpointTimer: NodeJS.Timeout | undefined;
  private checkpointInFlight: Promise<void> | undefined;
  private progress: Rx.Subscription | undefined;
  private latestState: Awaited<ReturnType<WalletFacade["waitForSyncedState"]>> | undefined;
  private syncPhase: "syncing" | "ready" | "unfunded" | "error" = "syncing";
  private lastError: string | undefined;
  private readonly checkpointFile: string | undefined;
  private readonly checkpointId: string;
  private checkpointSavedAt: string | undefined;
  private registrationApproval: RegistrationApproval | undefined;
  private registrationPhase: "idle" | "signing" | "submitted" | "confirmed" | "dust-ready" | "needs-review" = "idle";
  private registrationTxId: string | undefined;
  private readonly registrationAttemptFile: string | undefined;

  private constructor(
    readonly wallet: MidnightWalletProvider,
    config: MidnightProverConfig,
    address: string,
    private readonly checkpointRestored = false,
  ) {
    this.checkpointFile = config.indexerDeploymentId ? walletStateFile(config, address) : undefined;
    this.checkpointId = checkpointScope(config, address);
    this.registrationAttemptFile = registrationAttemptFile(config, address);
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
    const seeds = WalletSeeds.fromMasterSeed(config.walletSeed);
    const keystore = createKeystore({ kind: "schnorr", secret: seeds.unshielded }, env.walletNetworkId);
    const address = keystore.getBech32Address().asString();
    const file = config.indexerDeploymentId ? walletStateFile(config, address) : undefined;
    if (config.walletStateDir && !config.indexerDeploymentId) {
      logger.warn("Set MIDNIGHT_INDEXER_DEPLOYMENT_ID to enable wallet checkpoints; it must change after an indexer rebuild");
    }
    const scope = checkpointScope(config, address);
    const configuration = {
      forks: DefaultForkSchedule,
      networkId: env.walletNetworkId,
      indexerClientConnection: { indexerHttpUrl: env.indexer, indexerWsUrl: env.indexerWS },
      provingServerUrl: new URL(env.proofServer), relayURL: new URL(env.nodeWS),
      txHistoryStorage: new InMemoryTransactionHistoryStorage(WalletEntrySchema, mergeWalletEntries),
      costParameters: { feeBlocksMargin: 5 },
    };
    const makeWallet = (saved?: SavedWalletState) => WalletFacade.init({
      configuration,
      shielded: (cfg) => saved ? ShieldedWallet(cfg).restore(saved.shielded) : ShieldedWallet(cfg).startWithSeed(seeds.shielded),
      unshielded: (cfg) => saved ? UnshieldedWallet(cfg).restore(saved.unshielded) :
        UnshieldedWallet(cfg).startWithPublicKey(PublicKey.fromKeyStore(keystore)),
      dust: (cfg) => {
        const dustConfig = { ...cfg, costParameters: DEFAULT_DUST_OPTIONS };
        return saved ? DustWallet(dustConfig).restore(saved.dust) : DustWallet(dustConfig).startWithSeed(seeds.dust);
      },
    });
    let saved: SavedWalletState | undefined;
    if (file && !checkpointRestoreAllowed(config)) {
      logger.warn("Indexer ownership and deployment identity are not verified; saved wallet cursors will not be restored");
    }
    if (file && checkpointRestoreAllowed(config)) {
      try { saved = await loadWalletState(file, scope); }
      catch (error) {
        logger.warn({ err: error instanceof Error ? error.message : String(error) }, "Midnight checkpoint rejected; resyncing once");
        await quarantineWalletState(file);
      }
    }
    let wallet: WalletFacade;
    try { wallet = await makeWallet(saved); }
    catch (error) {
      if (!saved || !file) throw error;
      logger.warn("Midnight checkpoint restore failed; resyncing once");
      await quarantineWalletState(file);
      wallet = await makeWallet();
      saved = undefined;
    }
    // withWallet, not build(): build() writes the seed to the log.
    const provider = await MidnightWalletProvider.withWallet(logger, env, wallet, seeds, keystore);
    const session = new Session(provider, config, address, Boolean(saved));
    await session.restoreRegistrationAttempt();
    try { await provider.start(false); }
    catch (error) {
      await wallet.stop().catch(() => undefined);
      if (!saved || !file) throw error;
      logger.warn("Midnight restored wallet failed to start; resyncing once");
      await quarantineWalletState(file);
      wallet = await makeWallet();
      const freshProvider = await MidnightWalletProvider.withWallet(logger, env, wallet, seeds, keystore);
      await freshProvider.start(false);
      const freshSession = new Session(freshProvider, config, address);
      await freshSession.restoreRegistrationAttempt();
      return Session.finishStart(freshSession, config, logger);
    }
    try { return await Session.finishStart(session, config, logger); }
    catch (error) {
      if (!saved || !file) throw error;
      logger.warn("Restored Midnight wallet did not synchronize; retrying once from seed");
      await quarantineWalletState(file);
      wallet = await makeWallet();
      const freshProvider = await MidnightWalletProvider.withWallet(logger, env, wallet, seeds, keystore);
      await freshProvider.start(false);
      const freshSession = new Session(freshProvider, config, address);
      await freshSession.restoreRegistrationAttempt();
      return Session.finishStart(freshSession, config, logger);
    }
  }

  private static async finishStart(session: Session, config: MidnightProverConfig, logger: Logger): Promise<Session> {
    readySessions.set(sessionKey(config), session);
    const wallet = session.wallet.wallet;
    logger.info({ network: config.networkId }, "Midnight wallet syncing");
    const state$ = wallet.state();
    session.progress = state$.subscribe((state) => { session.latestState = state; });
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
    if (session.checkpointFile) {
      session.checkpointTimer = setInterval(() => {
        void session.checkpoint().catch((error: unknown) => logger.warn({ err: String(error) }, "Midnight checkpoint failed"));
      }, 60_000);
      session.checkpointTimer.unref();
    }
    try {
      await Rx.firstValueFrom(
        state$.pipe(
          Rx.filter((state) => state.isSynced),
          Rx.timeout({ first: config.syncTimeoutMs ?? 3 * 60 * 60_000 }),
        ),
      );
    } catch (error) {
      session.syncPhase = "error";
      session.lastError = error instanceof Error ? error.message : String(error);
      await session.checkpoint().catch(() => undefined);
      await session.stop().catch(() => undefined);
      throw error;
    } finally {
      progress.unsubscribe();
    }
    await session.checkpoint().catch((error: unknown) => logger.warn({ err: String(error) }, "Midnight checkpoint failed"));
    const state = session.latestState;
    session.syncPhase = state && (state.unshielded.balances[unshieldedToken().raw] ?? 0n) > 0n &&
      state.dust.balance(new Date()) > 0n ? "ready" : "unfunded";
    logger.info({ phase: session.syncPhase }, "Midnight wallet synchronized");
    return session;
  }

  status() {
    const state = this.latestState;
    const night = state ? state.unshielded.balances[unshieldedToken().raw] ?? 0n : 0n;
    const dust = state ? state.dust.balance(new Date()) : 0n;
    const funding = fundingReadiness(state?.isSynced ?? false, night, dust);
    const nightCoins = state?.unshielded.availableCoins.filter((coin) => coin.utxo.type === unshieldedToken().raw) ?? [];
    const nightRegistration = nightCoins.length === 0 ? "none" : nightCoins.every((coin) => coin.meta.registeredForDustGeneration)
      ? "registered" : "registration-needed";
    return {
      phase: state?.isSynced ? (night > 0n && dust > 0n ? "ready" : "unfunded") :
        this.syncPhase === "error" ? "error" : "syncing",
      synced: state?.isSynced ?? false,
      shielded: state ? `${state.shielded.progress.appliedIndex}/${state.shielded.progress.highestRelevantWalletIndex}` : null,
      unshielded: state ? `${state.unshielded.progress.appliedId}/${state.unshielded.progress.highestTransactionId}` : null,
      dust: state ? `${state.dust.progress.appliedIndex}/${state.dust.progress.highestRelevantWalletIndex}` : null,
      nightFunded: funding.nightFunded, dustFunded: funding.dustFunded,
      nightRegistration,
      registrationPhase: this.registrationPhase,
      registrationTxId: this.registrationTxId ?? null,
      checkpointRestored: this.checkpointRestored,
      checkpointSavedAt: this.checkpointSavedAt ?? null,
      proofReady: funding.walletReady,
      error: this.lastError ? "wallet synchronization failed" : undefined,
    };
  }

  private async restoreRegistrationAttempt() {
    if (!this.registrationAttemptFile) return;
    try {
      const attempt = JSON.parse(await readFile(this.registrationAttemptFile, "utf8")) as { txId?: string };
      this.registrationTxId = typeof attempt.txId === "string" ? attempt.txId : undefined;
      this.registrationPhase = "needs-review";
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") this.registrationPhase = "needs-review";
    }
  }

  async registrationPlan() {
    const state = this.latestState;
    if (!state?.isSynced) throw new Error("Midnight wallet must finish synchronization before registration planning.");
    if (this.registrationPhase === "dust-ready") this.registrationPhase = "idle";
    const nightCoins = state.unshielded.availableCoins.filter((coin) => coin.utxo.type === unshieldedToken().raw);
    const unregistered = nightCoins.filter((coin) => coin.meta.registeredForDustGeneration === false);
    const night = state.unshielded.balances[unshieldedToken().raw] ?? 0n;
    const estimate = unregistered.length > 0 ? await this.wallet.wallet.estimateRegistration(unregistered) : undefined;
    const fingerprint = this.utxoFingerprint(unregistered);
    this.registrationApproval = unregistered.length > 0 && this.registrationPhase === "idle"
      ? { id: randomUUID(), utxoFingerprint: fingerprint, expiresAt: Date.now() + 5 * 60_000 } : undefined;
    return {
      network: "preview", synced: true, nightStar: night.toString(),
      registeredUtxos: nightCoins.length - unregistered.length,
      unregisteredUtxos: unregistered.length,
      unregisteredUtxoIds: unregistered.map((coin) => this.utxoFingerprint([coin])),
      registrationNeeded: unregistered.length > 0,
      estimatedFeeSpeck: estimate?.fee.toString() ?? null,
      planId: this.registrationApproval?.id ?? null,
      expiresAt: this.registrationApproval ? new Date(this.registrationApproval.expiresAt).toISOString() : null,
      registrationPhase: this.registrationPhase,
      pendingTxId: this.registrationTxId ?? null,
      effects: unregistered.length > 0 ? "Registers the listed NIGHT UTxOs to generate DUST; consumes a DUST fee. No transaction has been signed or submitted." :
        "No unregistered NIGHT UTxOs; no registration transaction is needed.",
      approvalRequired: true, transactionPrepared: false, submitted: false,
    };
  }

  private utxoFingerprint(coins: NonNullable<typeof this.latestState>["unshielded"]["availableCoins"]): string {
    return createHash("sha256").update(JSON.stringify(coins.map((coin) => coin.utxo),
      (_key, value: unknown) => typeof value === "bigint" ? value.toString() : value)).digest("hex");
  }

  async approveRegistration(planId: unknown, confirmation: unknown) {
    const state = this.latestState;
    if (!state?.isSynced) throw new Error("The Midnight wallet is not synchronized.");
    if (this.registrationPhase !== "idle") throw new Error("A registration is already pending or needs review.");
    const unregistered = state.unshielded.availableCoins.filter((coin) =>
      coin.utxo.type === unshieldedToken().raw && coin.meta.registeredForDustGeneration === false);
    const registeredBefore = state.unshielded.availableCoins.filter((coin) =>
      coin.utxo.type === unshieldedToken().raw && coin.meta.registeredForDustGeneration === true).length;
    requireRegistrationApproval(this.registrationApproval, planId, confirmation, this.utxoFingerprint(unregistered));
    if (unregistered.length === 0) throw new Error("No unregistered NIGHT UTxOs remain.");
    if (!this.registrationAttemptFile) throw new Error("MIDNIGHT_WALLET_STATE_DIR is required for durable registration tracking.");
    this.registrationApproval = undefined;
    await mkdir(dirname(this.registrationAttemptFile), { recursive: true, mode: 0o700 });
    await writeFile(this.registrationAttemptFile, JSON.stringify({ planId, startedAt: new Date().toISOString() }),
      { flag: "wx", mode: 0o600 });
    this.registrationPhase = "signing";
    try {
      const recipe = await this.wallet.wallet.registerNightUtxosForDustGeneration(unregistered,
        this.wallet.unshieldedKeystore.getPublicKey(), (payload) => this.wallet.unshieldedKeystore.signDataAsync(payload));
      const finalized = await this.wallet.wallet.finalizeRecipe(recipe);
      // Do not retry an ambiguous submission: it may already be on-chain.
      this.registrationPhase = "needs-review";
      const txId = await this.wallet.wallet.submitTransaction(finalized);
      this.registrationTxId = txId;
      await writeFile(this.registrationAttemptFile, JSON.stringify({ planId, txId, startedAt: new Date().toISOString() }), { mode: 0o600 });
      this.registrationPhase = "submitted";
      void this.trackRegistration(registeredBefore).catch(() => { this.registrationPhase = "needs-review"; });
      return { txId, submitted: true, confirmationPending: true };
    } catch (error) {
      if (this.registrationPhase === "signing") {
        this.registrationPhase = "idle";
        await rm(this.registrationAttemptFile, { force: true });
      }
      throw error;
    }
  }

  private async trackRegistration(registeredBefore: number) {
    const confirmed = await Rx.firstValueFrom(this.wallet.wallet.state().pipe(
      Rx.filter((next) => next.isSynced && next.unshielded.availableCoins
        .filter((coin) => coin.utxo.type === unshieldedToken().raw && coin.meta.registeredForDustGeneration === true).length > registeredBefore),
      Rx.timeout({ first: 10 * 60_000 }),
    ));
    this.registrationPhase = "confirmed";
    if (confirmed.dust.balance(new Date()) === 0n) {
      await Rx.firstValueFrom(this.wallet.wallet.state().pipe(
        Rx.filter((next) => next.isSynced && next.dust.balance(new Date()) > 0n),
        Rx.timeout({ first: 10 * 60_000 }),
      ));
    }
    this.registrationPhase = "dust-ready";
    await rm(this.registrationAttemptFile!);
  }

  async checkpoint(): Promise<void> {
    if (!this.checkpointFile) return;
    if (this.checkpointInFlight) return this.checkpointInFlight;
    const task = saveWalletState(this.wallet.wallet, this.checkpointFile, this.checkpointId);
    this.checkpointInFlight = task;
    try { await task; this.checkpointSavedAt = new Date().toISOString(); }
    finally { this.checkpointInFlight = undefined; }
  }

  async stop() {
    if (this.checkpointTimer) clearInterval(this.checkpointTimer);
    this.progress?.unsubscribe();
    try { await this.checkpoint(); }
    finally { await this.wallet.stop(); }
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
const readySessions = new Map<string, Session>();
const sessionFailures = new Set<string>();
const sessionKey = (config: MidnightProverConfig) => createHash("sha256").update(JSON.stringify({
  network: config.networkId, seed: config.walletSeed, indexer: config.indexerUrl,
  deployment: config.indexerDeploymentId,
})).digest("hex");

function sessionStarter(config: MidnightProverConfig, logger: Logger) {
  const key = sessionKey(config);
  const start = () => getOrStart(sessions, key, () =>
    Session.start(config, logger).then((started) => {
        readySessions.set(key, started);
        return started;
      }).catch((error) => {
        readySessions.delete(key);
        sessionFailures.add(key);
        throw error;
      }));
  const stop = async () => {
    const session = sessions.get(key);
    if (!session) return;
    const active = readySessions.get(key);
    sessions.delete(key);
    readySessions.delete(key);
    sessionFailures.delete(key);
    try {
      if (active) await active.stop();
      else await (await session).stop();
    } catch {
      // The session never finished starting.
    }
  };
  const status = async () => {
    const existing = sessions.get(key);
    if (!existing) return { phase: "not-started", synced: false, nightFunded: false, dustFunded: false, proofReady: false };
    if (sessionFailures.has(key)) return { phase: "error", synced: false, nightFunded: false, dustFunded: false, proofReady: false };
    return readySessions.get(key)?.status() ??
      { phase: "syncing", synced: false, nightFunded: false, dustFunded: false, proofReady: false };
  };
  return { start, stop, status };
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
  let contractReady = false;
  let contractError: string | undefined;
  let lastProofFailure: { code: string; recoverable: boolean } | undefined;
  const getContract = async (s: Session) => {
    found ??= findContract(s);
    try {
      const contract = await found;
      contractReady = true;
      contractError = undefined;
      return contract;
    } catch (error) {
      found = undefined;
      contractReady = false;
      contractError = error instanceof Error ? error.message : String(error);
      throw error;
    }
  };

  return {
    contractAddress,
    warmup: async () => { const s = await session.start(); await getContract(s); },
    status: async () => {
      const wallet = await session.status();
      return { ...wallet, contractReady, proofReady: wallet.proofReady && contractReady,
        contractError: contractError ? "contract binding unavailable" : undefined, lastProofFailure };
    },
    registrationPlan: async () => {
      if (config.networkId !== "preview") throw new Error("This registration workflow is limited to Midnight Preview.");
      const s = await session.start();
      return s.registrationPlan();
    },
    approveRegistration: (planId, confirmation) => serial(async () => {
      if (config.networkId !== "preview") throw new Error("This registration workflow is limited to Midnight Preview.");
      const s = await session.start();
      return s.approveRegistration(planId, confirmation);
    }),
    proveMinimum(commitment, thresholdCode, fields, onLocalProof) {
      return serial(async () => {
        let stage: "proving" | "submitting" = "proving";
        try {
          const s = await session.start();
          const readiness = s.status();
          if (!readiness.proofReady) throw new ProofError("submit-failed",
            readiness.nightFunded ? "Midnight wallet needs DUST for fees." : "Midnight wallet needs tNIGHT funding.");
          const contract = await getContract(s);
          const call = await s.withCall(
            fields,
            () => {
              stage = "submitting";
              onLocalProof();
            },
            () => contract.callTx.proveMinimum(commitment, thresholdCode),
          );
          lastProofFailure = undefined;
          return { txId: call.public.txId };
        } catch (error) {
          logger.warn({ err: error instanceof Error ? error.message : String(error) }, "Midnight proof failed");
          const classified = toProofError(error, stage);
          lastProofFailure = { code: classified.code, recoverable: classified.code === "proof-server-unavailable" ||
            (classified.code === "submit-failed" && !/does not match|needs tNIGHT|needs DUST/i.test(classified.message)) };
          throw classified;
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
