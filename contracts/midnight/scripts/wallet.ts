/**
 * Builds the test wallet from MIDNIGHT_WALLET_SEED, syncs it and, when it holds tNIGHT,
 * registers that tNIGHT for DUST generation (DUST pays transaction fees on Midnight).
 * Logs addresses and balances only, never the seed.
 */
import pino from "pino";
import * as Rx from "rxjs";
import {
  FluentWalletBuilder,
  MidnightWalletProvider,
  syncWallet,
  waitForFunds,
} from "@midnight-ntwrk/testkit-js";
import { environment, walletSeed } from "./config.js";

export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  transport: { target: "pino-pretty", options: { ignore: "pid,hostname" } },
});

export interface StartedWallet {
  provider: MidnightWalletProvider;
  unshieldedAddress: string;
  night: bigint;
  dust: bigint;
}

export async function startWallet(): Promise<StartedWallet> {
  const env = environment();
  const { wallet, seeds, keystore } = await FluentWalletBuilder.forEnvironment(env)
    .withSeed(walletSeed())
    .buildWithoutStarting();
  // withWallet, not build(): build() writes the seed to the log.
  const provider = await MidnightWalletProvider.withWallet(logger, env, wallet, seeds, keystore);
  await provider.start(false);

  const unshieldedAddress = keystore.getBech32Address().asString();
  logger.info(`Network ${env.networkId}, unshielded address ${unshieldedAddress}`);

  await syncFully(provider);

  // Syncs (instant now), and registers unregistered tNIGHT for DUST if there is no DUST yet.
  const night = await waitForFunds(wallet, env, false, keystore);
  const state = await syncWallet(wallet);
  const dust = state.dust.balance(new Date());
  return { provider, unshieldedAddress, night, dust };
}

/**
 * A new wallet scans the chain from the start, which takes minutes on a testnet. The testkit gives
 * up after 90 s, so wait here first, logging progress, before handing over to it.
 */
export async function syncFully(provider: MidnightWalletProvider, timeoutMs = 30 * 60_000): Promise<void> {
  logger.info("Syncing the wallet with the chain (minutes the first time)...");
  let lastLog = 0;
  await Rx.firstValueFrom(
    provider.wallet.state().pipe(
      Rx.tap((s) => {
        if (Date.now() - lastLog < 15_000) return;
        lastLog = Date.now();
        const p = (x: { appliedIndex: bigint; highestIndex: bigint }) => `${x.appliedIndex}/${x.highestIndex}`;
        logger.info(`sync: shielded ${p(s.shielded.progress)}, dust ${p(s.dust.progress)}, unshielded done: ${s.unshielded.progress.isStrictlyComplete()}`);
      }),
      Rx.filter((s) => s.isSynced),
      Rx.timeout({ first: timeoutMs }),
    ),
  );
  logger.info("Wallet synced.");
}

/** DUST builds up over time after registration; wait until there is some to pay fees. */
export async function waitForDust(provider: MidnightWalletProvider, timeoutMs = 10 * 60_000): Promise<bigint> {
  logger.info("Waiting for DUST to build up so fees can be paid...");
  const state = await Rx.firstValueFrom(
    provider.wallet.state().pipe(
      Rx.filter((s) => s.dust.balance(new Date()) > 0n),
      Rx.timeout({ first: timeoutMs }),
    ),
  );
  return state.dust.balance(new Date());
}

